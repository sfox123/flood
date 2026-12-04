// Copernicus Emergency Management Service: GFM and GloFAS.
//
// These are not event catalogues, so they add no rows to the archive. They feed
// the 3D replay instead:
//  - GFM (Global Flood Monitoring): Sentinel-1 flood extent, every pass, global,
//    2015–present. `python scripts/fetch_gfm.py` fetches the maximum extent of each
//    DFO flood since 2015 (API https://api.gfm.eodc.eu/v2/, free account) and
//    scripts/build_derived.py writes data/derived/gfm_events.json plus one footprint
//    per flood in gfm_footprints/<dfo_id>.json (served by /api/footprint?source=gfm).
//    Each row carries the DFO number, so it merges with the DFO record.
//  - GloFAS: modelled river discharge, 1979–present reanalysis + forecasts.
//    Used as the hydrograph that drives the water level over time.
//    Data via the EWDS / CDS API (Python cdsapi). scripts/fetch_glofas.py turns
//    a point time-series into data/hydrographs/<eventId>.json, which
//    /api/hydrograph/[id] serves to the replay.
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

const GFM_DERIVED = "data/derived/gfm_events.json";
const GFM_URL = "https://global-flood.emergency.copernicus.eu/technical-information/glofas-gfm/";
interface DerivedGfm {
  id: string; start: string; end: string; country?: string; iso?: string; cause?: string; deaths?: number; displaced?: number;
  floodedKm2: number; scenes: number; lat: number; lon: number;
}

export const gfmAdapter: FloodSourceAdapter = {
  id: "gfm",
  name: "Copernicus GFM (Sentinel-1)",
  kind: "observed-extent",
  coverage: "Global, every Sentinel-1 pass, 2015–present, 20 m",
  licence: "Copernicus free & open",
  url: "https://global-flood.emergency.copernicus.eu/technical-information/glofas-gfm/",
  setupHint: "Set GFM_API_USER / GFM_API_PASSWORD, run python scripts/fetch_gfm.py and then python scripts/build_derived.py.",
  isConfigured: () => !!resolveDataPath(GFM_DERIVED),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const p = resolveDataPath(GFM_DERIVED);
    if (!p) return [];
    const out: FloodEvent[] = [];
    for (const r of JSON.parse(readText(p)) as DerivedGfm[]) {
      const year = +r.start.slice(0, 4);
      if (year < yearMin || year > yearMax) continue;
      const country = (r.country || "").split(",")[0].trim();
      out.push({
        id: `gfm-${r.id}`,
        name: `${r.cause || "Flood"}, ${country || "unknown"} (GFM)`,
        country, iso3: r.iso, region: regionFor(r.lat, r.lon), lat: r.lat, lon: r.lon, geo: "extent",
        start: r.start, year, month: +r.start.slice(5, 7) - 1, durationDays: daysBetween(r.start, r.end),
        cause: mapCause(r.cause ?? ""),
        deaths: r.deaths ?? null, affected: r.displaced ?? null, damageUsdM: null, areaKm2: r.floodedKm2,
        provenance: "observed",
        // fetched for a DFO flood: link so the two records merge
        sources: [{ source: "gfm", recordId: r.id, url: GFM_URL }, { source: "dfo", recordId: r.id }],
      });
    }
    return out;
  },
};

export const glofasAdapter: FloodSourceAdapter = {
  id: "glofas",
  name: "Copernicus GloFAS v4",
  kind: "model",
  coverage: "Global river discharge, 1979–present reanalysis, ~5 km",
  licence: "Copernicus free & open",
  url: "https://ewds.climate.copernicus.eu",
  setupHint: "Run scripts/fetch_glofas.py (needs an EWDS key) to write hydrographs to data/hydrographs/.",
  isConfigured: () => !!process.env.GLOFAS_EWDS_KEY,
  async load() {
    return [];
  },
};
