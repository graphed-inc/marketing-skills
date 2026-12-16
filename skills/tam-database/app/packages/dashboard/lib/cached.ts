import { unstable_cache } from "next/cache";
import { getTeamDb } from "@app/core";
import { ALL_PLAYS } from "@app/core/tam/plays";
import { fitSubsegments, missingSummary, ownerOptions, platformOptions, searchAccounts, subsegmentOptions, type Filters } from "@app/core/tam/query";

// Cached reads for the slow, slow-moving parts of the dashboard. The data behind them changes once a
// day, when the morning jobs run, but the Plays page took ~11 s of queries per load and the Accounts page's
// "missing values" summary ~2 s. Next's data cache serves the stored copy and refreshes it in the background once it's
// older than `revalidate`, so only the first load after a deploy waits. Values go through JSON: dates come back as
// strings, which whyNow() and the formatters accept.

/** Every play's count and top 3 accounts, plus today's best-fit sub-segments. Up to 15 minutes old. */
export const playResults = unstable_cache(
  async () => {
    const db = getTeamDb();
    const [results, fit] = await Promise.all([
      Promise.all(ALL_PLAYS.map(async (p) => {
        const top = await searchAccounts(db, p.filters, 1, 3); // its total is the play's count
        return { slug: p.slug, count: top.total, top: top.rows };
      })),
      fitSubsegments(db),
    ]);
    return { results, fit, at: new Date().toISOString() };
  },
  ["plays-v1"],
  { revalidate: 900, tags: ["plays"] },
);

/** Accounts page: how many matches lack each key value, per filter set. Up to 10 minutes old. */
export const cachedMissingSummary = unstable_cache(
  async (filtersJson: string) => missingSummary(getTeamDb(), JSON.parse(filtersJson) as Filters),
  ["missing-summary-v1"],
  { revalidate: 600 },
);

/** Accounts page dropdown options. Up to an hour old. */
export const cachedFilterOptions = unstable_cache(
  async () => {
    const db = getTeamDb();
    const [subsegments, platforms, owners] = await Promise.all([subsegmentOptions(db), platformOptions(db), ownerOptions(db)]);
    return { subsegments, platforms, owners };
  },
  ["filter-options-v1"],
  { revalidate: 3600 },
);
