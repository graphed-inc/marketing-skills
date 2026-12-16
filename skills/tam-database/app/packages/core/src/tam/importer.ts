import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { parse as parseCsv } from "csv-parse";
import { sql, type Kysely, type Transaction } from "kysely";
import XLSX from "xlsx";
import type { Database } from "../db/types";
import { refreshCurrent } from "./current";
import { FIELDS, FIELD_BY_KEY, precedenceFor, type FieldDef, type SourceKind } from "./fields";
import {
  headerKey,
  normalizeDomain,
  normalizeSegment,
  parseBool,
  parseDate,
  parseNumber,
  splitList,
} from "./normalize";

// Imports a CSV/XLSX list into the shared database. Idempotent and resumable:
//  - a file whose checksum already completed is a no-op unless reprocess=true;
//  - rows are processed in batches, each in its own transaction, with every raw
//    row kept in source_rows (unique per import+row), so a crashed import resumes
//    after the last committed batch;
//  - accounts are keyed by normalized domain only (never by name); rows without a
//    usable domain go to the review queue, never silently dropped or merged;
//  - a value identical to what the same source last said is "unchanged" and writes
//    nothing; blank cells are never observed, so they can't erase data.

export const MAPPING_VERSION = 1;

export type ImportProfile = "tam_sheet" | "storeleads_export" | "generic";

const PROFILE_KIND: Record<ImportProfile, SourceKind> = {
  tam_sheet: "curated_import",
  storeleads_export: "bulk_export",
  generic: "bulk_export",
};

const DOMAIN_HEADERS = ["domain", "domain url", "domain_url", "website", "company domain", "store url", "url", "primary domain"].map(headerKey);

/** Profile-specific extra headers → (field, transform). */
const PROFILE_EXTRAS: Record<ImportProfile, Record<string, { field: string; transform?: (n: number) => number; method: string }>> = {
  tam_sheet: {},
  generic: {},
  storeleads_export: {
    // Store Leads estimated_sales is MONTHLY revenue in CENTS.
    [headerKey("estimated_sales")]: { field: "revenue_annual_usd", transform: (cents) => (cents * 12) / 100, method: "Store Leads estimated_sales (monthly, cents) ×12 ÷100" },
    [headerKey("created_at")]: { field: "store_created_date", method: "Store Leads created_at" },
  },
};

const JUNK_NAMES = /^(home|home page|homepage|shop|store|online store|welcome|index|official site|official website|untitled|default store)$/i;

export interface ImportOptions {
  filePath: string;
  fileName?: string;
  storageKey?: string | null;
  sourceName?: string;
  profile?: ImportProfile;
  /** the date the source data describes (YYYY-MM-DD); default today */
  asOf?: string;
  reprocess?: boolean;
  /** resume an import left in status 'running' (crashed process) */
  resume?: boolean;
  batchSize?: number;
  log?: (msg: string) => void;
}

export interface ImportCounts {
  inserted: number; //            new account created
  updated: number; //             existing account got at least one new/changed value
  refreshed: number; //           same values re-confirmed by a newer as-of date (freshness extended)
  unchanged: number; //           nothing new
  duplicate_in_file: number; //   domain already seen earlier in this file (values still recorded as evidence)
  review: number; //              missing/invalid domain → review queue
  rejected: number; //            unreadable row
  observations_written: number;
  value_warnings: number;
}

export interface ImportResult {
  importId: string;
  status: "completed" | "already_imported";
  totalRows: number;
  counts: ImportCounts;
  reconciled: boolean;
  headerMap: Record<string, string>;
  unmapped: string[];
  accountsBefore: number;
  accountsAfter: number;
  warningsByType: Record<string, number>;
  reviewReasons: Record<string, number>;
  possibleAliases: { domain: string; parent: string }[];
  seconds: number;
}

interface RowIn {
  rowNumber: number;
  sheet: string | null;
  cells: Record<string, string>;
}

function emptyCounts(): ImportCounts {
  return { inserted: 0, updated: 0, refreshed: 0, unchanged: 0, duplicate_in_file: 0, review: 0, rejected: 0, observations_written: 0, value_warnings: 0 };
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Yields data rows (header excluded) from a CSV or every sheet of an XLSX that has a domain column. */
async function* readRows(path: string, onHeaders: (sheet: string | null, headers: string[]) => boolean): AsyncGenerator<RowIn> {
  const ext = extname(path).toLowerCase();
  let rowNumber = 0;
  if (ext === ".xlsx" || ext === ".xls") {
    const wb = XLSX.read(readFileSync(path), { type: "buffer", cellDates: false }); // the ESM build has no fs: read the bytes ourselves
    for (const sheetName of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[sheetName], { header: 1, raw: false, defval: "", dateNF: "yyyy-mm-dd", blankrows: false });
      if (rows.length === 0) continue;
      const headers = rows[0].map((h) => String(h ?? ""));
      if (!onHeaders(sheetName, headers)) continue;
      for (let i = 1; i < rows.length; i++) {
        rowNumber++;
        const cells: Record<string, string> = {};
        headers.forEach((h, j) => { if (h) cells[h] = String(rows[i][j] ?? ""); });
        yield { rowNumber, sheet: sheetName, cells };
      }
    }
    return;
  }
  const parser = createReadStream(path).pipe(parseCsv({ bom: true, relax_column_count: true, skip_empty_lines: true, relax_quotes: true }));
  let headers: string[] | null = null;
  for await (const record of parser as AsyncIterable<string[]>) {
    if (!headers) {
      headers = record.map((h) => String(h ?? ""));
      if (!onHeaders(null, headers)) return;
      continue;
    }
    rowNumber++;
    const cells: Record<string, string> = {};
    headers.forEach((h, j) => { if (h) cells[h] = String(record[j] ?? ""); });
    yield { rowNumber, sheet: null, cells };
  }
}

interface PlannedObs {
  field: FieldDef;
  value: unknown;
  observedAt: string;
  eventDate: string | null;
  dateBasis: string;
  expiresAt: string | null;
  method: string | null;
  confidence: string | null;
}

function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000).toISOString();
}

/** Turns one row's mapped cells into typed observations + warnings. */
function planRow(
  cells: Record<string, string>,
  headerMap: Record<string, string>,
  extras: Record<string, { field: string; transform?: (n: number) => number; method: string }>,
  asOf: string,
  warnings: string[],
): PlannedObs[] {
  const out: PlannedObs[] = [];
  const asOfTs = `${asOf}T00:00:00Z`;
  // A dated 'Website Checked' value dates the site-scan fields that came with it.
  const checkedHeader = Object.keys(headerMap).find((h) => headerMap[h] === "website_checked");
  const siteDate = checkedHeader ? parseDate(cells[checkedHeader] ?? "") : undefined;

  for (const [header, fieldKey] of Object.entries(headerMap)) {
    const raw = (cells[header] ?? "").trim();
    if (!raw) continue; // blank never overwrites
    const extra = extras[headerKey(header)];
    const field = FIELD_BY_KEY.get(fieldKey)!;
    let value: unknown;
    let method: string | null = extra?.method ?? null;
    switch (field.type) {
      case "text": {
        value = raw;
        if (field.key === "tam_segment") {
          const seg = normalizeSegment(raw);
          if (!seg) { warnings.push(`unknown_segment:${raw}`); continue; }
          value = seg;
        }
        if (field.key === "name" && JUNK_NAMES.test(raw)) { warnings.push("junk_name"); continue; }
        break;
      }
      case "number": {
        let n = parseNumber(raw);
        if (n === undefined) { warnings.push(`not_a_number:${field.key}`); continue; }
        if (extra?.transform) n = extra.transform(n);
        value = Math.round(n * 100) / 100;
        break;
      }
      case "date": {
        const d = parseDate(raw);
        if (!d) { warnings.push(`not_a_date:${field.key}`); continue; }
        value = d;
        break;
      }
      case "bool": {
        const b = parseBool(raw);
        if (b === undefined) { warnings.push(`not_a_bool:${field.key}`); continue; }
        value = b;
        break;
      }
      case "json":
        value = field.key === "signals_hit" ? raw.split(/\s*;\s*/).filter(Boolean) : splitList(raw);
        break;
    }
    const isSite = field.group === "international" || field.group === "saas";
    const observedAt = isSite && siteDate ? `${siteDate}T00:00:00Z` : asOfTs;
    out.push({
      field,
      value,
      observedAt,
      eventDate: field.dateBasis === "event" && typeof value === "string" ? value : null,
      dateBasis: field.dateBasis,
      expiresAt: field.windowDays ? addDays(observedAt.slice(0, 10), field.windowDays) : null,
      method,
      confidence: field.dateBasis === "source_reported" ? "reported" : field.kind === "estimate" ? "estimate" : null,
    });
  }

  // Consistency check: revenue figure vs its own band (e.g. 24,275,970 in "10M-25M").
  const rev = out.find((o) => o.field.key === "revenue_annual_usd")?.value as number | undefined;
  const band = out.find((o) => o.field.key === "revenue_range")?.value as string | undefined;
  if (rev !== undefined && band) {
    const m = /^\$?([\d.]+)\s*([kmb])?\s*[-–to]+\s*\$?([\d.]+)\s*([kmb])/i.exec(band.replace(/\s/g, ""));
    if (m) {
      const mult = (s?: string) => ({ k: 1e3, m: 1e6, b: 1e9 })[(s ?? m[4]).toLowerCase() as "k" | "m" | "b"] ?? 1;
      const lo = Number(m[1]) * mult(m[2]);
      const hi = Number(m[3]) * mult(m[4]);
      if (rev < lo * 0.95 || rev > hi * 1.05) warnings.push("revenue_outside_band");
    }
  }
  return out;
}

function canonical(v: unknown): string {
  return JSON.stringify(v);
}

export async function importFile(db: Kysely<Database>, opts: ImportOptions): Promise<ImportResult> {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const profile = opts.profile ?? "tam_sheet";
  const sourceKind = PROFILE_KIND[profile];
  const sourceName = opts.sourceName ?? (profile === "tam_sheet" ? "tam_sheet" : profile);
  const asOf = opts.asOf ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`asOf must be YYYY-MM-DD, got ${asOf}`);
  const batchSize = opts.batchSize ?? 1000;
  const fileName = opts.fileName ?? basename(opts.filePath);
  const fileBytes = statSync(opts.filePath).size;
  const checksum = await sha256File(opts.filePath);

  const accountsBefore = Number((await db.selectFrom("accounts").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);

  // ---- idempotency / resume ------------------------------------------------
  const prior = await db.selectFrom("imports").selectAll().where("checksum_sha256", "=", checksum).where("source_name", "=", sourceName).orderBy("id", "desc").execute();
  const done = prior.find((p) => p.status === "completed");
  if (done && !opts.reprocess) {
    log(`File already imported as import #${done.id} (${done.finished_at?.toISOString()}). Pass reprocess to run it again.`);
    return {
      importId: done.id, status: "already_imported", totalRows: done.total_rows ?? 0, counts: { ...emptyCounts(), ...(done.counts as object) } as ImportCounts,
      reconciled: true, headerMap: done.header_map as Record<string, string>, unmapped: done.unmapped_columns as string[],
      accountsBefore, accountsAfter: accountsBefore, warningsByType: {}, reviewReasons: {}, possibleAliases: [], seconds: (Date.now() - t0) / 1000,
    };
  }
  const resumable = prior.find((p) => p.status === "failed" || (p.status === "running" && opts.resume));
  if (!resumable && prior.some((p) => p.status === "running")) {
    throw new Error("An import of this file is already running. If its process died, re-run with resume.");
  }

  let importId: string;
  let skipThrough = 0;
  const seenDomains = new Set<string>();
  const counts = emptyCounts();
  if (resumable && !opts.reprocess) {
    importId = resumable.id;
    const last = await db.selectFrom("source_rows").select((eb) => eb.fn.max("row_number").as("m")).where("import_id", "=", importId).executeTakeFirst();
    skipThrough = Number(last?.m ?? 0);
    for (const r of await db.selectFrom("source_rows").select("domain_norm").where("import_id", "=", importId).where("domain_norm", "is not", null).execute()) seenDomains.add(r.domain_norm!);
    Object.assign(counts, resumable.counts);
    await db.updateTable("imports").set({ status: "running", error: null }).where("id", "=", importId).execute();
    log(`Resuming import #${importId} after row ${skipThrough}.`);
  } else {
    const row = await db
      .insertInto("imports")
      .values({
        source_name: sourceName, source_kind: sourceKind, profile, mapping_version: MAPPING_VERSION,
        file_name: fileName, file_bytes: fileBytes, checksum_sha256: checksum, storage_key: opts.storageKey ?? null, as_of: asOf,
        counts: JSON.stringify(counts), header_map: JSON.stringify({}), unmapped_columns: JSON.stringify([]),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    importId = row.id;
    log(`Import #${importId}: ${fileName} (${(fileBytes / 1e6).toFixed(1)} MB, sha256 ${checksum.slice(0, 12)}…, as of ${asOf}, profile ${profile})`);
  }

  // ---- header mapping ------------------------------------------------------
  const aliasToField = new Map<string, string>();
  for (const f of FIELDS) for (const h of f.headers ?? []) if (!aliasToField.has(headerKey(h))) aliasToField.set(headerKey(h), f.key);
  const extras = PROFILE_EXTRAS[profile];
  const headerMap: Record<string, string> = {};
  const unmapped: string[] = [];
  let domainHeader: string | null = null;
  let linkedinHeader: string | null = null;
  const onHeaders = (sheet: string | null, headers: string[]): boolean => {
    const keys = headers.map(headerKey);
    const dIdx = keys.findIndex((k) => DOMAIN_HEADERS.includes(k));
    if (dIdx < 0) {
      unmapped.push(`[sheet skipped: ${sheet ?? "csv"} — no domain column]`);
      return false;
    }
    domainHeader = headers[dIdx];
    const used = new Set<string>();
    headers.forEach((h, i) => {
      if (i === dIdx || !h.trim()) return;
      const k = keys[i];
      const fieldKey = extras[k]?.field ?? aliasToField.get(k);
      if (fieldKey && !used.has(fieldKey)) {
        headerMap[h] = fieldKey;
        used.add(fieldKey);
        if (fieldKey === "linkedin_url") linkedinHeader = h;
      } else if (!unmapped.includes(h)) {
        unmapped.push(h);
      }
    });
    return true;
  };

  // ---- batches -------------------------------------------------------------
  const warningsByType: Record<string, number> = {};
  const reviewReasons: Record<string, number> = {};
  let batch: RowIn[] = [];
  let totalRows = skipThrough;

  const flush = async () => {
    if (batch.length === 0) return;
    const rows = batch;
    batch = [];
    await db.transaction().execute(async (trx) => {
      await processBatch(trx, rows);
      await trx
        .updateTable("imports")
        .set({ processed_rows: rows[rows.length - 1].rowNumber, counts: JSON.stringify(counts), header_map: JSON.stringify(headerMap), unmapped_columns: JSON.stringify(unmapped) })
        .where("id", "=", importId)
        .execute();
    });
    log(`  …${rows[rows.length - 1].rowNumber} rows (${counts.inserted} new, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.review} review)`);
  };

  const processBatch = async (trx: Transaction<Database>, rows: RowIn[]) => {
    type Prepared = { row: RowIn; domain: string | null; hosted: boolean; result: string; reason: string | null; warnings: string[]; obs: PlannedObs[] };
    const prepared: Prepared[] = rows.map((row) => {
      const warnings: string[] = [];
      const d = normalizeDomain(row.cells[domainHeader!] ?? "");
      if (!d.ok) return { row, domain: null, hosted: false, result: "review", reason: d.reason === "invalid_domain" ? `invalid_domain:${d.raw}` : "missing_domain", warnings, obs: [] };
      const obs = planRow(row.cells, headerMap, extras, asOf, warnings);
      const dup = seenDomains.has(d.domain);
      seenDomains.add(d.domain);
      return { row, domain: d.domain, hosted: d.hosted, result: dup ? "duplicate_in_file" : "pending", reason: null, warnings, obs };
    });

    // Upsert accounts by normalized domain (never by name).
    const domains = [...new Set(prepared.filter((p) => p.domain).map((p) => p.domain!))];
    const hostedFlags = domains.map((d) => prepared.find((p) => p.domain === d)!.hosted);
    const idByDomain = new Map<string, string>();
    const newDomains = new Set<string>();
    if (domains.length) {
      const res = await sql<{ id: string; domain: string; inserted: boolean }>`
        insert into accounts (domain, hosted_store, first_import_id, last_import_id)
        select d, h, ${importId}::bigint, ${importId}::bigint from unnest(${domains}::text[], ${hostedFlags}::boolean[]) as t(d, h)
        on conflict (domain) do update set last_import_id = excluded.last_import_id,
          -- the curated TAM sheet listing a Factors candidate (or rejected find) makes it a TAM account
          tam_status = case when ${sourceKind}::text = 'curated_import' and accounts.tam_status <> 'alias' then 'active' else accounts.tam_status end
        returning id, domain, (xmax = 0) as inserted`.execute(trx);
      for (const r of res.rows) {
        idByDomain.set(r.domain, String(r.id));
        if (r.inserted) newDomains.add(r.domain);
      }
    }

    // What this source last said for these accounts.
    const ids = [...idByDomain.values()];
    const latest = new Map<string, { value: unknown; observed_at: Date }>();
    if (ids.length) {
      const res = await sql<{ account_id: string; field_key: string; value: unknown; observed_at: Date }>`
        select distinct on (account_id, field_key) account_id, field_key, value, observed_at
        from observations
        where account_id = any(${ids}::bigint[]) and source_name = ${sourceName} and status = 'active'
        order by account_id, field_key, observed_at desc, id desc`.execute(trx);
      for (const r of res.rows) latest.set(`${r.account_id}|${r.field_key}`, { value: r.value, observed_at: r.observed_at });
    }

    const toWrite: { p: Prepared; o: PlannedObs }[] = [];
    for (const p of prepared) {
      for (const w of p.warnings) { warningsByType[w.split(":")[0]] = (warningsByType[w.split(":")[0]] ?? 0) + 1; counts.value_warnings++; }
      if (!p.domain) { counts.review++; reviewReasons[p.reason!.split(":")[0]] = (reviewReasons[p.reason!.split(":")[0]] ?? 0) + 1; continue; }
      const accountId = idByDomain.get(p.domain)!;
      let changed = 0;
      let reconfirmed = 0;
      for (const o of p.obs) {
        const key = `${accountId}|${o.field.key}`;
        const prev = latest.get(key);
        if (prev && canonical(prev.value) === canonical(o.value)) {
          if (Date.parse(o.observedAt) > prev.observed_at.getTime()) { toWrite.push({ p, o }); reconfirmed++; latest.set(key, { value: o.value, observed_at: new Date(o.observedAt) }); }
          continue;
        }
        toWrite.push({ p, o });
        latest.set(key, { value: o.value, observed_at: new Date(o.observedAt) });
        changed++;
      }
      if (p.result === "duplicate_in_file") { counts.duplicate_in_file++; continue; }
      if (newDomains.has(p.domain)) { p.result = "inserted"; counts.inserted++; newDomains.delete(p.domain); }
      else if (changed > 0) { p.result = "updated"; counts.updated++; }
      else if (reconfirmed > 0) { p.result = "refreshed"; counts.refreshed++; }
      else { p.result = "unchanged"; counts.unchanged++; }
    }

    // Raw rows (always kept, including review/duplicates).
    const srIds = new Map<number, string>();
    const srRows = prepared.map((p) => ({
      import_id: importId,
      row_number: p.row.rowNumber,
      raw: JSON.stringify(p.row.sheet ? { ...p.row.cells, __sheet: p.row.sheet } : p.row.cells),
      domain_raw: p.row.cells[domainHeader!] ?? null,
      domain_norm: p.domain,
      account_id: p.domain ? idByDomain.get(p.domain)! : null,
      result: p.result,
      reason: p.reason,
      warnings: p.warnings.length ? JSON.stringify(p.warnings) : null,
      review_status: p.result === "review" ? "open" : null,
    }));
    const inserted = await trx.insertInto("source_rows").values(srRows).onConflict((oc) => oc.columns(["import_id", "row_number"]).doNothing()).returning(["id", "row_number"]).execute();
    for (const r of inserted) srIds.set(r.row_number, r.id);

    // Observations, chunked under the 65k bind-parameter limit.
    const obsRows = toWrite
      .filter(({ p }) => srIds.has(p.row.rowNumber))
      .map(({ p, o }) => ({
        account_id: idByDomain.get(p.domain!)!,
        field_key: o.field.key,
        value: JSON.stringify(o.value),
        source_kind: sourceKind,
        source_name: sourceName,
        precedence: precedenceFor(sourceKind, o.field),
        observed_at: o.observedAt,
        event_date: o.eventDate,
        date_basis: o.dateBasis,
        expires_at: o.expiresAt,
        source_row_id: srIds.get(p.row.rowNumber)!,
        method: o.method,
        confidence: o.confidence,
      }));
    for (let i = 0; i < obsRows.length; i += 3000) {
      await trx.insertInto("observations").values(obsRows.slice(i, i + 3000)).execute();
    }
    counts.observations_written += obsRows.length;

    const touched = [...new Set(obsRows.map((o) => o.account_id))];
    await refreshCurrent(trx, touched);
  };

  try {
    for await (const row of readRows(opts.filePath, onHeaders)) {
      if (row.rowNumber <= skipThrough) continue;
      totalRows = row.rowNumber;
      batch.push(row);
      if (batch.length >= batchSize) await flush();
    }
    await flush();
  } catch (error) {
    await db.updateTable("imports").set({ status: "failed", error: String(error instanceof Error ? error.stack ?? error.message : error) }).where("id", "=", importId).execute();
    throw error;
  }

  // Review queue help: suggest (never apply) a match for missing-domain rows by LinkedIn URL.
  if (linkedinHeader) {
    await sql`
      update source_rows sr set review_note = 'possible match: account #' || a.id || ' (' || a.domain || ') by LinkedIn URL — not merged'
      from accounts a
      where sr.import_id = ${importId} and sr.result = 'review' and sr.review_note is null
        and coalesce(sr.raw->>${linkedinHeader}, '') <> ''
        and a.linkedin_url = sr.raw->>${linkedinHeader}`.execute(db);
  }

  // Possible aliases: a non-hosted subdomain whose parent domain is also an account. Reported, never merged.
  const aliases = await sql<{ domain: string; parent: string }>`
    select a.domain, b.domain as parent from accounts a
    join accounts b on b.domain = regexp_replace(a.domain, '^[^.]+\\.', '')
    where not a.hosted_store and a.last_import_id = ${importId}
    limit 50`.execute(db);

  const accountsAfter = Number((await db.selectFrom("accounts").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);
  const resultSum = counts.inserted + counts.updated + counts.refreshed + counts.unchanged + counts.duplicate_in_file + counts.review + counts.rejected;
  // Every row lands in exactly one bucket; on a fresh (non-resumed) import the account delta equals 'inserted'
  // (true unless another import ran concurrently).
  const reconciled = resultSum === totalRows && (resumable ? true : accountsAfter - accountsBefore === counts.inserted);
  await db
    .updateTable("imports")
    .set({ status: "completed", total_rows: totalRows, processed_rows: totalRows, counts: JSON.stringify(counts), header_map: JSON.stringify(headerMap), unmapped_columns: JSON.stringify(unmapped), finished_at: new Date() })
    .where("id", "=", importId)
    .execute();

  return {
    importId, status: "completed", totalRows, counts, reconciled, headerMap, unmapped, accountsBefore, accountsAfter,
    warningsByType, reviewReasons, possibleAliases: aliases.rows, seconds: (Date.now() - t0) / 1000,
  };
}
