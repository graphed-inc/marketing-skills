---
name: tam-database
description: "When the user's sales team already has a list of target accounts (a TAM sheet, a CSV or XLSX export, HubSpot) and wants one shared account database for people and agents: one row per company with the source and date of every value, HubSpot lifecycle and owner on each account so customers and open deals stay hidden, plays and a ranked list of accounts to work now, briefs and opening lines, and a read-only API their agents query before they research anything. Deploys a hosted TAM Database on Graphed: import the list, sync HubSpot from the warehouse, enrich only missing fields through Graphed Tools after a dry run and an approved cap (paid enrichment starts off). By default ask for the list, the company facts and the HubSpot connector, fill the config, deploy, import, and give the team API keys. To build a TAM from scratch from a website with buying signals, see tam-map. Also /graphed:tam-database."
argument-hint: "[path to the TAM file, e.g. \"~/Downloads/tam.csv\"]"
---

# TAM Database

## Why it exists

Sales teams buy the same data again and again. One rep pays to enrich an account another rep enriched last month,
an agent researches a company that is already a customer, and nobody can say where a revenue number came from or how
old it is. This app is the one place the team's account data lives:

- **One account per domain**, with every value the team ever got, its source and its date. The current value follows
  clear rules (a person's correction beats the TAM sheet beats a provider beats a model guess; newest wins between
  estimates).
- **HubSpot on every account**: lifecycle stage, owner and last contacted, from the warehouse every morning and every
  hour in business hours. Customers, open deals, churned, disqualified and competitors are hidden from every list,
  export and API call unless asked for.
- **Query first, buy last**: agents and people read the database first. Enrichment fills only the missing or stale
  fields of a chosen list, after a dry run with the cost, an approval and a hard cap. Paid enrichment starts disabled.
- **What to do with it**: plays (ready lists with the reason to act and the channel), a ranked `/top` list of
  unclaimed accounts with a reason to reach out now, an account brief and an opening line built from the company's
  own approved claims and customer stories.

## What the user needs

- A Graphed account with the **HubSpot** connector synced to the warehouse (the CRM sync reads it).
- The list of target accounts as CSV or XLSX, with at least a domain or website column.
- The company facts: what they sell, who buys, competitors, approved claims, public customer stories.
- Optional, with their own keys: Factors (website visitors → companies), Store Leads, Primer (ad audiences).

## How it works

An npm workspace on the Graphed scaffold: `packages/core` (Postgres through Kysely, numbered migrations, the warehouse
through the Graphed SDK, all the logic in `packages/core/src/tam/`), `packages/jobs` (admin commands and scheduled
jobs), `packages/dashboard` (Next.js: Accounts, account page, Top, Plays, Segments, Data dictionary, Admin, and the
`/api/v1/*` read API). The release step runs the migrations. Two jobs sync HubSpot (`crm-daily` 7am, `crm-hourly`
weekdays). The web app is private behind the Graphed login; `/admin` also needs the `ADMIN_KEY` secret; only
`/api/v1/*` is public, and every call needs a `tam_` reader key.

Everything about the company is config:

| File | What it holds |
|---|---|
| `clients/company.json` | Name, site, own domains, product hosts, one-liner, category, buyer types and titles, competitors (keys, domains, aliases), alternatives, pain points, approved claims (`value_props`), offers, opener rules, banned phrases, public customer stories (`proof`), website page classes. Every model prompt, play, brief and opener reads it |
| `clients/hubspot.json` | The HubSpot warehouse schema, portal id (for record links), sign-up form id, the outage floor `min_companies`, custom lifecycle stage ids, optional sign-up fields |

The full reference is `app/README.md` (config keys, admin runbook, how each piece works) and
`app/TEAM_ACCOUNT_DATABASE.md` (the instructions teammates paste into their own agent).

```bash
<skill-dir>/scripts/deploy.sh --account <act_…>     # copy the app to apps/tam-database, check, deploy
graphed exec --project tam-database --account <act_…> -- sh -c 'npx tsx packages/jobs/src/admin.ts stats; sleep 5'
```

`deploy.sh` copies `<skill-dir>/app/` to `apps/<slug>/` (flags `--slug`, `--name`, `--dir`, `--dry-run`). The first
run copies the config templates in `clients/` and stops until they are filled. Later runs update the code and keep
`clients/`, your `graphed.yaml` (a newer template lands next to it as `graphed.yaml.new`), `.graphed.json` and the cloud data. Call job scripts directly with `npx tsx packages/jobs/src/<x>.ts`
under `graphed exec`: flags after `npm run x --` do not reach the script there.

## Default run

1. **Ask first.** The company name and website. Where the account list is (file path). Their competitors and who
   buys. Two or three claims they are happy for reps to make, and public customer stories with links (none is fine).
   Which HubSpot teams are the account executives (AEs). Say that importing and the HubSpot sync are free, and that
   paid enrichment stays off until they approve a dry run.
2. **Find the HubSpot schema.**
   `graphed warehouse query --account <act> -- "SELECT name FROM system.databases WHERE name LIKE 'hubspot_%'"`.
   None = send the user to `graphed.com/warehouse/create/hubspot` and wait for the first sync. Count companies
   (`SELECT count() FROM <schema>.company`) and set `min_companies` to about half of that number (a sync that reads
   fewer is treated as an outage and writes nothing). Find custom lifecycle stages:
   `SELECT property_lifecyclestage, count() FROM <schema>.company GROUP BY 1`; map any numeric ids in
   `lifecycle_stages`.
3. **Run the first deploy step.** `<skill-dir>/scripts/deploy.sh --account <act>`. It copies the app and the empty
   config, then stops.
4. **Fill `apps/tam-database/clients/company.json`.** Read the user's website (home, pricing, customers, comparison
   pages) and write each key in their words; the `_key` notes in the file say what each one means. Rules:
   `value_props`, `offers` and `proof` only hold what the user confirmed: openers repeat them to prospects. A story
   in `proof` needs a public `url`. Competitor `key`s are lowercase slugs. `site_paths` are regexes on their own
   site's paths. Show the file to the user before going on.
5. **Fill `clients/hubspot.json`** with the schema, `min_companies`, `portal_id` (the number in
   `app.hubspot.com/contacts/<id>/`), `signup_form_id` if free sign-ups come through a HubSpot form, and
   `lifecycle_stages`.
6. **Set the admin key.** Generate one (`openssl rand -hex 24`) and set it with
   `graphed secrets set ADMIN_KEY --project tam-database --account <act>`, typed at the prompt. Give it to the user
   to keep in their password manager. The deploy waits until it is set.
7. **Deploy.** Run `deploy.sh` again. It checks the config, typechecks, builds the dashboard, deploys and prints the URL.
8. **Import the list.**
   `graphed storage upload <file> imports/tam.csv --project tam-database --account <act>`, then
   `graphed exec --project tam-database -- npx tsx packages/jobs/src/import.ts --storage-key imports/tam.csv --as-of <YYYY-MM-DD>`
   (`--as-of` = the date the list was made). Re-running the same file changes nothing. Columns it cannot map go to the
   review queue (`admin.ts review`); show those to the user.
9. **Sync HubSpot.** `graphed exec --project tam-database -- npx tsx packages/jobs/src/crm.ts --ae-teams <team ids>`
   (team ids: `SELECT team_id, count() FROM <schema>.owner_team GROUP BY 1` when the portal has teams; else `--ae-include <owner id>` from `<schema>.owner`). Then
   `admin.ts stats`. Report how many accounts matched HubSpot and how many are hidden as customers or open deals.
10. **Give out access.** `npx tsx packages/jobs/src/admin.ts keys create --name "<person or agent>" --by "<admin>"`
    makes a read key (shown once). Hand the user `app/TEAM_ACCOUNT_DATABASE.md` with the app URL filled in: that is
    what teammates add to their agent's instructions.
11. **Report** the URL, accounts imported, matched to HubSpot, hidden, the review-queue count, the keys made, and
    that paid enrichment is off.
12. **Offer, do not start:** a staged enrichment trial on 1 account then 10 (README → Admin runbook), model-written
    openers for the top accounts (`openers.ts --top 50 --dry-run`), the optional Factors / Store Leads / Primer jobs.

## Paid enrichment (only with the user's yes)

Always the staged path, never a whole segment at once: `enrich.ts plan` (dry run: covered, reused, to buy, worst-case
cost) → show the user → `admin.ts limits set --daily … --monthly …` → `admin.ts paid enable` →
`enrich.ts approve --job N --cap <USD> --by "<approver>" --text "<their approval, in their words>"` → `enrich.ts run`
→ `enrich.ts report` → `admin.ts paid disable`. Stages: 1 account → review → 10 accounts → review → small approved
batches. The runner stops before a cap could be passed.

## Rules

- **Query first.** Answer from the database with source and date. A missing value is a gap or a refresh request,
  not a reason to call a provider.
- **Money needs a yes.** Paid enrichment, model-written openers and call reads cost credits. Show the dry run and the
  cap, and get the user's approval in their words (it is stored with the job).
- **Hidden stays hidden.** Do not turn off the default HubSpot exclusions to make a list longer. Customers and open
  deals must not reach an export or a sequence.
- **Claims come from the user.** `value_props`, `offers` and `proof` are what reps and openers say to prospects. Never
  invent a claim, a number or a customer.
- **Keys are secrets.** `tam_` keys and `ADMIN_KEY` stay out of chat, commits and logs.
- **Nothing is pushed out.** The app does not write to HubSpot, email tools or ad platforms (Primer only when the
  user turns that job on).
- Migrations are numbered and run on every release: add a new one, never edit an old one.
- **Test before you deploy changed code.** `deploy.sh` only typechecks. After you change the code, start a local
  database with `npm run db:local` (embedded Postgres, no Docker) and run `npm test` in another shell first.

## Costs (1 credit = 1¢)

| What | Credits |
|---|---|
| Hosting: the dashboard, Postgres, the two HubSpot jobs | Graphed hosting, no credits |
| Import, HubSpot sync, plays, `/top`, the API | free |
| Enrichment | per field group and provider; `enrich.ts prices` shows the live catalog, `plan` the exact estimate |
| Model-written opener, one account | ≈ 0.5-1 |
| Call intel (one meeting note or lost deal read) | ≈ 0.3-1, capped per run and per month |
| Email verification (best contacts) | ≈ 0.1 an address, cached 90 days |

## Limits

- One install = one selling company. Segments are `ecommerce`, `saas` and `b2b`; field groups are tuned for those.
- HubSpot is the only CRM the sync reads. Custom HubSpot properties (competitor used, closed-lost reason, missing
  integration) are used when the portal has them and read as empty when it does not.
- Graphed's managed Postgres refuses `CREATE ROLE`, so team reads run in READ ONLY sessions on the owner credentials.
  Anyone with access to the Graphed account can use `graphed exec`; keep account access to the right people.
- `graphed exec` can drop the output of a short command (add `; sleep 5`).

## Files

```
app/clients/                           company.json + hubspot.json (above)
app/packages/core/src/tam/             all logic: company.ts, hubspot.ts, importer.ts, current.ts, fields.ts,
                                       query.ts, enrichment.ts, crm-*.ts, plays.ts, priority.ts, brief.ts, openers.ts
app/packages/core/src/migrations/      numbered Kysely migrations
app/packages/core/test/                node:test suite (synthetic fixtures; needs `npm run db:local`)
app/packages/jobs/src/                 import, enrich, admin, crm, openers, factors, audiences, trial
app/packages/dashboard/                Next.js app + /api/v1 read API
app/README.md                          full reference          app/TEAM_ACCOUNT_DATABASE.md  instructions for teammates' agents
app/AGENTS.md                          rules for changing the code
```

## Done

The URL loads behind the Graphed login and `/admin` opens with the admin key, the list is imported with the review
queue shown to the user, accounts carry HubSpot stage and owner, customers and open deals are hidden, each teammate or
agent that needs it has a read key, paid enrichment is disabled unless the user approved a trial, and the report has
the numbers.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
