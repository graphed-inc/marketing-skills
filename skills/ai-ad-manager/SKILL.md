---
name: ai-ad-manager
description: "When the user wants one place to run their Meta and Google Ads, or asks for an ad manager, a paid ads dashboard tied to their CRM pipeline, a creative library with approvals before anything goes live, a job that pauses losing Meta ads, or a Google Ads agent that finds new search terms and adds negative keywords: deploys a hosted AI Ad Manager on Graphed. It reads spend and results from the user's warehouse, ties them to HubSpot deals, keeps every creative and launch in Postgres, and lists the pauses and negatives it would make. Writes to the ad accounts are OFF on install; the agent turns them on only when the user asks and supplies their own ad platform keys. By default ask which ad accounts and CRM they use, find their warehouse schemas, fill the config, deploy, and show the dashboard. For a Google Ads agent alone, see google-ads. For competitor ads, see ad-spy. Also /graphed:ai-ad-manager."
argument-hint: "[company website, e.g. \"https://www.acme.com\"]"
---

# AI Ad Manager

## Why it exists

A small team running Meta and Google Ads usually works from four tabs: Ads Manager, Google Ads, the CRM and a
spreadsheet of creatives. Nobody can say which ads made pipeline, losing ads keep spending because nobody has time
to retire them, and a new ad goes live with no second look. This app puts the work in one private web app on the
team's own Graphed project:

- **See it:** Meta and Google Ads spend, reach, clicks and conversions by day and campaign, from the warehouse, next to
  the HubSpot pipeline, qualified deals and revenue each channel brought in.
- **Ship it safely:** every creative (image or video, three sizes, its copy) lives in a library. A launch is a
  `pending_approval` row. A person edits and approves it. Only then can it go to Meta or Google.
- **Keep it clean:** a daily pause engine finds Meta ads that will never win (no clicks, CTR far under their ad set,
  spend with zero conversions, too many ads in one ad set) and records them. A daily Google Ads job proposes negative
  keywords and alerts on spend and serving problems. A Google Ads agent can run a Testers → Winners search-term loop.

The app reads everything from the warehouse, so it is useful on day one with no ad platform keys at all. Writes are a
second, separate step the user turns on.

## What the user needs

- A Graphed account with the **Meta Ads** and/or **Google Ads** connectors synced to the warehouse. **HubSpot** is
  optional (pipeline tiles read zero without it).
- For live actions (optional): a sign-in to **Meta Ads** and/or **Google Ads** through Graphed connections, done
  from the app's **Connections** page (one click each, on graphed.com). No tokens to create or paste. Launching a
  brand-new Meta ad also needs a Meta system-user token for now (below). Reddit Ads needs the user's own app.

## How it works

One Node (Express) process serves the UI (`public/*.html`) and the JSON API (`src/server.js`). Postgres holds
launches, creatives, pause decisions and the Google Ads agent's memory (`src/migrate.js`, run on every release).
Warehouse reads use the Graphed SDK credentials the platform injects. Images and videos go to project object storage.
The app is private behind the Graphed login; the only public path is `/api/reddit/callback` (inert without a
single-use state from the private connect route).

Every account-specific value is in config, never in code:

| File | What it holds |
|---|---|
| `clients/sources.json` | Brand (name, site, sign-up URL, default CTA, banned paths, rules for the AI editor), warehouse schema names for Meta / Google Ads / HubSpot, the ONE Meta action counted as a conversion, HubSpot attribution fields, Meta defaults (ad set, exclusion audiences) |
| `clients/utm_registry.json` | One `utm_campaign` slug per Meta ad set. A Meta launch into an unlisted ad set is refused |
| `clients/google-ads/client.config.json` | Google Ads customer id, Testers / Winners / Brand campaign ids, CPA bars, budget cap, ad copy pool, brand and competitor terms, product facts for the agent's prompt, conversion actions. `writes.enabled: false` |
| `clients/google-ads/core_automation.json` | The established campaigns the daily alerts watch, alert thresholds, negative-keyword rules. `apply_enabled: false` |

The full reference is `app/README.md` (features, config keys, pause rules, platform landmines) and `app/AGENTS.md`
(the Google Ads agent and the rules for changing the code).

```bash
<skill-dir>/scripts/deploy.sh --account <act_…>          # copy the app to apps/ai-ad-manager, check, deploy
graphed exec --project ai-ad-manager --account <act_…> -- sh -c 'node src/migrate.js; sleep 5'   # one-off command on the built image
```

`deploy.sh` copies `<skill-dir>/app/` to `apps/<slug>/` (flags `--slug`, `--name`, `--dir`, `--dry-run`). The first
run copies the config templates in `clients/` and stops until they are filled. Later runs update the code and keep
`clients/`, your `graphed.yaml` (a newer template lands next to it as `graphed.yaml.new`), `.graphed.json` and the cloud data.

## Default run

1. **Ask first.** The company name and website. Which ad accounts they run (Meta, Google Ads, both). Which CRM, and
   whether its deals carry the lead source (HubSpot's `hs_analytics_source` does by default). The sign-up or demo
   page ads point at, and pages ads must never point at (thank-you pages, 404). Say that writes stay off until they
   ask, and that the app costs nothing to run beyond hosting: warehouse reads are free, and only the AI image editor
   and keyword research spend credits.
2. **Find the warehouse schemas.**
   `graphed warehouse query --account <act> -- "SELECT name FROM system.databases WHERE name LIKE 'fb_ads_%' OR name LIKE 'google_ads_%' OR name LIKE 'hubspot_%'"`.
   No schema for a channel = that connector is not set up. Send the user to `graphed.com/warehouse/create/<slug>`
   (`metaads` / `googleads` / `hubspot`) and wait for the first sync. Two schemas for one channel: ask which account.
3. **Find the counted Meta conversion.** The app counts exactly one Meta action. List the candidates with their
   last-30-day volume:
   `graphed warehouse query --account <act> -- "SELECT action_type, sum(value) v FROM <meta schema>.basic_all_levels_actions WHERE date >= today() - 30 GROUP BY 1 ORDER BY v DESC LIMIT 20"`.
   Ask the user which one is their real conversion (usually an `offsite_conversion.custom.<id>` or
   `offsite_conversion.fb_pixel_lead`). Do not pick `link_click` or `landing_page_view`.
4. **Run the first deploy step.** `<skill-dir>/scripts/deploy.sh --account <act>`. It copies the app and the empty
   config, then stops.
5. **Fill `apps/ai-ad-manager/clients/sources.json`** with what steps 1-3 found: `brand`, `warehouse`,
   `meta.conversion_action`, and `hubspot` (`channel_values` are the values the source field takes for each
   channel; check with `SELECT property_hs_analytics_source, count() FROM <hubspot schema>.deal GROUP BY 1`).
   Leave `meta.default_ad_set` null unless the user names one.
6. **Fill `clients/google-ads/*.json`** if they run Google Ads: `google_ads.customer_id` (10 digits, no dashes),
   `display_name`, `product_one_liner`, `relevance.product_context` (what they sell and what they do NOT sell, so
   the term classifier can tell buyers from browsers), `promotion.brand_terms`, `competitor_names`,
   `landing_page_url`, `metrics.googleAdsSchema`, and in `core_automation.json` the `schema`, `hubspot_schema` and one
   entry per established campaign with its `role` (list them with
   `SELECT id, argMax(name, updated_at) name, argMax(status, updated_at) status FROM <google schema>.campaign_history GROUP BY id`).
   Leave the Testers / Winners campaign ids empty: the agent refuses to write until they exist.
7. **Deploy.** Run `deploy.sh` again. It checks the config, runs the typecheck and the 107 unit tests, deploys,
   and prints the URL.
8. **Check it.** Open the URL (Graphed login). The Meta and Google pages must show spend that matches the ad
   platforms within a day. Then the pause engine: `/#pauser` (or `GET /api/pauser/preview`) lists what it WOULD
   pause; go through it with the user, since it is the place to tune the thresholds (`PAUSER_*` env, see README).
9. **Report** the URL, the spend and conversions it shows for the last 30 days, the pipeline it attributes (or why
   it is zero), what the pause preview proposes, and that every write is off.
10. **Offer, do not start:** turning on writes (below), the Google Ads agent's daily job, staging creatives from
    their design tool with `bin/stage-creative.js`.

## Connecting the ad accounts

Reports never need this: they read the warehouse. Connecting is what lets the app act (clone, pause, launch, apply
negatives) and read live state for those screens.

1. Open the app → **Connections** (sidebar, under Settings). Click **Connect Meta Ads** and/or **Connect Google Ads**.
   A graphed.com sign-in opens in a new tab; the page turns to Connected by itself when it is done. A connection that
   already exists on the Graphed account (made in the CLI or another app) is offered under **Or use one already on
   this Graphed account**.
   - From the terminal instead: `graphed connect metaads` / `graphed connect googleads` (prints the sign-in link),
     then pick it on the Connections page, or set `META_CONNECTION_ID` / `GOOGLE_ADS_CONNECTION_ID`
     (`graphed connections list` shows the ids).
2. Pick the **ad account** (Meta, `act_…`) and the **customer account** (Google Ads, 10 digits) on the same page and
   Save. The sidebar shows both as connected.
3. Check: `GET /api/meta/verify` and `GET /api/google/verify` answer `ok: true` with `transport: "connection"`.

What runs through the connection:

| | Through the Graphed connection | Still needs the user's own key |
|---|---|---|
| Meta | every live read (ad sets, campaigns, audiences, ads, insights); pause / resume / archive (pause engine, approvals); copying an ad set and its ads, audience swap, rename (clone builder); video upload; new images; launching image and video ads (a paused copy of an ad of the same format with the new creative, checked against the spec and deleted if it differs); UTM re-tags (a copy with the new tags, the old ad paused); ad previews | an ad set spend cap on a clone (the connector cannot set one). Leave the cap off to use the campaign budget, or set `META_ACCESS_TOKEN`. |
| Google Ads | everything: GAQL reads, RSA launches, pauses, ad group and keyword creation, negatives, the Testers → Winners agent, the setup build and adjustments | nothing |

Launching through the Meta connection needs one existing ad in the ad account to copy (paused is fine). For
image ads it must be a placement-customized ad (different images per placement): Meta only takes new text and
images in a copy of one. A single image fills both slots. The app picks one of the same format, from the
destination ad set first. `META_TEMPLATE_AD_ID` pins one. A re-tag
through the connection makes a new ad: its likes, comments and stats stay on the old, paused ad.

Connecting does not turn on writes. The locks below still decide.

## Turning on writes (only when the user asks)

Each step is the user's decision. Read `app/README.md` → "Arming writes" first.

1. Connect the accounts (above). Only for what the connection cannot do (a Meta ad set spend cap) or without a
   connection, the user creates their own keys. Set each one with `graphed secrets set <NAME> --project ai-ad-manager`; the user
   types the value at the prompt. Never paste a token into chat, a file or a command line.
2. List each secret name under `services.web.env` in `graphed.yaml`, and under `jobs.pause-sweep.env` for the pause
   engine. A job does not inherit the service's env. A listed but unset secret holds the deploy.
3. The locks, in order, each with the user's yes: `ACTUATOR_LIVE=true` (launches, clones, archives really call the
   platform), then `PAUSER_LIVE=true` (the pause engine may pause; it needs both). Google Ads agent:
   `writes.enabled: true` in `client.config.json`. Core automations: `apply_enabled: true` in `core_automation.json`.
4. Redeploy with a changed tree (bump `package.json` `version`), then read `GET /health`: it reports `actuatorLive`,
   `pauserLive` and `armed` as the running process sees them.

## Rules

- **Writes stay off by default.** Never set a lock, a secret or `writes.enabled` / `apply_enabled` without the user's
  yes in this conversation. An approved launch goes live `ACTIVE`; say so before the first approval.
- **Config, not code.** Never write an account id, campaign id, ad set id, page path, brand name or product claim into
  code or a prompt. Add a config key.
- **One conversion.** The Meta dashboard and the pause engine count only `meta.conversion_action`. Changing it changes
  every number; tell the user.
- **The user's keys stay theirs.** Secrets only through `graphed secrets set`. Do not print them, log them or commit them.
- **Ad copy and landing pages come from the user.** Do not invent claims, prices or statistics in ads.
- `src/migrate.js` runs on every release: add tables and columns, never rewrite them.

## Costs (1 credit = 1¢)

| What | Credits |
|---|---|
| Hosting: the web service, Postgres, the two daily jobs | Graphed hosting, no credits |
| Dashboards, pause engine, Google Ads alerts (warehouse reads) | free |
| AI creative editor, one image edit (Nano Banana Pro) | ≈ 10 |
| Keyword research through Graphed Tools (DataForSEO) | ≈ 0.1-1 a call |

## Limits

- Meta conversions come from the connector's `basic_all_levels_actions` table; a conversion that is not a Meta pixel or CAPI event is not seen.
- Pipeline attribution is only as good as the CRM's source fields. Deals with no paid source read zero.
- The warehouse lags the platforms by up to a few hours; the pause engine stops when Meta data is older than
  `PAUSER_MAX_DATA_AGE_HOURS`.
- `graphed exec` can drop the output of a short command (add `; sleep 5`).

## Files

```
app/src/server.js          Express app: /health, every /api/* route, static public/
app/src/sources.js         loads clients/sources.json
app/src/channels.js        Meta + Google Ads dashboard queries      app/src/hubspot.js  pipeline attribution
app/src/meta.js            Meta reads + guarded writes (launch, clone, archive, video)
app/src/google.js          Google Ads REST (RSA launch, validateOnly preflight)
app/src/graphed_conn.js    Graphed connections: sign-in, stored choice, tool runs
app/src/meta_conn.js       Meta Graph calls → Graphed Meta Ads connection tools
app/src/google_conn.js     Google Ads REST calls → Graphed Google Ads connection tools
app/src/pauser.js          pause engine                              app/src/job_pause_sweep.js  its daily job
app/src/gcore.js           Google Ads alerts + negative proposals    app/src/job_gcore.js        its daily job
app/src/editor.js          AI creative editor (Graphed Tools)
app/src/migrate.js         Postgres schema (idempotent)
app/google-ads/            Google Ads Testers → Winners agent (TypeScript, Mastra) + tests
app/public/                index.html (dashboard, library, approvals, pauser, Google Ads agent, connections), approvals.html, gads-core.html
app/bin/                   local tools: stage creatives / launches / videos, digests, Google OAuth
app/clients/               the config files above
app/README.md              full reference                            app/AGENTS.md  Google Ads agent + code rules
```

## Done

The URL loads behind the Graphed login, the Meta and/or Google pages show spend that matches the platforms, the
pause preview lists its proposals (or none), `GET /health` says `armed: false` unless the user turned writes on, and
the report gives the user the URL and the numbers.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
