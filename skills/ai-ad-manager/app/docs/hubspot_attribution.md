# HubSpot pipeline and revenue attribution

How the dashboard's ROI tiles and deals table join ad channels to HubSpot deals.
Code: `src/hubspot.js`. Config: `hubspot` in `clients/sources.json`. The HubSpot
warehouse schema is `warehouse.hubspot` in the same file.

## Channel attribution

A deal belongs to a channel when a source field on the deal equals the channel's
value (`hubspot.channel_values`, one per dashboard channel: `meta`, `google`).

| `hubspot.mode` | A deal counts for a channel when | Use it for |
|---|---|---|
| `first` (default) | `first_source_field` = the channel value | Clean, non-overlapping attribution. One channel per deal, so per-channel sums add up. |
| `any` | also when `source_field` (a `;`-joined multi-touch list, e.g. `Google Ads;Meta Ads`) holds the value as an exact token | "Pipeline influenced". A deal can count on several channels, so totals overlap and ROAS reads high. |

Pick fields that exist in your portal. Two common setups:

- **HubSpot's built-in original source**: `first_source_field` = `property_hs_analytics_source`,
  channel values `PAID_SOCIAL` / `PAID_SEARCH`. Works on any portal; cannot split
  Meta from LinkedIn (both are `PAID_SOCIAL`).
- **A custom lead-source property** (a dropdown such as `Meta Ads`, `Google Ads`):
  more precise. Use the paid value (`Meta Ads`, not `Meta - Organic`). If the
  property accumulates every touch as a `;` list, match it with mode `any` only;
  exact-matching a multi-value field undercounts.

`display` names extra fields shown in the deals table (null = hidden).

## The three headline metrics

Each metric uses its own date column:

| Metric | Sum / count | Date filter |
|---|---|---|
| Pipeline | `SUM(property_amount)` of the channel's deals | `property_createdate` in range |
| Qualified pipeline | `SUM(property_amount)` where the qualified date is set | `hubspot.qualified_date_field` in range |
| Revenue, win rate | won deals (`property_hs_is_closed_won`); win rate = won / (won + lost) | `property_closedate` in range |

Deleted deals (`is_deleted`) are left out. None of the three needs a stage join:
qualified is "the qualified-date field is set". Pick that field per portal, e.g. a
custom `qualified_pipeline_date` or HubSpot's
`property_hs_v_2_date_entered_<stage id>` for the stage that means qualified.

## Useful tables (HubSpot connector)

- `deal`: amount, create / close dates, won / lost flags, source and UTM fields
  (`property_utm_source|medium|campaign|term|content`). No stage column.
- `deal_stage` (`deal_id`, `value` = stage id, `date_entered`) →
  `deal_pipeline_stage` (`stage_id`, `label`, `is_closed`, `probability`) →
  `deal_pipeline`: only for stage-level breakdowns.
- `contact`: click ids (`property_gclid`, …) and UTMs for click-level work.
- Joins: `deal_contact`, `deal_company`, `contact_company`.
- Dropdown labels: `property_option` (`WHERE hubspot_object = 'deal' AND name = '<property>'`).

Check a schema with `graphed warehouse schema <hubspot schema>`.
