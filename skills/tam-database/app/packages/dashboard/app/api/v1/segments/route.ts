import { getTeamDb } from "@app/core";
import { listSegments } from "@app/core/tam/segments";
import { withReader } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = withReader(async () => Response.json({ segments: await listSegments(getTeamDb()) }));
