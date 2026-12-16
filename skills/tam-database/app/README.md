# TAM Database — shared account database on Graphed

One persistent Postgres database (Graphed-managed) that holds a company's total addressable market (TAM): every
target account, the evidence behind every value, and what the go-to-market team knows about it. On top of it: a
private team web app, a read-only agent API, budget-capped enrichment through Graphed Tools, and daily jobs that
keep HubSpot state, website intent and sales-call intel on each account.

**Rule:** query the database first, reuse what was already bought, enrich only the missing or stale fields for a
selected list, and write every result back so the whole team benefits. Instructions for teammates and their
agents: [TEAM_ACCOUNT_DATABASE.md](TEAM_ACCOUNT_DATABASE.md).

## What it does

| Capability | What the team gets | Code |
| --- | --- | --- |
| Accounts | One account per domain from TAM imports (CSV / XLSX), HubSpot and discovery sources, each value with its source and date | `importer.ts`, `current.ts`, `fields.ts` |
| HubSpot state | Lifecycle stage, owner, last contacted, lost deals and their competitor, free sign-ups; customers and open deals hidden by default | `crm-lifecycle.ts`, `crm-deals.ts`, `signups.ts` |
| Enrichment | Revenue, firmographics, store / brand age, competitor tech, international, social, through Graphed Tools on credits, plan → approve → run with caps | `enrichment.ts`, `adapters.ts`, `prices.ts` |
| Website intent (optional) | Visits to your site resolved to companies (Factors), page types, trend, intent score | `factors.ts`, `factors-run.ts` |
| Call intel | Meeting notes and lost deals read by a model: tool in use, renewal, pains, trigger, real lost reason | `call-intel.ts`, `call-taxonomy.ts` |
| Why now | A stored score per account from dated signals (visits, renewals, hires, sign-ups, lost-deal revisits, growth) | `why-now.ts`, `priority.ts` |
| Plays | Ready-made account lists, cold → warm, each with the reason to act and the channel | `plays.ts` |
| Top accounts | `/top`: every unclaimed account with a reason to reach out now, ranked, with the best contact | `priority.ts` |
| Briefs + openers | Account brief, a model-written opening line, the closest public customer story | `brief.ts`, `openers.ts`, `proof.ts` |
| Exports | CSV with sources, sequence exports, ad-audience uploads; every export records its account ids | `export.ts` |

## Configuration

Two files in `clients/` make the app yours. Neither holds secrets.

### `clients/company.json` — who is selling

Every model prompt, play line, brief line, proof match and website rule reads the company from here.

| Key | Meaning |
| --- | --- |
| `name`, `site` | Your company name and website. |
| `domains` | Your own domains. Contacts, visits and sign-ups on them are internal, never prospects. |
| `app_hosts` | Hosts of your logged-in product. Visits there count as product use, not website intent. |
| `internal_hosts` | Regexes for your team's own hosts (staging, admin, previews). That traffic never counts. |
| `one_liner` | What you sell, in one or two sentences. Starts every model prompt. |
| `category` | What the buyer is solving, in a few words ("What they use for <category>"). |
| `product_noun` | What you sell as a rep would say it. |
| `icp` | Who buys, one line per buyer type. |
| `buyer_titles` | Titles that usually own the decision, best first. |
| `buyer_departments` | Apollo departments that make up the buying team (`buyer_team_size`, filter `buyer_team_max`), e.g. `["marketing"]` (the default). |
| `best_fit_bands` | `[{ segment, min_usd, max_usd }]`: annual revenue bands where you win most, per segment. Accounts inside a band win ties on `/top`. Empty = no size preference. |
| `competitors` | `[{ key, name, domains, aliases }]`. `key` is the slug stored on accounts (competitor tech, lost-to, tool in use). Competitor domains are never prospects. `aliases` help match call notes and site scans. |
| `alternatives` | Non-vendor options a prospect can choose instead (`manual`, `in_house`, `agency`, …). |
| `pain_points` | `[{ tag, text }]`. `tag` is one of the fixed pain tags (`cost`, `support`, `manual_work`, `team_capacity`, `reporting`, `data_quality`, `integration_sync`, `results`, `speed`, `tool_sprawl`, `onboarding`, `growth`); `text` tells the model what that pain sounds like for your buyers. |
| `value_props` | Approved claims. Openers and briefs only claim these, in their own words. |
| `offers` | Approved offers a rep can make in a first touch. |
| `opener_rules` | Extra rules for model-written openers. |
| `banned_phrases` | Regexes a written opener must not match (on top of the built-in style rules). |
| `proof` | Public customer stories: `key`, `name`, `domain`, `url`, `line` (one sentence a rep can say), `segment` (`ecommerce` / `saas` / `b2b`), `subsegments`, `revenue_usd`, `left_tool` (a competitor or alternative key they switched from), `pains` (pain tags), `case_study` (a full public story, stronger than a logo). |
| `site_paths` | Regexes on your website's paths per page class (`pricing`, `demo`, `signup`, `compare`, `compare_ad`, `ad`, `product`, `customers`, `tools`, `content`). Drives the website-intent classes and the intent score. |
| `app_paths` | Regex for paths that only exist inside your product. |
| `topics` | `[{ match, topic }]`: what a visitor was reading, by path regex, first match wins. Openers use the topic, never the fact of the visit. |

Keys starting with `_` are notes and are ignored.

### `clients/hubspot.json` — where your CRM is

| Key | Meaning |
| --- | --- |
| `schema` | The warehouse schema of your HubSpot connector, e.g. `hubspot_ab12cd`. Find it with `graphed warehouse query -- "SELECT name FROM system.databases WHERE name LIKE 'hubspot_%'"`. |
| `portal_id` | Your HubSpot portal id. Only used to link accounts to their HubSpot record; empty = no links. |
| `signup_form_id` | The HubSpot form whose submissions count as free product sign-ups. Empty = no sign-up signals. |
| `min_companies` | A sync that reads fewer HubSpot companies than this is treated as an outage and writes nothing. |
| `lifecycle_stages` | Extra `lifecyclestage` values per app stage, for portals with custom stages, e.g. `{"churned": ["1001"]}`. HubSpot's standard stages are mapped already. |
| `signup_fields` | Optional HubSpot contact properties your product writes for a sign-up: `score` (a number), `flag` (a yes/no), `integration` (what they connected), each `{ "property": "...", "label": "..." }`. Shown on the account page and used by the sign-up play. |
| `fields` | Your portal's custom properties, by role: `missing_integration`, `how_heard`, `contact_how_heard`, `competition`, `identify_pain`, `closed_lost_reason`, `lost_reason_picklist`, `competitor_used`, `contact_competitor_used`, `competitor_renewal_date` (deal / contact), `business_segment`, `parent_industry`, `enrich_status` (company). Value = the property's internal name (`property_` prefix optional); `""` turns a role off. Missing roles use neutral defaults (`property_competitor_used`, …). |
| `sales_pipeline_label` | The deal pipeline (its HubSpot label) whose lost deals are read for real lost reasons. `""` = every pipeline. |
| `call_notes` | Which HubSpot notes are recorded sales calls: `host` = a link every recorder note contains (default `app.fireflies.ai`), `exclude_markers` = words that mark notes to skip (e.g. headings of AI research notes). |

Portals differ: custom properties are read when the portal has them and read as empty when it does not
(`hf()` / `hcf()` in `packages/core/src/tam/hubspot.ts`), so the same SQL runs on any portal. Config values that reach
warehouse SQL are checked when the file is read (property names `property_[a-z0-9_]+`, hosts, markers, slugs) or sent
as query parameters.

## Layout

| Path | What |
| --- | --- |
| `clients/` | `company.json` and `hubspot.json` (above). |
| `packages/core/src/tam/company.ts` | Loader for `clients/company.json` and the helpers built on it (competitor patterns, own domains, site classes, prompt facts). |
| `packages/core/src/tam/fields.ts` | Data dictionary / ontology. Drives columns, import mapping, resolver, `/fields`. |
| `packages/core/src/tam/importer.ts` | Idempotent, resumable CSV / XLSX import with review queue and reconciliation. |
| `packages/core/src/tam/current.ts` | Observations → current best values (precedence, then newest). |
| `packages/core/src/tam/query.ts` | Allowlisted filters shared by UI, API and export. |
| `packages/core/src/tam/enrichment.ts`, `adapters.ts`, `prices.ts` | Plan → approve → run / resume / settle; budget reservations; provider adapters. |
| `packages/core/src/migrations/` | Numbered TypeScript migrations (Kysely). |
| `packages/dashboard` | Next.js app: Accounts, account page, Top, Plays, Segments, Data dictionary, Admin; `/api/v1/*` read API. |
| `packages/jobs/src/*.ts` | Admin commands and the scheduled jobs. |
| `packages/core/test` | `node:test` suite (synthetic fixtures only). |

## Local development

No Docker needed: the repo ships an embedded Postgres.

```sh
npm install
npm run db:local          # embedded Postgres on :5432, data kept outside the repo
npm run release           # migrations + data dictionary (+ team role if TEAM_DB_PASSWORD is set)
npm test                  # node:test suite; each test file gets its own throwaway database
npm run dev               # the dashboard
```

`docker compose up -d` (see `docker-compose.yml`) works too if you prefer Docker; `.env.example` has the matching
`DATABASE_URL`. Commands that call Graphed Tools or the warehouse run locally under `graphed dev run -- …`, which
injects the credentials.

Before `graphed deploy`, delete `packages/dashboard/.next-dev` if it exists (the deploy archive does not exclude it).

## Scheduled jobs (`graphed.yaml`)

| Job | When | What | Cost |
| --- | --- | --- | --- |
| `crm-daily` | 7:00 ET daily | HubSpot lifecycle, owner, last contacted; deal competitors and lost deals; integration gaps; call intel; sign-ups; champion check; HubSpot names; why-now score | Warehouse reads free; call intel model reads capped per run and per month |
| `crm-hourly` | :15 past, 8–19 ET, weekdays | Lifecycle, owner and last contacted only, so a claimed account leaves the open lists within about two hours | Free |

Optional jobs need a vendor key of your own. Add them to `graphed.yaml` with the secret set
(`graphed secrets set <NAME>`); a declared-but-unset secret holds the deploy:

| Job | Command | Secrets | What |
| --- | --- | --- | --- |
| `factors-daily` | `npm run job:factors-daily` | `FACTORS_API_KEY`, `STORELEADS_TOKEN` | Website intent, the ICP gate for new companies, email verification, then openers for new top accounts |
| `prospects-daily` | `npm run job:prospects-daily` | `STORELEADS_TOKEN` | Discovery sources (funding feed, HubSpot, Store Leads, sales-call companies) through the ICP gate; store growth, contact refresh, hires |
| `audiences-daily` | `npm run job:audiences-daily` | `PRIMER_API_KEY` | Pushes ad-audience plays to Primer |

## Admin runbook (cloud)

Everything runs on the deployed image with `graphed exec --project tam-database -- …` (database, storage and
Tools credentials injected).

**Import the TAM (or any later export):**

```sh
graphed storage upload ~/Downloads/tam.csv imports/tam.csv --project tam-database
graphed exec --project tam-database -- npm run import -- --storage-key imports/tam.csv --as-of 2026-01-31
# re-running the same file is a no-op; --reprocess re-checks it; --resume continues a crashed run
# other exports: --profile storeleads_export | generic  --source <name>
```

**Enrichment (paid — always the staged trial first):**

```sh
graphed exec --project tam-database -- npm run enrich -- prices        # live catalog vs coded prices
graphed exec --project tam-database -- npm run enrich -- plan --domains brand.com --groups brand_age,revenue,competitor_tech --stage trial_1 --by <you>
#   → dry run: covered / reused / to buy, estimated and worst-case cost; no calls made
graphed exec --project tam-database -- npm run admin -- limits set --daily 1 --monthly 5 --by <you>
graphed exec --project tam-database -- npm run admin -- paid enable --by <you>      # global kill switch (default off)
graphed exec --project tam-database -- npm run enrich -- approve --job 1 --cap 0.05 --by "<approver>" --text "<the approval, in their words>"
graphed exec --project tam-database -- npm run enrich -- run --job 1
graphed exec --project tam-database -- npm run enrich -- settle
graphed exec --project tam-database -- npm run enrich -- report --job 1
graphed exec --project tam-database -- npm run admin -- paid disable --by <you>
```

Stages: **1 account → review → 10 accounts → review → individually approved small batches.** A cap covers the worst
case of calls already started; the runner stops dispatching before a cap could be exceeded, and pending billing keeps
its reservation until it settles. Spend limits start at zero and paid enrichment starts disabled. Improved parsers
can be re-applied to stored results for free with `enrich -- reparse --adapter <key>`. A larger staged trial over a
stratum: `npm run trial -- --stratum shopify|ecom_other|saas|all --batch 10-25 --batches N` (`--status` for totals).

**Other admin commands** (`npm run admin -- …`, see `packages/jobs/src/admin.ts`):

```sh
keys create --name "<teammate or agent>" --by <you> [--scopes contacts,customers] [--expires-days 90]
                                                       # read API key, shown once; no scopes = company data only
keys list | keys revoke --id N
limits show
review [--import N]                                    # open review-queue rows from imports
requests                                               # open refresh requests from the team
request run --account N --text "..." --by <you>        # one self-serve account request
subdomains --dry-run|--apply|--undo                    # subdomain roll-up (aliases / hosted stores)
prune-jobs --dry-run|--apply                           # delete provably-empty enrichment bookkeeping
integrations list | ship --slug x --date YYYY-MM-DD [--note "..."] | unship --slug x
stats                                                  # table counts + access mode
```

**HubSpot and call intel** (`npm run crm -- …`):

```sh
npm run crm                                            # the crm-daily job
npm run crm -- --only lifecycle                        # the crm-hourly job
npm run crm -- --ae-teams <team ids>                   # which HubSpot teams count as AEs (then syncs)
npm run crm -- --ae-include <owner id> --ae-exclude <owner id>
npm run crm -- --only calls --limit 25                 # call-intel sample
npm run crm -- --only calls --all-notes --sources lost_deal --limit 25   # real-lost-reason sample
npm run crm -- --only signups --dry-run
npm run crm -- --only gaps | champions | names
```

**Openers:** `npm run openers -- --top 50 --dry-run` → review `app_settings.opener_preview` → `--apply-preview`;
`--ids a,b` rewrites specific accounts; `--cap`, `--concurrency`.

## How the pieces work

### HubSpot lifecycle and owners

The HubSpot company lifecycle stage, owner and last-contacted date are copied onto every matched account (match on
company id, domain, website and additional domains; subdomain aliases inherit the brand's stage, hosted-store
subdomains do not). Customers, open deals, churned, disqualified and competitors are hidden from every list, export
and API call unless a filter says otherwise. When several HubSpot companies share a domain, the most off-limits stage
wins, so a stray duplicate never un-hides a customer. **AE** = an active owner on the HubSpot teams set with
`--ae-teams`; `owner=not_ae` finds the accounts open to prospect.

### Call intel

Sources: HubSpot notes from recorded meetings (the note links the recorder, `clients/hubspot.json` `call_notes.host`), deal fields
(competition, pain, closed-lost reason, how-did-you-hear) and the contact's competitor field. A model reads each note
with the facts from `clients/company.json` and extracts the tool in use (a competitor key or an alternative), what
they compared, a stated renewal, pains (tagged with the fixed pain tags), the trigger and a quote. Every lost deal is
read with the rep's picklist, the rep's words, the competitor field and the calls before the loss, and gets the
**real** lost reason (fixed list in `call-taxonomy.ts`) plus `lost_reason_to`, a revisit date and condition.
Bumping `NOTE_VERSION` / `LOST_VERSION` re-reads everything; rows keep their old result until re-read, so accounts
never blank out. Model reads are capped per run and per month.

Renewal: a date they gave (deal field, then call) wins; otherwise the next anniversary of the loss or of the call
where they named the tool.

### Integration gaps

When a prospect asks for an integration you don't have (deal field "missing integration", or a lost reason of
`integration_missing` / `feature_gap`), the slug lands in `accounts.integration_gaps`. Mark an integration shipped on
`/admin` or with `admin integrations ship`; everyone who asked for it gets a why-now reason and shows in the
`integration-shipped` play.

### Website intent (Factors, optional)

Factors resolves visitors' IP addresses to companies. A daily report file in project storage
(`factors/report/<day>.json`, put there with `npm run factors -- upload --file r.json --day YYYY-MM-DD` or by your own
routine) is used for discovery only; every rollup comes from the Factors journey API (secret `FACTORS_API_KEY`).
Pages are classified with `site_paths` from `clients/company.json`; `app_hosts` and `app_paths` mark product use;
`internal_hosts` never count. Bots (15+ sessions in 30 days, 70%+ under 3 seconds) are flagged and excluded.
Changing page classes: bump `CLASSIFY_VERSION` so stored events are re-classified. New companies that pass the ICP
gate (`factors-gate.ts`) are added automatically when auto-add is on; changing gate rules: bump `GATE_RULES_VERSION`
so earlier automatic rejections are re-checked. Journey pacing and the daily cap live in `app_settings`
(`npm run factors -- set --pacing-ms … --journey-cap …`).

### Plays, top accounts and why now

Plays (`plays.ts`) rest on derived signals, not plain filters: a play is a list with the reason to act and the channel.
`/top` (`topFilters()` in `priority.ts`) = accounts with at least 3 why-now intent points, not owned by an AE, not
contacted in 30 days, within the size limits, ranked by the stored why-now score. `refreshWhyNow()` stores the score
at the end of the daily jobs. `bestContacts()` picks one person per row; a verified email beats catch-all beats
unchecked (email verification through Graphed Tools, cached 90 days, capped per month).

### Briefs, openers and proof

The account page shows a brief (who they are, what they use today, history with us, what hurts, what changed, who to
talk to) and an opening line. Model-written openers (`openers.ts`) follow one shape: a pain or event specific to the
account → the one or two approved claims (`value_props`) or an approved offer (`offers`) that answer it → ask if
there's interest. They never say how we know (no "visited", "saw you"), never invent numbers, stay under 280
characters, and `openerProblems()` enforces the mechanical rules plus `banned_phrases`. A written line is used for 45
days, then the rule-based line from `brief.ts` until it is rewritten. "Proof to use" (`proof.ts`) picks the closest
public story from `proof` by sub-segment, the tool they're on, their call pains and size.

### Free sign-ups

Submissions of the HubSpot form `signup_form_id` set `accounts.signup_*`, plus the optional `signup_fields` the
product writes on the contact (`app_score`, `app_flag`, `app_integration`). Sign-ups from the last year become
contacts; companies not in the TAM go to the ICP gate as source `signup`. The sync refuses to run when HubSpot returns
fewer contacts than expected.

### Rep flags

Bad fit (hidden from every list, play, export and ad audience until cleared), Wrong data (listed on `/admin`), Not now
(off `/top` for 30 days). History in `account_flags`.

### Ad audiences (Primer, optional)

Ad plays can be pushed daily to Primer as a company dataset (`ad-audience-sync.ts`, `primer.ts`). The full list goes
every day; leavers go to an exits dataset (Primer's ingest can't delete), so the audience must be *within the main
dataset and exclude the exits dataset*. A run that would drop more than half of a live list is refused as a likely
outage (`--force` overrides). `npm run audiences -- --dry-run` shows today's list and diff.

## Access model

- Web app: private behind the Graphed gateway. `/admin` additionally needs `ADMIN_KEY`: a login sets a signed cookie
  (HMAC of its issue time, keyed from `ADMIN_KEY`) that the server accepts for 12 hours; logins are throttled to 10
  tries per 10 minutes. The gateway passes no signed-in user that the app can trust, so team actions are logged as
  "<company> team", never under a name read from a request header.
- `/api/v1/*`: the only public paths; every route requires a reader key (sha256-hashed in `api_keys`), not revoked and
  not past `expires_at`. Per key: 60 requests a minute, exports 10 an hour (in-memory token buckets per web process),
  at most 500 unfinished refresh requests; over a limit → `429`. Scopes: without `contacts` a key gets no people
  (contact names / emails / LinkedIn, named hires, champions and sign-ups, website events, the `sequence` export);
  without `customers` any filter or segment that would return current customers gets `403`. `last_used_at` is
  written at most once a minute. CSV cells that a spreadsheet would run as a formula are prefixed with `'`.
- Graphed's managed Postgres refuses `CREATE ROLE`, so the deployed app runs team reads on the **owner credentials**
  in READ ONLY sessions with a 15 s statement timeout; the only team writes are the `teamWrite()` inserts (segments,
  exports, refresh requests). READ ONLY here is a guard against bugs, not a security boundary: the connection holds
  owner rights, and any code path that runs `set transaction read write` (as `teamWrite()` does) can write anything.
  The real boundaries are the Graphed gateway, the allowlisted filters (no free-form SQL) and the API key checks. Set `TEAM_DB_PASSWORD` where a reader role is available: team reads then use the
  `tam_team` role (SELECT on data, INSERT only on segments / exports / refresh requests, no access to `api_keys`).
- Not enforceable by this app: anyone with a session on the Graphed account can use Graphed Tools or `graphed exec`
  directly. Keep Graphed access to people who should have it.
