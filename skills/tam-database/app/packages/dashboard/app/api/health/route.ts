import { playResults } from "@/lib/cached";

export const dynamic = "force-dynamic";

// Health stays instant. It also nudges the Plays cache (lib/cached.ts) so the first person to open Plays after a deploy
// doesn't wait for ~25 play counts: the first probe starts the computation in the background, later probes hit the cache.
let warmed = false;

export function GET(): Response {
  if (!warmed) {
    warmed = true;
    void playResults().catch(() => { warmed = false; });
  }
  return Response.json({ ok: true });
}
