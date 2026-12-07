import { readFileSync, statSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureDerived } from "@/lib/data/remote";

export const runtime = "nodejs";

// River basins for the flat world map: HydroBASINS level 4 (WWF / HydroSHEDS, free with
// attribution), simplified together (~6 km) with coast, basin edges and rivers by scripts/build_basins.py -> data/derived/basins.json.
let cache: { body: string; mtime: number } | null = null;

/** GET /api/basins : FeatureCollection of 1,341 basins {id, main, km2, countries}. */
export async function GET() {
  if (!cache) await ensureDerived("basins.json").catch(() => false);
  const p = resolveDataPath("data/derived/basins.json");
  if (!p) return Response.json({ error: "No basins file. Run python scripts/build_basins.py." }, { status: 404 });
  const mtime = statSync(p).mtimeMs; // re-read after a rebuild
  if (!cache || cache.mtime !== mtime) cache = { body: readFileSync(p, "utf8"), mtime };
  return new Response(cache.body, {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", "x-credit": "HydroBASINS, WWF / HydroSHEDS" },
  });
}
