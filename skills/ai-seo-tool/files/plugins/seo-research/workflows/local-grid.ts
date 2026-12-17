import { progress } from "@graphed/cloud-sdk";
import { FatalError } from "workflow";
import type { z } from "zod";
import {
  gridPoints,
  placeKey,
  places,
  samePlace,
  type localGridInput,
} from "../local-grid.js";
import { serperMarket } from "../market.js";
import { researchTools } from "../tool-results.js";
import { cachedToolCall } from "./paid-tools.js";
import { readProject } from "./settings.js";
import { saveReport } from "./storage.js";
import { reconcileBilling } from "./reconcile-billing.js";

export async function localGrid(input: z.output<typeof localGridInput>) {
  "use workflow";
  try {
    return await collectLocalGrid(input);
  } finally {
    await reconcileBilling();
  }
}

async function collectLocalGrid(input: z.output<typeof localGridInput>) {
  const project = await readProject(input.projectId);
  const market = serperMarket(project);
  const research = researchTools((tool, params) =>
    cachedToolCall(input.projectId, tool, params),
  );
  await progress({ message: "Finding the business in Google Maps" });
  const [business] = places(
    await research.lookup("serper:maps", { q: input.business, ...market }),
  );
  if (business?.latitude === undefined || business.longitude === undefined) {
    throw new FatalError(
      "Google Maps has no matching place with coordinates. Include the city in the business name.",
    );
  }

  const points = gridPoints(
    business.latitude,
    business.longitude,
    input.size,
    input.spacingKm,
  );
  const grid = [];
  const rivals = new Map<
    string,
    {
      title: string;
      rating: number | null;
      reviews: number | null;
      website: string | null;
      points: number;
      top3: number;
      sum: number;
    }
  >();
  // Complete each tool hook before opening the next one. Each point is
  // still a durable, cached tool call and the Run can be cancelled between points.
  for (const [index, point] of points.entries()) {
    const ll = `@${point.lat.toFixed(6)},${point.lng.toFixed(6)},14z`;
    const params = { q: input.keyword, ll, ...market };
    const results = await research.attempt("serper:maps", params, async () =>
      places(await research.lookup("serper:maps", params)),
    );
    await progress({
      message: "Checking map rankings",
      checked: index + 1,
      total: points.length,
    });
    if (!results) continue;
    const position = results.findIndex((place) => samePlace(business, place));
    grid.push({
      ...point,
      rank: position < 0 ? null : position + 1,
      top: results.slice(0, 3).map(({ title }) => title),
    });
    const seen = new Set<string>();
    results.slice(0, 10).forEach((place, index) => {
      const key = placeKey(place);
      if (samePlace(business, place) || seen.has(key)) return;
      seen.add(key);
      const rival = rivals.get(key) ?? {
        title: place.title,
        rating: place.rating ?? null,
        reviews: place.ratingCount ?? null,
        website: place.website ?? null,
        points: 0,
        top3: 0,
        sum: 0,
      };
      rival.points++;
      rival.sum += index + 1;
      if (index < 3) rival.top3++;
      rivals.set(key, rival);
    });
  }
  if (!grid.length)
    throw new FatalError(
      research.warnings[0]?.message ?? "No grid points could be checked.",
    );
  const ranked = grid.flatMap(({ rank }) => rank ?? []);
  return saveReport(
    "local-grid",
    { ...input, domain: project.domain },
    {
      keyword: input.keyword,
      size: input.size,
      spacingKm: input.spacingKm,
      business: {
        title: business.title,
        address: business.address ?? "",
        lat: business.latitude,
        lng: business.longitude,
        rating: business.rating ?? null,
        reviews: business.ratingCount ?? null,
        website: business.website ?? null,
        type: business.type ?? null,
      },
      found: ranked.length,
      total: points.length,
      top3: ranked.filter((rank) => rank <= 3).length,
      avgRank: ranked.length
        ? Math.round(
            (ranked.reduce((sum, rank) => sum + rank, 0) / ranked.length) * 10,
          ) / 10
        : null,
      grid,
      competitors: [...rivals.values()]
        .sort((a, b) => b.top3 - a.top3 || b.points - a.points)
        .slice(0, 20)
        .map(({ sum, ...rival }) => ({
          ...rival,
          avgRank: Math.round((sum / rival.points) * 10) / 10,
        })),
      ...(research.warnings.length ? { warnings: research.warnings } : {}),
      usage: research.usage,
    },
  );
}
