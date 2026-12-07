import { readFileSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureDerived } from "@/lib/data/remote";

export const runtime = "nodejs";

// River basins for the flat world map: HydroBASINS level 4 (WWF / HydroSHEDS, free with
// attribution), simplified to ~5 km by scripts/build_basins.py -> data/derived/basins.json.
let cache: string | null = null;

/** GET /api/basins : FeatureCollection of 1,341 basins {id, main, km2, countries}. */
export async function GET() {
  if (!cache) {
    await ensureDerived("basins.json").catch(() => false);
    const p = resolveDataPath("data/derived/basins.json");
    if (!p) return Response.json({ error: "No basins file. Run python scripts/build_basins.py." }, { status: 404 });
    cache = readFileSync(p, "utf8");
  }
  return new Response(cache, {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=86400", "x-credit": "HydroBASINS, WWF / HydroSHEDS" },
  });
}
