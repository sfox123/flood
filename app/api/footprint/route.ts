import type { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureDerived } from "@/lib/data/remote";

export const runtime = "nodejs";

// Global Flood Database footprints (data/derived/gfd_footprints/<dfo_id>.json, built by
// scripts/build_derived.py from the Earth Engine export). One GeoJSON Feature per flood:
// 1 km cells at least 20% flooded, permanent water excluded, simplified.
// Licence CC BY-NC 4.0: cite Tellman et al. 2021, Nature 596, 80-86.

/** GET /api/footprint?id=<DFO number> : the observed footprint of one flood. */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")?.replace(/^(gfd|dfo)-/, "") ?? "";
  if (!/^\d{1,6}$/.test(id)) return Response.json({ error: "Give id, the flood's DFO number" }, { status: 400 });
  await ensureDerived(`gfd_footprints/${id}.json`);
  const p = resolveDataPath(`data/derived/gfd_footprints/${id}.json`);
  if (!p) return Response.json({ error: `No footprint for flood ${id}` }, { status: 404 });
  return new Response(readFileSync(p), {
    headers: {
      "content-type": "application/geo+json",
      "cache-control": "private, max-age=3600",
      "x-source": "Global Flood Database, Tellman et al. 2021 (CC BY-NC 4.0)",
    },
  });
}
