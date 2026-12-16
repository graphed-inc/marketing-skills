# UTM naming convention (Meta ad-set-level attribution)

How AI Ad Manager tags Meta ads, and why. Code: `utmTagsForAdSet()` in
`src/meta.js`. Registry: `clients/utm_registry.json`.

## The problem it solves

`utm_campaign` should carry the **ad set** (the thing that holds the audience).
Two common shortcuts break that:

1. **Falling back to the campaign name** stamps the campaign group
   (`cold-prospecting`, `retargeting`) on every ad set under it.
2. **Inheriting tags from sibling ads** copies the *source* ad set's slug into the
   destination when ads are cloned between ad sets.

Deriving the slug from the ad-set **name** at runtime fails too: two ad sets can
share a name, names change, and Meta's `{{adset.name}}` macro writes URL-encoded
punctuation into the CRM.

If your CRM stores `utm_campaign` in a fixed dropdown (HubSpot enumerations often
are), the value must already exist as an option, or it lands as junk. That also
argues for a small, stable, hand-picked slug set.

## The convention (Meta)

```
utm_source   = meta-ads          # constant
utm_medium   = paid-social       # constant
utm_campaign = <adset-slug>      # registry lookup, keyed on the AD SET ID
utm_content  = <ad-slug>         # the ad name, slugged
fbadset      = {{adset.id}}      # machine truth, filled in by Meta at click time
```

Tags go in the ad's `url_tags`, never appended to `link`.

**`utm_campaign` is a registry lookup keyed on the ad set id, never a string built
from a name.** Correctness comes from the id; readability comes from the
hand-picked slug.

`fbadset={{adset.id}}` is the audit key: one URL parameter, no CRM property needed,
and true ad-set attribution can be recovered from the raw URL even if a slug is
ever wrong. The campaign group is not in the URL; it is metadata on the registry
entry (`group`).

## Rules

1. **A slug is assigned once, per ad set id, in the registry.** Never derived from
   the ad-set name at runtime. Never inherited from sibling ads.
2. **Slugs survive duplication.** `#2`, `copy` never change the slug: a duplicated
   90-day retargeting ad set is still `retargeting-90`.
3. 2–3 tokens, kebab-case, ≤ 24 chars. No `$`, commas or size ranges.
4. Shape: `<segment>-<qualifier>` (`ecom-outdoor`, `saas-mid`) or
   `<intent>-<window>` (`retargeting-90`).
5. **Retire, never rename.** When an ad set stops, its slug is frozen so history
   stays valid (`"status": "retired"`).
6. A new slug needs its CRM dropdown option (on every property it feeds, contact
   and deal) **before** the ad goes live. Internal value = label, lowercase.
7. **Hard-fail on a renamed ad set**: if the live name no longer matches the
   registry's `name`, the push refuses until the entry is confirmed (a repurposed
   ad set would otherwise keep a stale slug). Fix a live ad with
   `POST /api/meta/ads/:adId/retag`.
8. **Hard-fail on an unregistered ad set id.** Never fall back to the campaign name.
   Refuse to launch and ask for a slug.
9. **A clone re-resolves** its tags for the destination ad set.

## Registry entry

`clients/utm_registry.json` → `adSets`, keyed by Meta ad set id:

```json
"120000000000000000": {
  "name": "Retargeting - Website - 90 days",
  "campaign": "Retargeting",
  "slug": "retargeting-90",
  "group": "retargeting",
  "status": "active"
}
```

## Retagging live ads: mostly don't

URL parameters can be edited on a live ad in place (same ad id, ad set and post),
but changing tracking parameters **re-creates the creative and resets the learning
phase**. Social proof survives only if the new creative reuses the post
(`object_story_id`).

- **Fix forward.** With the registry and the hard-fails, every new ad is right from
  creation; creative rotation brings the account to correct tagging in a few weeks
  with no learning resets.
- **Recover history on read.** `utm_content` (the ad slug) plus the warehouse's
  `ad → ad set → campaign` mapping recovers the real ad set for old clicks. Do the
  legacy → canonical mapping in reporting queries, not by rewriting records.
- **Retrofit only where learning is worthless**: paused ad sets, ads still in
  learning or with tiny spend, and ads tagged with a *retired* ad set's slug (the one
  error that cannot be untangled on read). Never your top performers.
- When a proven ad must be retagged, rebuild it reusing `object_story_id`
  (`rebuildCreativeSpec()` in `src/meta.js` carries `url_tags` through).

## CRM history: do not backfill

`utm_campaign` and lead-source fields are point-in-time first / last-touch facts;
overwriting them makes past reports irreproducible, and multi-value fields
(`Partner;retargeting-90`) are easy to corrupt. Normalize on read. Fix only clear
typos (merge the records, then delete the bad dropdown option so it cannot recur).

## Google Ads

`utm_campaign` keeps the true campaign name; Google's campaigns are granular and the
ad group is recoverable. Keep one delimiter in campaign names (e.g. ` | `), or the
CRM ends up with duplicate options for the same campaign.

Sources: [Meta — significant edits and the learning phase](https://www.facebook.com/business/help/316478108955072) ·
[Meta — dynamic URL parameters](https://www.facebook.com/business/help/2360940870872492)
