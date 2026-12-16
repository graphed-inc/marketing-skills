# Agents working in this repo

AI Ad Manager is a Graphed Cloud app. README.md covers the app (dashboards,
creative library, launch approvals, pause engine), its config files and how to
arm writes. This file covers the two Google Ads automations and the rules for
changing the code.

## Ground rules

- Every account-specific value lives in `clients/` (`sources.json`,
  `utm_registry.json`, `google-ads/*.json`). Do not hard-code an account id,
  campaign id, ad set id, page path, brand name or product fact in code or in a
  prompt; add a config key instead.
- LLM prompts read company facts from config: `src/editor.js` uses
  `clients/sources.json` `brand`; the Google Ads agent uses `client.config.json`
  `display_name`, `product_one_liner` and `relevance.product_context`.
- Writes stay behind their locks: `ACTUATOR_LIVE` (platform writes),
  `PAUSER_LIVE` (pause engine, needs both), `writes.enabled` (Google Ads agent),
  `apply_enabled` (core automations). Never flip one without the account owner.
- `src/migrate.js` is idempotent DDL run on every release. Add, never rewrite.
- Use Graphed Tools (`@graphed-inc/sdk`, `graphed tools run`) for vendor APIs;
  no vendor keys in code.
- Checks before a deploy: `node --check` on changed `src/*.js` / `bin/*.js`,
  `npm run typecheck`, `npm run test:google-ads`.

## Google Ads agent (Graphed `google-ads` kit)

A daily Mastra agent runs a Testers → Winners search loop on two campaigns only:
**Testers** (phrase-match discovery) and **Winners** (one EXACT ad group per
promoted search term). It never writes to any other campaign, never to Brand, and
never raises the combined Testers + Winners budget above
`budget.max_total_daily_budget`. Budget cuts apply on their own; any budget
increase waits for human approval on the Changes tab.

- Code: `google-ads/core/google-ads/` (the kit's source, adapted: auth reuses
  `src/google.js`; the budget cap excludes Brand; `dashboard.ts` / `program.ts` /
  `changes.ts` feed the web page). Shims for the kit's scaffold imports:
  `google-ads/core/config.ts`, `google-ads/core/db/index.ts`.
- Entry points: `npm run job:google-ads-daily` (the daily run) and
  `npm run job:google-ads-seed` (keyword seeding). To schedule the daily run, add
  a `jobs.google-ads-daily` block to `graphed.yaml` (with its own `env` list for
  the `GOOGLE_ADS_*` secrets).
- Config: `clients/google-ads/client.config.json`. **Live writes =
  `writes.enabled: true`**; while false every mutate (including Undo) is
  `validateOnly`. The one-time setup build and hand adjustments
  (`POST /api/gads-agent/bootstrap|adjust`, `mode: "apply"`) also need
  `ACTUATOR_LIVE=true`, else 409. Adjustments on campaigns other than Testers
  must be listed in `adjust_other_campaigns` (`{ "<key>": { "id": "<campaign id>",
  "name": "<name>" } }`); empty = Testers only.
- Tables: `google_ads_memory`, `google_ads_runs`, `google_ads_actions` (with
  `review_status` / `undone_at` for the approval queue and Undo), created by
  `src/migrate.js`.
- Dashboard: the `#gagent` page. **Overview** = live Ads API picture of Testers +
  Winners (keywords per ad group, matched search terms, promote / negate verdicts,
  A/B/C ads, write-off meter, Winners roster, negatives, a timeline of runs,
  agent changes and `adjustments/` files). **Rules** = config + serving health +
  landing-page allowlist. **Changes** = applied / pending / undone writes, with
  Approve and Undo. **Setup** = the live "what is left before going live"
  checklist (`src/gads_setup.js`).
- Conversions: Winners is judged on the account conversion goals
  (`signals.primary_actions`, e.g. CRM qualified-lead uploads). Testers can use a
  campaign goal for earlier signal (`signals.testing_actions`, e.g. sign-up +
  demo booked). `signals.fallback_action` (off by default) lets a term promote on
  a cheaper action while Testers is thin.
- Landing pages: `landing_pages` in the config (allowlist, banned paths, per ad
  group and per segment pages, price-only pages).
- Protected negatives: `protected_negatives.terms` are Testers negatives the agent
  may never remove (queries another campaign owns). Enforced in code.
- Daily digest: `GET /api/gads-agent/digest`; `bin/gagent-report.js` prints it as
  markdown for a chat post.
- Run once in the cloud: `graphed jobs run google-ads-daily` (after adding the job).

### Keywords (setup, not the daily job)

The daily job manages an already-seeded account. Keyword research and Testers
seeds are setup work: do them with the user, and do not add catalog tools to the
Mastra agent. Research goes through `POST /api/research/dataforseo` (allowlisted,
read-only endpoints; Keyword Planner volumes are the authority for paid) or
Graphed Tools DataForSEO. Research coverage first: only queries the account does
not already serve.

- From the live account: `graphed dev run -- npx tsx google-ads/jobs/google-ads-seed.ts --from-account`
- A hand-picked list: `… --terms "phrase one,phrase two" --apply`
- A bare seed (no `--target` / `--from-json` / `--terms`) only lists warehouse keywords.
- Review the list with the user, then `--apply` only on their OK. `--apply` needs
  the Ads secrets, which exist only in the cloud: run it as a one-off there
  (`graphed exec`), or add the keywords in the Ads UI.

## Google Ads core-campaign automations (`src/gcore.js`)

For the account's established campaigns (PMax, non-brand Search, competitors,
brand, Demand Gen, …), NOT Testers / Winners. Config:
`clients/google-ads/core_automation.json` (`campaigns` map with a `role` per
campaign, alert thresholds, negative-keyword rules).

- The `gads-core-daily` job is **read-only**: it records alerts, weekly
  recommendations (Mondays) and negative-keyword proposals in `gcore_runs` /
  `gcore_negatives`.
- The only write is an **approved** negative: `POST /api/gcore/approve` from
  `/gads-core.html`. The digest link preselects the run's `junk` + `competitor`
  set and asks for one confirm click (it never writes on page load); `review`
  (on-topic terms matched by `intent_regex`) is per item only.
  Undo = `POST /api/gcore/undo/:id`. Both need `apply_enabled: true` **and**
  `ACTUATOR_LIVE=true`.
- Digest: `bin/gcore-report.js` prints the day's alerts and proposals as markdown;
  all-clear days need no post.
- Never proposed: terms with a conversion anywhere, terms tied to a HubSpot deal or
  contact (`utm_term` / `kw=`; fails closed), brand terms, a campaign's own
  keywords and close variants, product-intent words (`protect_regex`), competitor
  terms in a competitors campaign.
- Automatic pauses and bid limits are deliberately not part of this. Do not add
  them without the account owner.
