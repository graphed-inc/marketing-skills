# Meta Ad Ruleset

The settings AI Ad Manager uses when it builds Meta ads in existing ad sets through
the Marketing API. They override Meta's defaults so ads are built on purpose, not by
whatever Meta switches on. Rule ids (C1, AS4, A16, …) are cited in `src/meta.js`.

- **[DEFAULT]** = a value the tool sets on every build unless told otherwise.
- **[GUARD]** = a rule that overrides or strips a setting Meta turns on by default.

Account-specific values (pages, pixel, audiences, ad sets, brand site) come from
`clients/sources.json` and the `META_*` secrets, never from this file. Change a
default here and in code together.

"Launch / duplicate a campaign" usually means the **ad-set level**; confirm which is
meant before acting.

---

## Campaign

| # | Setting | Value | Type | Why |
|---|---------|-------|------|-----|
| C1 | Objective | **Leads** or **Sales** conversion objective | [DEFAULT] | Optimize toward the conversion that matters; awareness is the exception. |
| C2 | Special ad categories | **None** unless the product needs one | [GUARD] | Meta must not auto-apply a category the product does not belong to. |
| C3 | Budget level | **Campaign budget (Advantage campaign budget)** | [DEFAULT] | One budget per campaign, not per ad set. |
| C4 | Bid strategy | **Cost per result** or **Maximize conversions** | [DEFAULT] | Matches the conversion objective; pick per instruction. |
| C5 | Reference budget | A standing figure for suggestions when none is given (set per account) | [DEFAULT] | |
| C6 | Standing campaigns | **Select an existing campaign** (prospecting, retargeting, …) | [DEFAULT] | The tool does not invent new campaigns without instruction. |
| C7 | New-campaign starting budget | **Capped** (default $100/day; tune per account) | [GUARD] | Protects against overspend on an unproven campaign. |
| C8 | Budget at launch | **Always confirm the budget** — never assume | [GUARD] | Budget is a launch-time decision, not a default. |
| C9 | Budget changes | The tool **never sets or changes budgets** on its own; it **suggests** | [GUARD] | Budget control stays with a person. |
| C10 | Advantage+ recommendations | **Off** | [GUARD] | Only on when a person asks for it. |

**Preferred workflow:** duplicate an existing ad set **inside the same campaign** to
inherit its settings. On duplicate, strip the trailing `- Copy` and extra spaces from
the name.

---

## Ad set

| # | Setting | Value | Type | Why |
|---|---------|-------|------|-----|
| AS1 | Destination | **Website** | [GUARD] | Traffic goes to the site, not to on-Meta lead forms (unless asked). |
| AS2 | Optimization goal | **Leads** (default); **Conversions** or **Daily unique reach** when asked | [DEFAULT] | Leads is the standard. |
| AS3 | Conversion event | The account's conversion (`meta.conversion_action` in `clients/sources.json`) | [DEFAULT] | One event, counted once (see `src/conversions.js`). |
| AS4 | Attribution window | **Confirm per account** (standard vs the longest click + view window) | [GUARD] | Decide on purpose; don't accept a default by accident. |
| AS5 | Dynamic creative | **Off** | [GUARD] | Creative combinations are chosen by people. |
| AS6 | End date | **None** unless a timeline is given | [GUARD] | Ad sets run open-ended by default. |
| AS7 | Start | **Now** unless a timeline is given | [DEFAULT] | |
| AS8 | Geo | **Pinned to the account's target countries** | [GUARD] | Meta may broaden geo; keep it fixed. |
| AS9 | Language | **The market's language** | [DEFAULT] | |
| AS10 | Age / gender | **No limits** unless asked | [DEFAULT] | Let audience + optimization decide. |
| AS11 | Audience | **A named saved audience supplied by a person** | [GUARD] | The tool never invents an audience. |
| AS12 | Exclusions | **Attach the account's standing exclusions** (`meta.default_exclude_audiences`, e.g. customers, competitors, wrong-fit industries) | [GUARD] | Meta attaches none by default. |
| AS13 | Advantage+ audience / detailed-targeting expansion | **Off** | [GUARD] | Never let Meta add people beyond the chosen audience. |
| AS14 | Placements | **Automatic placements allowed, minus Audience Network** | [GUARD] | Placement optimization is fine; audience-widening surfaces are not. |

---

## Ad

| # | Setting | Value | Type | Why |
|---|---------|-------|------|-----|
| A1 | Format | **One image in three sizes** (square, vertical, horizontal) = one ad | [DEFAULT] | Every placement gets the right ratio. |
| A2 | Ad name | **One stable name reused across ad sets / campaigns** | [DEFAULT] | Concept-level reporting (the pause engine rolls up by name). |
| A3 | Facebook Page | The account's page (`META_PAGE_ID` or the ad set's page) | [DEFAULT] | |
| A4 | Instagram account | The account's Instagram (`META_IG_ACTOR_ID`) | [DEFAULT] | Required for 3-size ads that deliver to Instagram. |
| A5 | Publishing | **Upload the creative files**; keep the ad set's placements | [DEFAULT] | Consistent asset handling. |
| A6 | Primary text | **Short and front-loaded** | [DEFAULT] | It is often cut off. |
| A7 | Headline | **Written and approved before launch** | [DEFAULT] | |
| A8 | Description | **Repeats the main CTA** (e.g. Book a demo / Sign up for free / Get started free) | [DEFAULT] | Reinforces the action. |
| A9 | Lengths | **Match the best recent ads**, image and video separately | [DEFAULT] | Norms come from what works now. |
| A10 | Meta's suggested variants | **Not selected** unless one is clearly good | [GUARD] | Meta adds variants on its own. |
| A11 | CTA button | **Closest match Meta allows**: "Book a demo" → **Learn more**; "Sign up" → **Sign up** | [GUARD] | Meta has no "Book a demo" button. |
| A12 | Destination URL | **Chosen per ad**; a general brand ad → the homepage (`brand.site`) | [DEFAULT] | Match the page to the ad. Never a path in `brand.banned_paths`. |
| A13 | Display link | **Clean host** (no UTMs) | [DEFAULT] | |
| A14 | Browser add-ons | **None** unless asked | [GUARD] | |
| A15 | Tracking | **Website and offline events both on**; UTMs in URL parameters | [GUARD] | Full conversion tracking. |
| A16 | 50-ads-per-ad-set cap | **Never delete ads.** The tool may archive weak *paused* ads to free slots; active ads are never touched | [GUARD] | Deletion is human-only. |

### Advantage+ creative enhancements

| Enhancement | Setting | Type |
|-------------|---------|------|
| Text overlays | **OFF** | [GUARD] |
| Text improvements | **OFF** | [GUARD] |
| Website highlights / site extensions | **OFF** | [GUARD] |
| Meta auto-generated video variations | **OFF** | [GUARD] |
| Any other enhancement on by default | **OFF, or ask** | [GUARD] |

Field names in `degrees_of_freedom_spec.creative_features_spec` change between Graph
API versions: check them against the live API before wiring a new one.

---

## UTM convention

Built on every ad, in `url_tags` (not appended to `link`; the destination stays a
clean landing page):

```
utm_source=meta-ads&utm_medium=paid-social&utm_campaign=<adset-slug>&utm_content=<ad-name-slug>&fbadset={{adset.id}}
```

- `utm_campaign` carries the **ad set**, not the campaign. The slug comes from
  `clients/utm_registry.json`, **keyed on ad set id**: never derived from a name,
  never inherited from sibling ads, never the campaign name. An unregistered ad set
  is a hard fail.
- A **clone re-resolves** its tags for the destination ad set; carrying the source's
  `url_tags` forward mislabels traffic.
- If your CRM keeps the campaign value in a fixed dropdown, add the CRM option first,
  then the registry entry, or the value lands as unrecognized.
- Slugs: lowercase, spaces → hyphens (ad name `Spring Promo` → `utm_content=spring-promo`).

Full rules: `docs/utm_naming_convention.md`.

---

## Naming

| Object | Pattern | Example | Notes |
|--------|---------|---------|-------|
| Campaign | An existing standing campaign — **select, never create** | `Retargeting 90` | |
| Ad set | `[Segment] – [Angle]`, short and UTM-safe | `SaaS 10-200 – Automated Reporting` | On duplicate, strip `- Copy` and extra spaces. |
| Ad | **Stable name reused everywhere** | `Spring Promo` | Lowercase, dashes, short in code (`slugName`). |

---

## How the rules map to the Marketing API

### Campaign (`/act_<id>/campaigns`)
- **C1** → `objective` = `OUTCOME_LEADS` (or `OUTCOME_SALES`).
- **C2** → `special_ad_categories` = `[]`.
- **C3** → `daily_budget` / `lifetime_budget` on the campaign; no ad-set budget.
- **C4** → `bid_strategy` = `COST_CAP` or `LOWEST_COST_WITHOUT_CAP`.
- **C7 / C8** → validation: refuse a new campaign's `daily_budget` above the cap; require an explicit budget.
- **C9** → the actuator never POSTs budget fields on existing objects.

### Ad set (`/act_<id>/adsets`)
- **AS1** → `destination_type` = `WEBSITE`.
- **AS2** → `optimization_goal` = `LEADS` / `OFFSITE_CONVERSIONS` / `REACH`.
- **AS3** → `promoted_object` = `{ pixel_id, custom_conversion_id }` for the account's conversion.
- **AS4** → `attribution_spec`.
- **AS5** → `is_dynamic_creative` = `false`.
- **AS6 / AS7** → `end_time` omitted, `start_time` = now unless a timeline is given.
- **AS8** → `targeting.geo_locations.countries`.
- **AS9** → `targeting.locales`.
- **AS11** → `targeting.custom_audiences`.
- **AS12** → `targeting.excluded_custom_audiences`.
- **AS13** → `targeting.targeting_automation.advantage_audience` = `0`.
- **AS14** → `publisher_platforms` without `audience_network`.

### Ad + creative (`/act_<id>/ads`)
- **A1** → `asset_feed_spec.images` with placement rules for the three ratios (rules must cover every placement the ad set targets).
- **A2** → `ad.name`.
- **A3 / A4** → `object_story_spec.page_id`, `instagram_user_id`.
- **A6 / A7 / A8** → `message`, `name`, `description`.
- **A11** → `call_to_action.type` (`LEARN_MORE`, `SIGN_UP`, …).
- **A12** → `link`. **A13** → `caption`.
- **A15** → pixel + offline event set in `tracking_specs`; UTMs in `url_tags`.
- **A16** → no ad-delete capability in the actuator.
- **Status** → an approved ad ships with `LAUNCH_AD_STATUS` (default `ACTIVE`, set `PAUSED` for a manual second step); a cloned ad set always lands paused.
