import type { Market } from "./inputs.js";
import { hostname, labsMarket, matchesDomain, serperMarket } from "./market.js";
import { keywordMetrics } from "./keywords.js";
import {
  dataForSeo,
  number,
  record,
  records,
  string,
  type ResearchTools,
} from "./tool-results.js";

export async function searchPage(
  tools: ResearchTools,
  keyword: string,
  market: Market,
  page: number,
) {
  const result = record(
    await tools.lookup("serper:search", {
      q: keyword,
      ...serperMarket(market),
      page,
    }),
  );
  return records(result.organic)
    .flatMap((row) => {
      const url = string(row.link);
      const position = number(row.position);
      if (!url || position === null || position < 1) return [];
      return [
        {
          url,
          domain: hostname(url),
          position: (page - 1) * 10 + position,
          title: string(row.title),
          snippet: string(row.snippet),
        },
      ];
    })
    .sort((a, b) => a.position - b.position);
}

export async function checkSerp(
  tools: ResearchTools,
  input: Market & { keyword: string; domain?: string },
) {
  const { keyword, domain } = input;
  const market = labsMarket(input);
  const [overview, details, organic] = await Promise.all([
    tools.dfs("labs.keyword_overview", { keywords: [keyword], ...market }),
    tools
      .lookup("dataforseo:serp.google.organic.live.advanced", {
        query: keyword,
        ...market,
        depth: 10,
      })
      .then(dataForSeo),
    searchPage(tools, keyword, input, 1),
  ]);
  const targets = [
    ...new Set(
      organic
        .filter((result) => result.position <= 10)
        .map((result) => result.url),
    ),
  ];
  const links = targets.length
    ? await tools.dfs("backlinks.bulk_referring_domains", { targets })
    : {};
  const domainsByUrl = new Map(
    records(links.items).map((item) => [
      string(item.target),
      number(item.referring_domains),
    ]),
  );
  const results = organic.map((result) => ({
    ...result,
    referringDomains: domainsByUrl.get(result.url) ?? null,
  }));
  const referringDomains = results
    .flatMap(({ referringDomains }) =>
      referringDomains === null ? [] : [referringDomains],
    )
    .sort((a, b) => a - b);
  const middle = Math.floor(referringDomains.length / 2);
  const pages = records(details.items);
  return {
    keyword,
    metrics: keywordMetrics(records(overview.items)[0]),
    organic: results,
    features: [
      ...new Set(
        pages.flatMap((item) =>
          typeof item.type === "string" ? [item.type] : [],
        ),
      ),
    ],
    peopleAlsoAsk: pages
      .filter((item) => item.type === "people_also_ask")
      .flatMap((item) =>
        records(item.items).flatMap((question) =>
          typeof question.title === "string" ? [question.title] : [],
        ),
      ),
    yourPosition: domain
      ? (results.find((result) => matchesDomain(result.domain, domain))
          ?.position ?? null)
      : null,
    barrier: {
      minimum: referringDomains[0] ?? null,
      median: !referringDomains.length
        ? null
        : referringDomains.length % 2
          ? referringDomains[middle]
          : Math.round(
              (referringDomains[middle - 1] + referringDomains[middle]) / 2,
            ),
    },
  };
}
