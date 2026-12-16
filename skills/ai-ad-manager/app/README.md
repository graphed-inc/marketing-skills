# AI Ad Manager

An ad operations app for Meta, Google Ads and Reddit that runs on Graphed Cloud.
Your coding agent (Claude Code, Cursor, Codex) builds and changes it; Graphed
supplies the warehouse, the Postgres database, object storage, cron jobs and the
private hosting behind the Graphed login.

What it does:

- **Dashboards** from the Graphed warehouse: Meta and Google Ads spend, reach,
  clicks, conversions by campaign, plus HubSpot pipeline and revenue attributed
  to each channel.
- **Creative library**: every ad image or video with its copy, three sizes
  (1:1, 9:16, 1.91:1), an AI editor for light copy / layout edits, ratings and a
  reference library that keeps the creative style varied.
- **Launch approvals**: a creative or a Google RSA becomes a `pending_approval`
  launch; a person edits and approves it; only then does it go to the platform.
- **Meta tools**: duplicate a winning ad set, copy ads between ad sets, archive
  paused ads, video ads with per-placement sizes.
- **Pause engine**: a daily job that retires losing Meta ads so the rest get a
  fair test (two locks; dry-run by default).
- **Google Ads agent**: a daily Mastra agent that runs a Testers → Winners
  search-term loop on two campaigns, with an approval queue and Undo.
- **Google Ads core-campaign automations**: daily alerts and negative-keyword
  proposals for the account's other campaigns; nothing is written until a person
  approves.

**Writes are off by default.** Without ad platform secrets every write path
answers "not configured" or returns the exact payload it *would* send.

## Layout

| Path | What |
|---|---|
| `graphed.yaml` | Graphed manifest: one `web` service, the `pause-sweep` and `gads-core-daily` jobs, release (migrations), Postgres |
| `src/server.js` | Express app: `/health`, every `/api/*` route, static `public/` |
| `src/sources.js` + `clients/sources.json` | Every account-specific value (see below) |
| `src/warehouse.js` | Graphed warehouse client (`GRAPHED_WAREHOUSE_URL` + `GRAPHED_TOKEN`) |
| `src/channels.js`, `src/hubspot.js`, `src/conversions.js` | Dashboard queries |
| `src/meta.js`, `src/google.js`, `src/reddit.js` | Platform connectors (read + guarded writes) |
| `src/pauser.js`, `src/job_pause_sweep.js` | Pause engine + its cron entry |
| `src/gcore.js`, `src/job_gcore.js`, `src/gcore_db.js` | Google Ads core-campaign automations |
| `src/gads_setup.js`, `src/gads_bootstrap.js`, `src/gads_adjust.js` | Google Ads agent setup checklist and helpers |
| `src/editor.js` | AI creative editor (HTML source edits + image edits via Graphed Tools) |
| `src/db.js`, `src/migrate.js` | Postgres access and the idempotent schema |
| `src/storage.js` | Project object storage (presigned PUT/GET) |
| `src/dataforseo.js` | Optional direct DataForSEO client (falls back to Graphed Tools) |
| `google-ads/` | The Google Ads agent (Graphed `google-ads` kit, TypeScript, Mastra) |
| `public/index.html` | Dashboard, library, approvals, pauser, Google Ads agent pages |
| `public/approvals.html`, `public/gads-core.html` | Approval queue; core-campaign proposals |
| `bin/*.js` | Local tools that talk to the deployed app (staging, reports) |
| `commands/ad-pause.md` | A Claude Code command that posts the pause digest |
| `docs/` | UTM naming convention, HubSpot attribution notes |
| `meta_ad_ruleset.md` | The Meta ad build rules the launch code follows |

## Configuration

### `clients/sources.json` — the account

Everything account-specific the app reads lives here, so pointing it at another
Graphed account is a config change:

- `brand`: `name`, `app_title`, `site` (default ad destination), `signup_url`,
  `default_cta`, `banned_paths` (pages ads may never point at), `editor_rules`
  (brand rules sent to the AI editor with every edit), `meta_guardrails` (shown in
  the clone builder).
- `warehouse`: the warehouse schema names for Meta, Google Ads and HubSpot. Find
  them with `graphed warehouse query -- "SELECT name FROM system.databases"`.
- `meta`: `conversion_action` (the ONE Meta action counted as a conversion, see
  `src/conversions.js`), `launch_date`, `default_ad_set` (where a launch with no
  ad set goes; null = always pick one), `default_exclude_audiences` (pre-checked
  exclusions when cloning an ad set), `always_video_ad_sets` (extra targets for
  every video from `bin/stage-video.js`).
- `hubspot`: which deal fields carry channel attribution and the qualified date.

### `clients/utm_registry.json` — Meta UTM slugs

One `utm_campaign` slug per Meta ad set id. A Meta launch into an unlisted ad set
is refused, so add each ad set before launching into it. Rules in
`docs/utm_naming_convention.md`.

### `clients/google-ads/` — Google Ads

- `client.config.json`: the agent's config — customer ids, Testers / Winners /
  Brand campaign ids, CPA bars, budget cap, RSA copy pool, competitor and brand
  terms, `product_one_liner` and `relevance.product_context` (the product facts
  the agent's prompt and the term classifier read), conversion actions
  (`signals`), landing-page allowlist, and `setup` (recommended / avoided shared
  negative lists). **`writes.enabled: false`** makes every mutate `validateOnly`.
- `core_automation.json`: the established campaigns the core automations watch,
  alert thresholds, negative-keyword rules. **`apply_enabled: false`** blocks the
  approve route from writing.
- `seed.example.json`: an example keyword seed (DataForSEO `keywords_for_site`).
- `adjustments/`: hand-applied change files shown on the agent's timeline.

## Local development

```sh
npm install
graphed dev run --account <your account id> -- npm start
# open http://localhost:3000
```

`graphed dev run` injects `GRAPHED_WAREHOUSE_URL` and `GRAPHED_TOKEN`, so the
warehouse and Graphed Tools work locally as they do in the cloud. Without
`DATABASE_URL` the dashboards still load; library, launches and the pauser need
Postgres (`npm run migrate` against a local database, or work in the cloud).

Checks:

```sh
npm run typecheck          # the google-ads TypeScript
npm run test:google-ads    # the google-ads unit tests
npm run test:app           # app guards: URL/IP classifier, CSRF, ids, storage keys, token crypto
```

## Deploy

```sh
graphed deploy --account <your account id>
```

The release step runs `npm run migrate` (idempotent). After the first deploy the
CLI writes `.graphed.json`, so later commands can omit `--account`.

## Connections (Meta Ads, Google Ads)

The app acts on the ad accounts through **Graphed connections**: the user signs in once on graphed.com and Graphed
keeps the OAuth tokens. The app stores only the connection id and which ad account / customer to use
(`ad_connections` table). Every live call is a Graphed Tools run with that connection.

- **Connect:** sidebar → Settings → **Connections** → *Connect Meta Ads* / *Connect Google Ads*. The sign-in opens in
  a new tab and the page polls until it is active. *Or use one already on this Graphed account* adopts a connection
  made elsewhere (`graphed connect metaads`, another app). Then pick the ad account / customer and Save.
- **Env instead of the page:** `META_CONNECTION_ID` / `GOOGLE_ADS_CONNECTION_ID` (ids from `graphed connections
  list`) with `META_AD_ACCOUNT_ID` / `GOOGLE_ADS_CUSTOMER_ID`. A choice made on the page wins.
- **API:** `GET /api/connections`, `GET /api/connections/available`, `POST /api/connections/:provider/start`,
  `POST /api/connections/:provider/use {connectionId}`, `GET /api/connections/:provider/accounts`,
  `POST /api/connections/:provider/account {account, name}`, `POST /api/connections/:provider/remove`
  (`provider` = `meta` | `google`). Disconnecting signs out a connection the app made; one it borrowed stays on the
  Graphed account.

How calls map (`src/meta_conn.js`, `src/google_conn.js`):

| Call | Connection tool |
|---|---|
| Meta reads (`<id>?fields=…`, `<id>/<edge>?fields=…&limit=…`, insights) | `METAADS_GET_OBJECT` with Graph field expansion (`adsets.limit(200){…}`) |
| Meta pause / resume / archive | `METAADS_SET_AD_OBJECT_STATUS` |
| Meta ad and ad set copies (`/copies`) | `METAADS_COPY_AD_OBJECT` |
| Meta ad set patch on a clone (targeting, name, status) | `METAADS_UPDATE_AD_SET_TARGETING`, `METAADS_RENAME_AD_OBJECT`, status |
| Meta video upload by URL | `METAADS_CREATE_AD_VIDEO` |
| Meta new ad (launch, video launch, clone rescue): `/adcreatives` + `/ads` | `METAADS_COPY_AD_OBJECT` of a template ad with `creative_parameters` = the full creative spec, PAUSED, read back and compared (deleted if it differs), then `RENAME_AD_OBJECT` and the launch status |
| Meta image upload (`/adimages`) | `METAADS_CREATE_AD_CREATIVE` with `image_url` (Meta downloads it), hash read back, creative deleted |
| Meta UTM re-tag (creative swap) | a copy of the ad with the new creative, same ad set and status; the old ad is paused. Stats, likes and comments stay on the old ad |
| Meta ad preview (`generatepreviews`) | `METAADS_GENERATE_AD_PREVIEWS` |
| Meta ad set spend cap / minimum | **not available**: uses `META_ACCESS_TOKEN` when set, otherwise the clone stops before its first write and says so |

Template ad: the copy needs one existing ad in the ad account. The app picks one of the same format (placement
images or single, image or video) from the destination ad set, then the account; `META_TEMPLATE_AD_ID` pins one.
Through the connection every image ad goes out as placement images (a single image carries both labels), because
Meta keeps a template's text when a copy overrides a plain link ad, and refuses a plain asset feed. So an image
template must be a placement-images ad.
| Google Ads `googleAds:search` | `GOOGLEADS_SEARCH_GAQL` (paged) |
| Google Ads `googleAds:mutate`, `<resource>:mutate` | `GOOGLEADS_BATCH_MUTATE` (one operation family per item) |

The connection tools speak snake_case; `google_conn.js` sends snake_case keys and turns responses back into the
REST camelCase shape, so the rest of the app is the same on either transport. A connection does not arm anything:
the locks below still decide every write.

## Arming writes

Writes need two things: a way to reach the platform (a Graphed connection above, or the platform secrets below), and
the locks.

1. Connect Meta Ads / Google Ads on the Connections page. Without a connection, or for what the Meta connection
   cannot do (an ad set spend cap), set the secrets (values are typed at the prompt, never inline):

   ```sh
   graphed secrets set META_ACCESS_TOKEN
   ```

   | Platform | Secrets / env |
   |---|---|
   | Meta | `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID`, `META_IG_ACTOR_ID` (needed for 3-size ads that deliver to Instagram), optional `META_PAGE_ID`, `META_API_VERSION` |
   | Google Ads | `GOOGLE_ADS_SA_JSON_B64` (service account added as a user on the Ads account, preferred; `GOOGLE_ADS_SA_DELEGATE=true` + `GOOGLE_ADS_IMPERSONATE_EMAIL` for domain-wide delegation) **or** `GOOGLE_ADS_CLIENT_ID` / `GOOGLE_ADS_CLIENT_SECRET` / `GOOGLE_ADS_REFRESH_TOKEN` (`node bin/google-oauth.js` mints the token); plus `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_CUSTOMER_ID`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID` (MCC, optional), `GOOGLE_ADS_API_VERSION` |
   | Reddit Ads | `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_REDIRECT_URI` (`https://<your service>/api/reddit/callback`), `REDDIT_AD_ACCOUNT_ID`, `TOKEN_KEY` (long random string, e.g. `openssl rand -hex 32`; encrypts the stored Reddit tokens, AES-256-GCM, and the app refuses to store a token without it); then open `/api/reddit/connect` once |
   | DataForSEO (optional) | `DATAFORSEO_AUTH` = base64 `login:api_password`; without it research uses Graphed Tools |

2. List the names under `services.web.env` in `graphed.yaml`, **and** under each
   job that needs them (`jobs.pause-sweep.env` for the pauser). A job does not
   inherit the service's env, and every listed name is a required secret: the
   deploy waits (`waiting_for_secrets`) until each has a value.

3. Turn on the locks:
   - **`ACTUATOR_LIVE=true`** (lock 1): launches, pauses, clones and archives
     really call Meta / Google. Without it each write returns its dry-run payload.
   - **`PAUSER_LIVE=true`** (lock 2): the pause engine may pause ads. It needs
     **both** locks; with either off it records the full hit list and makes no
     Graph calls.
   - Google Ads agent: `writes.enabled: true` in `client.config.json`. The daily
     agent and its Undo / Approve buttons use only this lock (an Undo with it off
     is validated, not sent). The setup build and adjustments
     (`POST /api/gads-agent/bootstrap|adjust` with `mode: "apply"`) need it **and**
     `ACTUATOR_LIVE=true`; otherwise they answer 409.
   - Core automations: `apply_enabled: true` in `core_automation.json` **and**
     `ACTUATOR_LIVE=true`, for both applying and undoing a negative.

4. Redeploy with a changed tree. `graphed secrets set` restarts nothing, and
   `graphed deploy` only rolls out a new image when the tree changes, so bump
   `package.json` `version` (or change any file), deploy, then read `GET /health`:
   it reports `pauser.pauserLive`, `actuatorLive` and `armed` as the running
   process sees them.

Approval is the single gate for a launch: an approved ad ships `ACTIVE`
(`LAUNCH_AD_STATUS` in `src/meta.js`; set it to `"PAUSED"` for a second manual
step). A cloned ad set always lands paused.

## Local tools (`bin/`)

The deployed app is private, so these tools sign in with a Graphed session cookie
(from `graphed services list` → `launch_url`; needs a signed-in `graphed` CLI).
The staging tools also need **`APP_URL`** = your service URL
(`APP_URL=https://svc-xxxx.graphed.cloud node bin/…`); there is no default and they
stop with a message when it is unset.

| Tool | What |
|---|---|
| `stage-creative.js --manifest <file> [--print\|--dry]` | Upload images to storage and create library rows. Refuses `built:true` on a partial size set and requires `copy.link`. |
| `complete-sizes.js --manifest <file>` | Add missing sizes to existing library rows (merges `image_keys`). |
| `stage-launch.js --dir <folder> --name <ad> …` | Finished image ad → pending Meta launch. Defaults: link = `brand.site`, CTA = `brand.default_cta`. |
| `stage-google-launch.js --name <rsa> --headlines "A\|B\|C" --descriptions "D\|E"` | RSA copy → pending Google launch (`--print` works without `APP_URL`). |
| `stage-video.js <mp4…> --copy copy.json --adset <id>` | Videos → library → pending Meta video launch; Meta processing done before approval. |
| `attach-source.js <creativeId> <index.html>` | Attach the HTML a creative was rendered from so the editor can re-render all sizes. `AGENTS_ROOT` = where your creative pipeline writes. |
| `sync-copy.js` | Pull approved / edited copy into a local learnings file (`AD_COPY_LEARNINGS`). |
| `pause-report.js`, `gcore-report.js`, `gagent-report.js` | Print the pause, core-campaign and Testers digests as markdown for a chat post. |
| `google-oauth.js` | Mint a Google Ads OAuth refresh token locally. |

## Pause engine (`src/pauser.js`)

When ads launch faster than they are retired, Meta concentrates delivery on a few
and the rest never get a fair read. The `pause-sweep` job (daily) pauses losers and
records every decision; `/#pauser` shows them; `bin/pause-report.js` prints a digest.

**CTR does not predict conversion.** CTR selects candidates; conversions veto. Any
ad with a conversion is never paused.

Rules (precedence order; first match wins per ad):

| Rule | Fires when | Unit |
|---|---|---|
| `dead_clicks` | ≥ 1,000 impressions (14d) and ≤ 1 click | ad |
| `peer_ctr` | CTR < 50% of its ad set's peer CTR on both 7d and 14d | ad |
| `concept_no_conversions` | concept (same ad name across ad sets) spend since launch ≥ the limit with zero conversions | every active instance |
| `active_cap` | ad set over the active-ad cap → pause the overflow, starved ads first | ad set |

Guardrails: never take an ad set to zero active ads; a new-ad grace window
exempts `peer_ctr` and `active_cap`; ad sets with almost no spend are skipped by
the cap; a per-run pause limit (worst first) with a smaller quota for the cap; ads
the engine already paused are excluded (the warehouse lags); stale Meta data stops
the sweep.

Every threshold is an env var with a default you should tune per account:
`PAUSER_ACTIVE_CAP`, `PAUSER_PEER_CTR_RATIO`, `PAUSER_CONCEPT_SPEND_LIMIT` (aim for
2-3× `PAUSER_PROVEN_CAC`, the cost per conversion of concepts with 2+ conversions),
`PAUSER_PROVEN_CAC`, `PAUSER_MIN_IMPRESSIONS`, `PAUSER_NEW_AD_GRACE_DAYS`,
`PAUSER_MIN_ADSET_SPEND_14D`, `PAUSER_MAX_PAUSES_PER_RUN`,
`PAUSER_MAX_CAP_PAUSES_PER_RUN`, `PAUSER_MAX_DATA_AGE_HOURS`.

Endpoints: `GET /api/pauser/preview` (dry-run hit list, same `evaluate()` as the
job — the calibration surface), `POST /api/pauser/run`, `GET /api/pauser/history`
(`?runId=` / `?adId=`), `POST /api/pauser/resume/:adId` (undo; only for an ad the
engine itself paused, recorded as a recalibration signal).

## Google Ads

See `AGENTS.md` for the agent and the core-campaign automations.

The launch connector (`src/google.js`) uses the Google Ads REST API. It drops a
Responsive Search Ad (3–15 headlines ≤ 30 chars, 2–4 descriptions ≤ 90 chars) into
an existing Search ad group. A headline may end in a pin tag (`[H1]`–`[H3]`,
`[D1]`–`[D2]`). Endpoints: `GET /api/google/verify`, `/api/google/adgroups`,
`/api/google/validate?id=<launchId>` (Google's `validateOnly` preflight). Set
`GOOGLE_DEFAULT_AD_GROUP_ID` for a default target.

## Where copy lives

- `creatives.copy` is the durable home: what the library shows and what a push
  builds from.
- `launches.package` is one attempt at a push.

Saving edits on an approval card writes to both, and the first human edit freezes
the machine draft in `meta.copyOriginal`, so a later re-push never restores the old
wording and `bin/sync-copy.js` can show draft → final diffs.

`POST /api/launch/:id/retry` clones a finished launch into a new pending one,
linked by `retry_of` (never `parent_id`, which means "replaces a live ad"). It
refreshes image keys only, never copy, and by default targets only the ad sets that
failed.

`built` means "has the full 3-size set". Thumbnails key off "has any image";
Push to Meta is gated on `built`.

## Security

- **Private by default.** Every route sits behind the Graphed login except
  `GET /api/reddit/callback`, which does nothing without a single-use state.
- **CSRF.** Every non-GET `/api` call from a browser must come from the app's own
  origin (`Sec-Fetch-Site`, else `Origin` vs `Host`); cross-site calls get 403.
  Server-to-server callers without those headers (the `bin/` tools) pass. Extra
  trusted origins: `ALLOWED_ORIGINS` (comma separated).
- **Server-side fetches of a URL a caller gave** (`/api/references/from-url`,
  legacy `imageUrl` / `images` on a Meta launch) go through `src/safe_fetch.js`:
  public http(s) hosts on ports 80/443 only (private, loopback, link-local, CGNAT,
  ULA and metadata addresses and `.local` / `.internal` names are refused), each
  redirect re-checked (max 3), 15 MB cap, image content type required.
- **Creative HTML is untrusted.** The server renderer (Playwright) has no network
  except `data:` / `blob:` and Google Fonts (`EDITOR_ALLOWED_HOSTS` adds https
  hosts); it uses Chromium's sandbox when the container allows it
  (`EDITOR_CHROMIUM_SANDBOX=off` skips the try) and the image runs as the
  non-root `node` user. The editor shows previews in `<iframe sandbox="allow-scripts">`
  without same-origin access.
- **Ids and keys.** Meta ids must be numeric (400 otherwise); storage keys must be
  under `creatives/` or `references/`; uploads accept `image/*` and `video/*` only.
- **Digest links** (`/gads-core.html?run=…&k=…&auto=1`) never write on page load;
  the page asks for a confirm click.

## Platform landmines

**Graphed**
- A `jobs.*` block does not inherit the service's `env`; a missing name reads as
  `undefined` with no error.
- Every name under `env` is a required secret; the deploy waits until it is set.
- A secret change needs a new image (see Arming writes).
- `retries: 0` on the pause sweep is deliberate: a retry would re-evaluate after
  some pauses landed.

**Meta**
- Subcode 2490392 ("You Must Also Select Instagram Explore"): an ad set can hold a
  placement list Meta will not accept on write. `/copies` fails; the clone
  pre-flight adds the missing companion position (`POSITION_REQUIRES`).
- Subcodes 3858504 / 2490085: old creatives fail to copy on retired fields; the
  clone rebuilds them (`copyAdViaRebuild()`) and diffs against the source.
- Code 17 (too many API calls): transient codes are retried with backoff; the
  dashboard never fills from the Graph API unless `META_LIVE_FILL=true`.
- Subcode 1487390: asset-customization rules must cover every placement the ad
  set targets; they are built from the ad set's real placements.
- A partial clone is resumable: `POST /api/launch/:id/copy-missing-ads`.
- An ad set holds at most 50 non-archived ads; `stage-video.js` archives the
  weakest paused ones first.
