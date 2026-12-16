import { parseArgs } from "node:util";
import type { Kysely } from "kysely";
import type { Database } from "@app/core/db/types";
import { applySubdomains, planSubdomains, samplePlan, undoSubdomains } from "@app/core/tam/subdomains-run";
import type { SubdomainClass } from "@app/core/tam/subdomains";

// npm run admin -- subdomains --dry-run [--samples 25]   report only, writes nothing
// npm run admin -- subdomains --apply [--batch 500]       hosted flags + aliases, batched transactions
// npm run admin -- subdomains --undo                      reverses everything --apply did
export async function runSubdomains(db: Kysely<Database>, argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { "dry-run": { type: "boolean" }, apply: { type: "boolean" }, undo: { type: "boolean" }, samples: { type: "string" }, batch: { type: "string" } } });
  const log = (m: string) => console.error(`[subdomains] ${m}`);
  const modes = [values["dry-run"], values.apply, values.undo].filter(Boolean).length;
  if (modes !== 1) throw new Error("pass exactly one of --dry-run, --apply, --undo");
  if (values.undo) {
    console.log(JSON.stringify(await undoSubdomains(db, { log }), null, 2));
    return;
  }
  const plan = await planSubdomains(db);
  if (values["dry-run"]) {
    const n = Number(values.samples ?? 25);
    const out: Record<string, unknown> = { counts: plan.counts, brandAliasWhereChildHasRevenueAndParentDoesNot: plan.childRicher, alreadyHostedSkipped: plan.alreadyHosted, manyChildrenParents: plan.manyChildren };
    for (const c of ["hosted", "brand_alias", "institution", "standalone"] as SubdomainClass[]) {
      out[`samples_${c}`] = samplePlan(plan.rows, c, n).map((r) => ({ child: r.domain, parent: r.parentDomain, reason: r.cls.reason }));
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  log(`plan: ${JSON.stringify(plan.counts)}`);
  console.log(JSON.stringify(await applySubdomains(db, plan, { batch: values.batch ? Number(values.batch) : 500, log }), null, 2));
}
