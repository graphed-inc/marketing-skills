# TAM Database — instructions for agents and teammates

> **Always query the shared account database before researching an account or contact. Return existing results with source and freshness. Do not call Store Leads, Apollo, Graphed enrichment tools, or other providers to fill a gap during a normal team query. Return the missing fields and an admin refresh request instead. Use the shared field definitions and stable account IDs. Never invent unavailable values.**

Put this file (or its contents) in your agent's instructions — e.g. a `CLAUDE.md`, a project instruction, or a skill.

## Access

| What | How |
| --- | --- |
| Web app (people) | `https://svc-REPLACE.graphed.cloud` — sign in with your Graphed account. Private; nothing is public. |
| Read API (agents) | `https://svc-REPLACE.graphed.cloud/api/v1/…` with header `Authorization: Bearer $TAM_API_KEY` |
| Getting a key | Ask your admin (`npm run admin -- keys create`). Keys are read-only (they can also file a refresh request) and may expire. Keep it in your agent's environment as `TAM_API_KEY`; never paste it into chat or commit it. |
| Scopes | A plain key sees company data only. `contacts` adds people (contact names, emails, LinkedIn, named hires / champions / sign-ups, recent website events, the `sequence` export). `customers` allows filters that return current customers (`crm_exclude=none`, `crm_stage=customer`). Without the scope: people fields come back `null` / empty and customer filters get `403`. |
| Limits | 60 requests a minute per key, exports 10 an hour per key, 500 unfinished refresh requests per key. Over a limit → `429` with `retry-after`. |

Requests without a valid, unexpired key get `401`. Bad `page` / `limit` values get `400`. There is no SQL endpoint and no way to start enrichment from the API.

## Endpoints

| Method + path | Returns |
| --- | --- |
| `GET /api/v1/accounts?<filters>&page=1&limit=50` | `total`, `gaps` (how many matches lack each key value), `accounts[]` with current values, `provenance` (source + date per field) and `signal_expires`. `limit` ≤ 200. |
| `GET /api/v1/accounts/{id}` | One account: current values, **every observation** (value, source, observed date, event date, method, confidence, source row or provider run), enrichment runs, refresh requests. |
| `GET /api/v1/fields` | The data dictionary (meaning, type, freshness window, date basis, precedence). |
| `GET /api/v1/segments` · `GET /api/v1/segments/{slug}?page=1` | Saved segments and one page of a segment's accounts. |
| `GET /api/v1/export?<filters>` or `?segment_slug={slug}` | CSV (≤ 25,000 rows; header `x-truncated: true` if cut). Includes account IDs, values, per-field source/as-of/date-basis, competitor status, last-updated. Each export records the exact account IDs. |
| `POST /api/v1/refresh-requests` | Body `{"account_ids":[123],"fields":["revenue_annual_usd"],"requested_by":"you@example.com","note":"why"}` → `202`. Queues the request for an admin; **nothing is bought.** |

```sh
curl -s -H "Authorization: Bearer $TAM_API_KEY" \
  "https://svc-REPLACE.graphed.cloud/api/v1/accounts?segment=ecommerce&platform=Shopify&revenue_min=2000000&revenue_max=20000000&store_age_max_years=5"
```

## Filters (allowlisted — unknown keys are rejected)

| Filter | Meaning |
| --- | --- |
| `q` | domain prefix or name contains |
| `segment` | `ecommerce` or `saas` |
| `subsegment` | comma list of e-commerce sub-segments, e.g. `Pet,Beauty & Personal Care` |
| `industry` | industry path prefix, e.g. `Pets & Animals` |
| `platform`, `country`, `state` | comma lists (HQ location, not selling regions) |
| `revenue_min`, `revenue_max` | **annual USD estimate** |
| `store_age_max_years`, `store_age_min_years` | computed from the store-created date |
| `store_lt_3y_reported` | the TAM sheet's own `Store < 3 Years` flag, as reported |
| `new_leader` | a new leader in the buying team: `any` = either of the below · `reported` = sheet flag, unexpired (90 days from the sheet date) · `dated` = a dated start/announcement in the last 90 days |
| `buyer_team_max` | at most this many people in the buying team (`buyer_team_size`: the departments in `clients/company.json` `buyer_departments`) |
| `website_visit` | `reported` = sheet flag, unexpired (365 days) · `dated` = a dated first-party visit in the last 12 months |
| `competitor` | comma list of competitor keys from `clients/company.json`; matches status `confirmed` or `likely` |
| `lost_to` | the latest closed-lost deal went to this tool (a competitor or alternative key, or `any`) |
| `lost_reason` | the real lost reason (`winback`, `any`, or reasons from the fixed list) |
| `pain` | pain tags from sales calls (`cost`, `support`, `manual_work`, `team_capacity`, `reporting`, `data_quality`, `integration_sync`, `results`, `speed`, `tool_sprawl`, `onboarding`, `growth`) |
| `has_currency_selector`, `has_pricing_page`, `has_demo_cta`, `has_signup_cta`, `hit_any_signal` | `true` / `false` |
| `intl` | sells internationally: `currency` (the site has a currency selector) |
| `saas_motion` | `demo` (sales-led: demo CTA), `signup` (self-serve: sign-up CTA), `pricing` (public pricing page) |
| `owner` | HubSpot company owner: `not_ae` (no owner, an inactive owner, or an owner who is not an AE — the accounts open to prospect), `ae`, `none`, or a HubSpot owner id |
| `missing` | comma list of fields with no value (find gaps), e.g. `revenue_annual_usd` |
| `ids` | comma list of account IDs |
| `visited_within_days` | a session on our website in the last N days (website intent, optional Factors feed) |
| `app_within_days` | used our product in the last N days — product usage, not website intent |
| `viewed` | comma list of page types viewed in the visit window (`visited_within_days`, default 30): the page classes set in `clients/company.json` `site_paths` (e.g. `pricing`, `demo`, `compare`, `signup`, `compare_ad`), plus `home`, `app`, `other` |
| `trend` | comma list of `new` (first visit within 14 d), `surging` (2+ sessions in 7 d at 2× the prior rate), `steady`, `cooling` (active 8–30 d ago, not this week), `dark` (3+ sessions 30–90 d ago, none since) |
| `min_visitors` | at least N distinct visitors in 90 days |
| `not_contacted_days` | HubSpot last-contacted more than N days ago, or never |
| `crm_exclude` | HubSpot company lifecycle stages to **hide**. **Default (when absent): `customer,pipeline,prospect,churned,disqualified,competitor`**, so customers and open deals never reach a list or export by accident. Pass your own comma list to change it; `none` = hide nothing (e.g. `crm_exclude=none,customer` hides only customers) |
| `crm_stage` | **only** these lifecycle stages (overrides `crm_exclude`): `customer`, `prospect` (active open deal), `pipeline` (active open qualified deal), `lost`, `churned`, `disqualified`, `competitor`, `vendor`, `identified`, `unknown`, `other`, `not_in_hubspot` |
| `from_factors` | `true` = added to the TAM by the website-visit ICP gate |
| `status` | `active` (default — the TAM), `candidate` (discovery finds awaiting review), `rejected` |
| `sort` | `revenue_desc` (default), `revenue_asc`, `store_newest`, `name`, `updated`, `last_visit`, `intent` |

Example asks → filters:

- *Shopify brands $2M–$20M, under 5 years* → `segment=ecommerce&platform=Shopify&revenue_min=2000000&revenue_max=20000000&store_age_max_years=5`
- *Accounts on a competitor* → `competitor=<key>,<key>` (keys from `clients/company.json`)
- *Pet brands that visited our site in the last 12 months* → `subsegment=Pet&website_visit=reported` (a suggestion for routing, not an automatic action)
- *Warm accounts nobody is working* → `visited_within_days=30&not_contacted_days=30&sort=intent` (customers and open deals are already hidden by default)
- *Just our customers* → `crm_stage=customer` · *Open deals* → `crm_stage=prospect,pipeline` · *Closed-lost to re-engage* → `crm_stage=lost`
- *Looked at pricing, demo or a comparison in the last 2 weeks* → `visited_within_days=14&viewed=pricing,demo,compare,signup,compare_ad&sort=intent`

## HubSpot lifecycle (exclusions)

- **Source.** The HubSpot *company* lifecycle stage, owner and last-contacted date, read from the warehouse every morning (job `crm-daily`, free) and hourly in business hours (`crm-hourly`). Accounts match on HubSpot company ID and on the company's domain, website and additional domains. Subdomain aliases (`ca.brand.com`, `wholesale.brand.com`) inherit the brand's stage; hosted-store subdomains (`brand.myshopify.com`) don't.
- **Hidden by default everywhere**: the UI, `/api/v1/accounts`, saved segments and CSV exports all hide Customer, Prospect (active open deal), Pipeline (active open qualified deal), Churned, Disqualified and Competitor unless the filter says otherwise. Lost, Vendor, Identified, Unknown and accounts not in HubSpot stay visible.
- **Duplicates.** When several HubSpot companies share a domain, the most off-limits stage wins (Customer → Pipeline → Prospect → Churned → Disqualified → Competitor → Vendor → Lost → Identified → Unknown), so a stray duplicate record never un-hides a customer.
- **Owner and AEs.** Each account carries its HubSpot company owner. When several companies match, an active AE wins, then any active owner. **AE = an active owner on the HubSpot teams your admin configured** (`npm run crm -- --ae-teams …`, or `--ae-include/--ae-exclude <owner ids>`). `owner=not_ae` finds the accounts open to prospect. The owner dropdown shows how many TAM accounts each person owns.
- **Last contacted** is HubSpot's `notes_last_contacted`, newest across matched companies.
- **Exports** carry `hubspot_lifecycle`, `hubspot_owner`, `hubspot_owner_is_ae` and `hubspot_last_contacted` columns.

## Website activity (optional)

- **What it is.** Visitors' IP addresses resolved to companies (Factors). One "visitor" can be anyone at that company (or anyone on its network). It is evidence of interest, not of who is interested.
- **Website vs product are separate.** The product hosts and product-only paths in `clients/company.json` are product use (free users, customers). Everything else on our domains is website intent. Our own staging / admin / preview traffic never counts.
- **Ad landing pages are high intent**, comparison and pricing ads most of all.
- **Bots don't count.** Accounts whose traffic looks like a scraper (15+ sessions in 30 days, 70%+ under 3 seconds) are flagged and excluded from every activity filter.
- **Refreshed daily** from the previous day's data. A visit today shows up tomorrow.
- **New companies** found this way are added to the TAM automatically once they pass the ICP gate (real revenue, a real online store or software company, real visits, and not a customer, partner, vendor or competitor). They're marked with their source (filter `from_factors=true`). An admin can remove a miss on the *New accounts* page.

## How to read the data (ontology)

- **Stable IDs.** `account_id` never changes; one account per normalized domain (lowercase, no protocol/`www`/path). `shop.brand.com` and `brand.com` are different accounts; nothing is ever merged by company name.
- **Current value vs evidence.** Each field shows the best-supported value. All other values any source ever reported stay in the account's evidence list with their dates.
- **Precedence when sources disagree:** manual correction > curated TAM sheet > provider enrichment > raw bulk exports > AI suggestions. For *estimates* (revenue, platform, tech, site signals) the TAM sheet and providers tie and the **newest** wins. For *classifications* (segment, industry, sub-segment) the TAM sheet wins. AI-proposed categories are never shown as the category until accepted.
- **Estimates are estimates.** Revenue and store/brand age come from providers' models. Say "estimated".
- **Signals expire.** Sheet flags with no event date are "reported by the source as of <date>" and stop counting after their window (new leader 90 d, site visit 365 d). Never describe a reported flag as a dated event.
- **Unknown stays unknown.** A competitor not detected is `unknown`, not "doesn't use". A currency selector suggests international intent; it does not prove cross-border sales. A job posting is not a hire. Don't claim an account has a problem from a proxy.
- **Stale ≠ wrong.** Stale values are still shown with their date. Refreshing them is an admin decision because it costs money.

## Do / don't

- **Do** answer from the database, cite `source` and the as-of date, and list the gaps.
- **Do** file a refresh request (`POST /api/v1/refresh-requests`) when the answer needs data we don't have.
- **Don't** call Store Leads, Apollo, Clay, LeadMagic, Graphed Tools or web scrapers to fill gaps during a normal query.
- **Don't** pull contacts for whole segments. Contacts are found only for the final accounts chosen for outreach, after an admin approves the cost.
- **Don't** push accounts to HubSpot, email tools or ad platforms from this database automatically.
