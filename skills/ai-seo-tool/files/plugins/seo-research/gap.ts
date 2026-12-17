import type { RankedKeyword } from "./keywords.js";
import { number, record, records, string } from "./tool-results.js";
import type { WarehouseRow } from "@graphed/cloud-sdk";

const intentWeights = new Map([
  ["commercial", 1],
  ["transactional", 1],
  ["navigational", 0.3],
]);

export function opportunityScore(
  volume: number,
  intent: string | null,
  aio: boolean,
  competitors: number,
  linkDifficulty: number,
) {
  return (
    (volume *
      (intentWeights.get(intent ?? "") ?? 0.6) *
      (aio ? 0.6 : 1) *
      (1 + 0.15 * (competitors - 1))) /
    (1 + linkDifficulty)
  );
}

function bestByKeyword(rows: RankedKeyword[]) {
  const best = new Map<string, RankedKeyword>();
  for (const row of rows) {
    if (row.position < (best.get(row.keyword)?.position ?? Infinity))
      best.set(row.keyword, row);
  }
  return best;
}

export function keywordGap(
  domain: string,
  own: RankedKeyword[],
  competitors: { domain: string; keywords: RankedKeyword[] }[],
  minVolume: number,
) {
  const yours = bestByKeyword(own);
  const brands = [domain, ...competitors.map((entry) => entry.domain)]
    .map(
      (host) =>
        host
          .replace(
            /\.(?:co\.uk|com\.au|co\.nz|co\.in|com\.br|com\.mx|[^.]+)$/,
            "",
          )
          .split(".")
          .at(-1) ?? "",
    )
    .filter((brand) => brand.length > 2);
  const candidates = new Map<
    string,
    {
      row: RankedKeyword;
      competitors: Record<string, { position: number; url: string | null }>;
    }
  >();
  for (const competitor of competitors) {
    for (const row of bestByKeyword(competitor.keywords).values()) {
      if (row.position > 20) continue;
      const candidate = candidates.get(row.keyword) ?? { row, competitors: {} };
      candidate.competitors[competitor.domain] = {
        position: row.position,
        url: row.url,
      };
      candidates.set(row.keyword, candidate);
    }
  }
  return [...candidates.values()]
    .flatMap(({ row, competitors }) => {
      const own = yours.get(row.keyword);
      if (
        (own && own.position <= 20) ||
        (row.volume ?? 0) < minVolume ||
        brands.some((brand) => row.keyword.includes(brand))
      )
        return [];
      return [
        {
          keyword: row.keyword,
          volume: row.volume,
          kd: row.kd,
          cpc: row.cpc,
          intent: row.intent,
          avgRd: row.avgRd,
          aio: row.aio,
          competitors,
          gap: own ? ("weak" as const) : ("missing" as const),
          yourPosition: own?.position ?? null,
          yourUrl: own?.url ?? null,
          score: opportunityScore(
            row.volume ?? 0,
            row.intent,
            row.aio,
            Object.keys(competitors).length,
            (row.avgRd ?? 0) / 20,
          ),
        },
      ];
    })
    .sort((a, b) => b.score - a.score || a.keyword.localeCompare(b.keyword));
}

export function intersectionReferrers(item: WarehouseRow) {
  return Object.values(record(item.domain_intersection)).map((value) =>
    string(record(value).target),
  );
}

export function linkGap(
  competitors: string[],
  singles: WarehouseRow[],
  intersection: WarehouseRow | null,
) {
  const sources = new Map<
    string,
    {
      domain: string;
      rank: number;
      links: Record<string, number>;
      dofollow: boolean;
    }
  >();
  function add(item: WarehouseRow, domains: string[]) {
    const matches = record(item.domain_intersection);
    domains.forEach((competitor, index) => {
      const link = record(matches[String(index + 1)]);
      const target = string(link.target);
      const backlinks = number(link.backlinks);
      if (!target || !backlinks) return;
      const source = sources.get(target) ?? {
        domain: target,
        rank: 0,
        links: {},
        dofollow: false,
      };
      source.links[competitor] = Math.max(
        source.links[competitor] ?? 0,
        backlinks,
      );
      source.rank = Math.max(source.rank, number(link.rank) ?? 0);
      source.dofollow ||=
        (number(link.referring_pages) ?? 0) >
        (number(link.referring_pages_nofollow) ?? 0);
      sources.set(target, source);
    });
  }
  singles.forEach((result, i) =>
    records(result.items).forEach((item) => add(item, [competitors[i]])),
  );
  records(intersection?.items).forEach((item) => add(item, competitors));
  return [...sources.values()]
    .map((item) => ({ ...item, count: Object.keys(item.links).length }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.rank - a.rank ||
        a.domain.localeCompare(b.domain),
    );
}
