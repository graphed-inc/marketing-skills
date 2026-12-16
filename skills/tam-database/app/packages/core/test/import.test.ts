import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { writeFileSync } from "node:fs";
import { sql } from "kysely";
import { importFile } from "../src/tam/importer";
import { normalizeDomain } from "../src/tam/normalize";
import { baseRows, toCsv } from "./fixtures";
import { count, freshDb, tmpFile } from "./helpers";

describe("domain normalization", () => {
  it("strips protocol, www, path, port, trailing dot; keeps real subdomains", () => {
    assert.deepEqual(normalizeDomain("HTTPS://www.Brand.com:443/shop?x=1#y"), { ok: true, domain: "brand.com", hosted: false });
    assert.deepEqual(normalizeDomain("brand.com."), { ok: true, domain: "brand.com", hosted: false });
    assert.deepEqual(normalizeDomain("www2.brand.co.uk"), { ok: true, domain: "brand.co.uk", hosted: false });
    assert.deepEqual(normalizeDomain("shop.brand.com"), { ok: true, domain: "shop.brand.com", hosted: false });
    assert.deepEqual(normalizeDomain("cool-shop.myshopify.com"), { ok: true, domain: "cool-shop.myshopify.com", hosted: true });
    assert.equal(normalizeDomain("").ok, false);
    assert.equal(normalizeDomain("not a domain").ok, false);
    assert.equal(normalizeDomain("localhost").ok, false);
  });
});

describe("TAM import", () => {
  let ctx: Awaited<ReturnType<typeof freshDb>>;
  const v1 = tmpFile("tam_v1.csv", toCsv(baseRows()));
  before(async () => { ctx = await freshDb("import"); });
  after(async () => { await ctx.drop(); });

  it("imports, reconciles counts, routes bad rows to review, never merges by name", async () => {
    const r = await importFile(ctx.db, { filePath: v1, asOf: "2026-10-28" });
    assert.equal(r.totalRows, 209);
    assert.equal(r.reconciled, true);
    assert.equal(r.counts.inserted, 205);
    assert.equal(r.counts.duplicate_in_file, 2);
    assert.equal(r.counts.review, 2);
    assert.deepEqual(r.reviewReasons, { missing_domain: 1, invalid_domain: 1 });
    assert.equal(r.accountsAfter, 205);
    assert.equal(r.unmapped.length, 0, `unmapped: ${r.unmapped.join(", ")}`);
    assert.equal(Object.keys(r.headerMap).length, 29); // 30 headers minus Domain
    assert.equal(r.warningsByType.junk_name, 1);
    assert.equal(r.warningsByType.revenue_outside_band, 1);
    assert.equal(r.warningsByType.not_a_bool, 1);
    // subdomain + hosted store are their own accounts
    assert.equal(await count(ctx.db, "accounts", "domain in ('shop.fixture-2.example','fixture-2.example','fixture-hosted.myshopify.com')"), 3);
    assert.equal(await count(ctx.db, "accounts", "domain = 'fixture-hosted.myshopify.com' and hosted_store"), 1);
    // junk name was not stored as a name
    assert.equal(await count(ctx.db, "accounts", "domain = 'fixture-junkname.example' and name is null"), 1);
    // review rows kept with raw values; LinkedIn hint suggested, not merged
    const review = await ctx.db.selectFrom("source_rows").select(["reason", "review_note", "account_id"]).where("result", "=", "review").orderBy("row_number").execute();
    assert.equal(review.length, 2);
    assert.ok(review.every((x) => x.account_id === null));
    assert.match(review[0].review_note ?? "", /possible match: account #\d+ \(fixture-4\.example\)/);
    // typed values + provenance
    const a = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-3.example").executeTakeFirstOrThrow();
    assert.equal(a.tam_segment, "ecommerce");
    assert.equal(a.sig_new_leader, true);
    assert.equal(a.provenance.sig_new_leader.basis, "source_reported");
    assert.equal(a.provenance.sig_new_leader.event, null);
    assert.ok(a.signal_expires.sig_new_leader.startsWith("2027-01-26"));
    assert.equal(a.provenance.has_currency_selector.at.slice(0, 10), "2026-10-20"); // dated by 'Website Checked'
    const saas = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-10.example").executeTakeFirstOrThrow();
    assert.equal(saas.tam_segment, "saas");
    assert.equal(saas.has_pricing_page, true);
    assert.equal(saas.platform, null);
  });

  it("re-importing the same file is a no-op; reprocessing changes nothing", async () => {
    const obsBefore = await count(ctx.db, "observations");
    const again = await importFile(ctx.db, { filePath: v1, asOf: "2026-10-28" });
    assert.equal(again.status, "already_imported");
    const re = await importFile(ctx.db, { filePath: v1, asOf: "2026-10-28", reprocess: true });
    assert.equal(re.counts.inserted, 0);
    assert.equal(re.counts.updated, 0);
    assert.equal(re.counts.unchanged, 205);
    assert.equal(re.counts.observations_written, 0);
    assert.equal(re.reconciled, true);
    assert.equal(await count(ctx.db, "accounts"), 205);
    assert.equal(await count(ctx.db, "observations"), obsBefore);
  });

  it("a newer list: blanks don't erase, changes update, same values refresh freshness, manual corrections stay", async () => {
    // a human corrects a name; that must survive later imports
    const acct = await ctx.db.selectFrom("accounts").select("id").where("domain", "=", "fixture-12.example").executeTakeFirstOrThrow();
    await ctx.db.insertInto("observations").values({ account_id: acct.id, field_key: "name", value: JSON.stringify("Fixture Twelve (verified)"), source_kind: "manual", source_name: "teammate", precedence: 100, observed_at: new Date().toISOString(), date_basis: "observed" }).execute();
    await sql`select 1`.execute(ctx.db);
    const { refreshCurrent } = await import("../src/tam/current");
    await refreshCurrent(ctx.db, [acct.id]);

    const rows = baseRows();
    rows[10]["Annual Revenue"] = ""; //            fixture-11: blank must not erase
    rows[12]["Annual Revenue"] = "16000000"; //    fixture-13: changed → updated
    rows[11]["Company Name"] = "Fixture Co 12 RENAMED"; //   fixture-12: sheet renames, manual stays
    const v2 = tmpFile("tam_v2.csv", toCsv(rows));
    const r = await importFile(ctx.db, { filePath: v2, asOf: "2026-11-15" });
    assert.equal(r.reconciled, true);
    assert.equal(r.counts.inserted, 0);
    assert.ok(r.counts.updated >= 2);
    assert.ok(r.counts.refreshed > 150);

    const a11 = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-11.example").executeTakeFirstOrThrow();
    assert.equal(Number(a11.revenue_annual_usd), 40_000_011); // kept from v1 (25M-75M band)
    const a13 = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-13.example").executeTakeFirstOrThrow();
    assert.equal(Number(a13.revenue_annual_usd), 16_000_000);
    const a12 = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-12.example").executeTakeFirstOrThrow();
    assert.equal(a12.name, "Fixture Twelve (verified)");
    assert.equal(a12.provenance.name.kind, "manual");
    // history kept: both sheet names exist as observations
    assert.equal(await count(ctx.db, "observations", `account_id = ${a12.id} and field_key = 'name'`), 3);
    // refreshed signal flag got a later expiry
    const a3 = await ctx.db.selectFrom("accounts").selectAll().where("domain", "=", "fixture-3.example").executeTakeFirstOrThrow();
    assert.ok(a3.signal_expires.sig_new_leader.startsWith("2027-02-13"));
  });

  it("a crashed import resumes after the last committed batch without duplicates", async () => {
    const rows = baseRows(300).map((r) => ({ ...r, Domain: (r.Domain ?? "").replace("fixture-", "resume-") }));
    const file = tmpFile("tam_resume.csv", toCsv(rows));
    let batches = 0;
    await assert.rejects(
      importFile(ctx.db, { filePath: file, asOf: "2026-10-28", batchSize: 50, log: (m) => { if (m.startsWith("  …") && ++batches === 3) throw new Error("simulated crash"); } }),
      /simulated crash/,
    );
    const failed = await ctx.db.selectFrom("imports").selectAll().where("status", "=", "failed").executeTakeFirstOrThrow();
    assert.equal(failed.processed_rows, 150);
    const r = await importFile(ctx.db, { filePath: file, asOf: "2026-10-28", batchSize: 50 });
    assert.equal(r.importId, failed.id);
    assert.equal(r.totalRows, 309);
    assert.equal(r.reconciled, true);
    assert.equal(await count(ctx.db, "source_rows", `import_id = ${failed.id}`), 309);
    // 300 base + shop.resume-2 + resume-hosted + resume-junkname/badrev/badbool; the upper-case FIXTURE-1 URL row matches the existing fixture-1 account
    assert.equal(await count(ctx.db, "accounts", "domain like '%resume-%'"), 305);
  });
});

describe("XLSX with several tabs", () => {
  let ctx: Awaited<ReturnType<typeof freshDb>>;
  before(async () => { ctx = await freshDb("xlsx"); });
  after(async () => { await ctx.drop(); });

  it("imports every tab that has a Domain column, skips (and reports) the others, reads typed date cells", async () => {
    const XLSX = (await import("xlsx")).default;
    const { TAM_HEADERS } = await import("./fixtures");
    const rows = baseRows(40);
    const toAoa = (rs: typeof rows) => [TAM_HEADERS, ...rs.map((r) => TAM_HEADERS.map((h) => (r as Record<string, string>)[h] ?? ""))];
    const wb = XLSX.utils.book_new();
    const ecom = XLSX.utils.aoa_to_sheet(toAoa(rows.filter((r) => r.Segment === "Ecommerce")));
    // make fixture-2's Store Created Date a real Excel date cell (serial) instead of text
    const col = TAM_HEADERS.indexOf("Store Created Date");
    ecom[XLSX.utils.encode_cell({ r: 2, c: col })] = { t: "n", v: 45000, z: "m/d/yy" }; // 2023-03-15
    XLSX.utils.book_append_sheet(wb, ecom, "Ecom");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(toAoa(rows.filter((r) => r.Segment === "SaaS"))), "SaaS");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Notes"], ["built by the team"]]), "Notes");
    const file = tmpFile("tam.xlsx", "");
    writeFileSync(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx" })); // the ESM build of xlsx has no fs
    const r = await importFile(ctx.db, { filePath: file, asOf: "2026-10-28" });
    assert.equal(r.reconciled, true);
    assert.equal(r.totalRows, 49);
    assert.ok(r.unmapped.some((u) => u.includes("Notes")));
    assert.equal(await count(ctx.db, "accounts", "tam_segment = 'saas'"), 4);
    const raw = await ctx.db.selectFrom("source_rows").select("raw").where("row_number", "=", 1).executeTakeFirstOrThrow();
    assert.equal((raw.raw as Record<string, string>).__sheet, "Ecom");
    const first = await ctx.db.selectFrom("accounts").select("store_created_date").where("domain", "=", "fixture-2.example").executeTakeFirstOrThrow();
    assert.equal(first.store_created_date?.toISOString().slice(0, 10), "2023-03-15");
  });
});
