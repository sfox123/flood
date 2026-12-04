import type { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureDerived } from "@/lib/data/remote";

export const runtime = "nodejs";

// Observed flood footprints, one GeoJSON Feature per flood, keyed by its DFO number.
//  - gfd: Global Flood Database (MODIS, 2000-2018), data/derived/gfd_footprints/<id>.json:
//         1 km cells at least 20% flooded, permanent water excluded, simplified.
//         Licence CC BY-NC 4.0: cite Tellman et al. 2021, Nature 596, 80-86.
//  - gfm: Copernicus GFM (Sentinel-1, 2015-), data/derived/gfm_footprints/<id>.json:
//         maximum extent over the flood's dates, ~100 m cells at least 20% flooded,
//         permanent and seasonal water excluded. Credit Copernicus EMS (free and open).
// Both built by scripts/build_derived.py (from export_gfd.py / fetch_gfm.py output).
const SOURCES = {
  gfd: { dir: "gfd_footprints", credit: "Global Flood Database, Tellman et al. 2021 (CC BY-NC 4.0)" },
  gfm: { dir: "gfm_footprints", credit: "Copernicus Emergency Management Service, Global Flood Monitoring (GFM)" },
} as const;
type Source = keyof typeof SOURCES;

/** GET /api/footprint?id=<DFO number>[&source=gfd|gfm] : the observed footprint of one flood.
 *  Without source, the GFD footprint when there is one, else the GFM one. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = q.get("id")?.replace(/^(gfd|gfm|dfo)-/, "") ?? "";
  if (!/^\d{1,6}$/.test(id)) return Response.json({ error: "Give id, the flood's DFO number" }, { status: 400 });
  const want = q.get("source");
  if (want && !(want in SOURCES)) return Response.json({ error: "source is gfd or gfm" }, { status: 400 });
  for (const source of (want ? [want] : ["gfd", "gfm"]) as Source[]) {
    const { dir, credit } = SOURCES[source];
    await ensureDerived(`${dir}/${id}.json`);
    const p = resolveDataPath(`data/derived/${dir}/${id}.json`);
    if (!p) continue;
    return new Response(readFileSync(p), {
      headers: {
        "content-type": "application/geo+json",
        "cache-control": "private, max-age=3600",
        "x-source": source,
        "x-credit": credit,
      },
    });
  }
  return Response.json({ error: `No footprint for flood ${id}` }, { status: 404 });
}
