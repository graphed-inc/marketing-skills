import { z } from "zod";
import { keyword, projectInput } from "./inputs.js";

export const localGridInput = projectInput.extend({
  business: z.string().trim().min(1).max(200),
  keyword,
  size: z.literal([3, 5, 7]).default(5),
  spacingKm: z.number().min(0.3).max(20).default(1.5),
});

export const place = z.object({
  title: z.string().min(1),
  address: z.string().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  rating: z.number().optional(),
  ratingCount: z.number().optional(),
  type: z.string().optional(),
  website: z.string().optional(),
  cid: z.string().optional(),
  placeId: z.string().optional(),
});

export function places(data: import("@graphed/cloud-sdk").WarehouseValue) {
  const parsed = z
    .object({ places: z.array(z.json()).default([]) })
    .parse(data);
  return parsed.places.flatMap((row) => {
    const parsed = place.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

type Place = z.output<typeof place>;
const normalized = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export const placeKey = (p: Place) => p.cid ?? p.placeId ?? normalized(p.title);
export const samePlace = (a: Place, b: Place) =>
  a.cid
    ? a.cid === b.cid
    : a.placeId
      ? a.placeId === b.placeId
      : normalized(a.title) === normalized(b.title);

export function gridPoints(
  latitude: number,
  longitude: number,
  size: number,
  spacingKm: number,
) {
  const half = (size - 1) / 2;
  const north = spacingKm / 110.574;
  const east =
    spacingKm / (111.32 * Math.max(0.01, Math.cos((latitude * Math.PI) / 180)));
  return Array.from({ length: size * size }, (_, index) => {
    const row = Math.floor(index / size);
    const col = index % size;
    return {
      row,
      col,
      lat: Math.max(-90, Math.min(90, latitude + (half - row) * north)),
      lng: ((longitude + (col - half) * east + 540) % 360) - 180,
    };
  });
}
