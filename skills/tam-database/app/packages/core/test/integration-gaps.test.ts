import "./setup";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Kysely } from "kysely";
import type { Graphed } from "@graphed-inc/sdk";
import type { Database } from "../src/db/types";
import { integrationDemand, readShipped, syncIntegrationGaps, writeShipped } from "../src/tam/integration-gaps";
import { ALL_PLAYS, PLAY_BY_SLUG } from "../src/tam/plays";
import { countAccounts, getAccountDetail, parseFilters, searchAccounts } from "../src/tam/query";
import { WHY_NOW_WEIGHTS, whyNow } from "../src/tam/why-now";
import { PLAYS } from "../src/tam/plays";
import { freshDb } from "./helpers";

describe("integration gaps: sync, filters, shipped registry", () => {
  let db: Kysely<Database>;
  let drop: () => Promise<void>;
  const deals = [
    { deal: "1", field: "Google Ads", won: false, lost: true, lost_at: "2026-05-01 10:00:00", close: null, created: "2026-04-01 10:00:00", company: "c1", dom: "alpha.com", web: null, extra: null },
    { deal: "2", field: "none", won: false, lost: true, lost_at: null, close: null, created: "2026-04-01 10:00:00", company: "c2", dom: "beta.com", web: null, extra: null },
    { deal: "3", field: "Klaviyo", won: false, lost: true, lost_at: "2026-06-01 10:00:00", close: null, created: null, company: "c3", dom: null, web: null, extra: null }, // matched by company id
    { deal: "4", field: "Salesforce", won: true, lost: false, lost_at: null, close: "2026-03-01 00:00:00", created: null, company: "c4", dom: "delta.com", web: null, extra: null }, // won: ignored
  ];
  const fake = (rows: unknown[]) => ({ warehouse: { query: async () => ({ results: rows }) } }) as unknown as Graphed;

  before(async () => {
    ({ db, drop } = await freshDb("gaps"));
    await db.insertInto("accounts").values([
      { domain: "alpha.com" }, { domain: "beta.com" }, { domain: "gamma.com", crm_company_id: "c3" }, { domain: "delta.com" },
      { domain: "eps.com", lost_reason: "integration_missing", lost_reason_detail: "Needs a Google Ads integration; they pull reports by hand today", lost_reason_at: "2026-02-01" },
      { domain: "zeta.com", lost_reason: "price", lost_reason_detail: "Too expensive, they use Salesforce" } as never, // wrong reason: ignored
      { domain: "stale.com", integration_gaps: ["marketo"] } as never, // no source any more: cleared
    ]).execute();
  });
  after(async () => drop());

  const gaps = async () => Object.fromEntries((await db.selectFrom("accounts").select(["domain", "integration_gaps"]).execute()).map((r) => [r.domain, [...r.integration_gaps].sort()]));

  it("fills gaps from the deal field and from lost reasons, ignoring junk and won deals", async () => {
    const r = await syncIntegrationGaps(db, fake(deals));
    assert.deepEqual(await gaps(), { "alpha.com": ["google_ads"], "beta.com": [], "gamma.com": ["klaviyo"], "delta.com": [], "eps.com": ["google_ads"], "zeta.com": [], "stale.com": [] });
    assert.equal(r.accountsWithGap, 3);
    const a = await db.selectFrom("accounts").select("integration_gap_at").where("domain", "=", "alpha.com").executeTakeFirstOrThrow();
    assert.equal(new Date(a.integration_gap_at!).toISOString().slice(0, 10), "2026-05-01");
  });

  it("is idempotent and refuses to clear everything when the warehouse returns nothing", async () => {
    assert.equal((await syncIntegrationGaps(db, fake(deals))).changed, 0);
    await assert.rejects(() => syncIntegrationGaps(db, fake([])));
    assert.equal((await gaps())["alpha.com"][0], "google_ads");
  });

  const domains = async (q: Record<string, string>) => {
    const p = parseFilters({ crm_exclude: "none", ...q });
    assert.ok(p.ok, JSON.stringify(p));
    return (await searchAccounts(db, p.filters, 1, 200)).rows.map((r) => r.domain).sort();
  };

  it("filters by slug, any, and shipped", async () => {
    assert.deepEqual(await domains({ integration_gap: "google_ads" }), ["alpha.com", "eps.com"]);
    assert.deepEqual(await domains({ integration_gap: "klaviyo,marketo" }), ["gamma.com"]);
    assert.deepEqual(await domains({ integration_gap: "any" }), ["alpha.com", "eps.com", "gamma.com"]);
    assert.deepEqual(await domains({ integration_shipped: "1" }), []); // 1|0 and true|false both work
    assert.deepEqual(await domains({ integration_shipped: "true" }), []);
    assert.ok(!parseFilters({ integration_gap: "Bad Slug!" }).ok);
  });

  it("shipping an integration lights up its accounts, tags them and raises their rank", async () => {
    await writeShipped(db, [{ slug: "google_ads", shipped_at: "2026-10-15", note: "GA" }]);
    assert.deepEqual((await readShipped(db)).map((e) => e.slug), ["google_ads"]);
    assert.deepEqual(await domains({ integration_shipped: "1" }), ["alpha.com", "eps.com"]);
    assert.deepEqual(await domains({ integration_shipped: "false" }), ["beta.com", "delta.com", "gamma.com", "stale.com", "zeta.com"]);
    const p = parseFilters({ crm_exclude: "none", integration_shipped: "true", sort: "why_now" });
    assert.ok(p.ok);
    const { rows } = await searchAccounts(db, p.filters, 1, 10);
    const tags = whyNow(rows[0] as never, Date.parse("2026-11-12T12:00:00Z"));
    assert.equal(tags[0].key, "integration_shipped");
    assert.equal(tags[0].label, "Asked for Google Ads, shipped Oct 2026");
    assert.equal(tags[0].at?.toISOString().slice(0, 10), "2026-10-15");
    // the tag's weight is also in the why_now sort: a shipped account outranks an unshipped one with a gap
    const all = parseFilters({ crm_exclude: "none", integration_gap: "any", sort: "why_now" });
    assert.ok(all.ok);
    assert.equal((await searchAccounts(db, all.filters, 1, 10)).rows.at(-1)!.domain, "gamma.com");
    assert.equal(await countAccounts(db, p.filters), 2);
    const detail = await getAccountDetail(db, (await db.selectFrom("accounts").select("id").where("domain", "=", "alpha.com").executeTakeFirstOrThrow()).id);
    assert.equal((detail!.account as { integration_shipped: unknown[] }).integration_shipped.length, 1);
  });

  it("demand counts accounts that asked and those lost over it", async () => {
    const d = await integrationDemand(db);
    const gads = d.find((x) => x.slug === "google_ads")!;
    assert.deepEqual([gads.asked, gads.lost, gads.shipped_at], [2, 1, "2026-10-15"]);
    assert.equal(d.find((x) => x.slug === "klaviyo")!.shipped_at, null);
  });

  it("the play exists, sits in the talked stage, and the weight is a stated-renewal weight", () => {
    const play = PLAY_BY_SLUG.get("integration-shipped")!;
    assert.equal(play.stage, "talked");
    assert.deepEqual(play.filters.integration_shipped, true);
    assert.equal(ALL_PLAYS.length, new Set(ALL_PLAYS.map((p) => p.slug)).size);
    assert.ok(PLAYS.includes(play));
    assert.equal(WHY_NOW_WEIGHTS.integration_shipped, WHY_NOW_WEIGHTS.renewal);
  });
});
