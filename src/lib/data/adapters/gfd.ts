// Global Flood Database (Tellman et al. 2021, Nature), 913 events 2000–2018
// mapped from MODIS. Lives on Google Earth Engine as GLOBAL_FLOOD_DB/MODIS_EVENTS/V1.
// `python scripts/export_gfd.py` (needs an Earth Engine-registered Cloud project)
// writes data/raw/gfd/gfd_footprints.geojson; `python scripts/build_derived.py`
// then writes data/derived/gfd_events.json (read by default) and gfd_extents.geojson.
// Every GFD flood carries its DFO register number, so it links to the DFO record.
// GFD_EVENTS_PATH still accepts an older event-table export (GeoJSON or CSV).
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

type Props = Record<string, string | number | null | undefined>;

const DERIVED = "data/derived/gfd_events.json";
const URL = "https://global-flood-database.cloudtostreet.ai";
interface DerivedGfd {
  id: string; start: string; end: string; countries?: string; iso?: string; cause?: string;
  deaths?: number; displaced?: number; severity?: number; floodedKm2?: number; lat: number; lon: number; footprint: boolean;
}

function loadDerived(path: string, yearMin: number, yearMax: number): FloodEvent[] {
  const out: FloodEvent[] = [];
  for (const r of JSON.parse(readText(path)) as DerivedGfd[]) {
    const year = +r.start.slice(0, 4);
    if (year < yearMin || year > yearMax) continue;
    out.push({
      id: `gfd-${r.id}`,
      name: `${r.cause || "Flood"}, ${(r.countries || "").split(",")[0] || "unknown"} (GFD)`,
      country: (r.countries || "").split(",")[0].trim(), iso3: r.iso, region: regionFor(r.lat, r.lon), lat: r.lat, lon: r.lon, geo: "extent",
      start: r.start, year, month: +r.start.slice(5, 7) - 1, durationDays: daysBetween(r.start, r.end),
      cause: mapCause(r.cause ?? ""),
      deaths: r.deaths ?? null, affected: r.displaced ?? null, damageUsdM: null, areaKm2: r.floodedKm2 ?? null,
      provenance: "observed",
      // the GFD id is the DFO register number: link so the two records merge
      sources: [{ source: "gfd", recordId: r.id, url: URL }, { source: "dfo", recordId: r.id }],
    });
  }
  return out;
}
const derivedPath = () => resolveDataPath(DERIVED);

function centroid(geom: { type: string; coordinates: unknown } | null): [number, number] | null {
  if (!geom) return null;
  const pts: number[][] = [];
  const walk = (c: unknown) => { if (Array.isArray(c) && typeof c[0] === "number") pts.push(c as number[]); else if (Array.isArray(c)) c.forEach(walk); };
  walk(geom.coordinates);
  if (!pts.length) return null;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

export const gfdAdapter: FloodSourceAdapter = {
  id: "gfd",
  name: "Global Flood Database (MODIS)",
  kind: "observed-extent",
  coverage: "913 large floods, 2000–2018, 250 m satellite-observed extents",
  licence: "CC BY-NC 4.0 (cite Tellman et al. 2021)",
  url: "https://developers.google.com/earth-engine/datasets/catalog/GLOBAL_FLOOD_DB_MODIS_EVENTS_V1",
  setupHint: "Run python scripts/export_gfd.py (Earth Engine) and then python scripts/build_derived.py.",
  isConfigured: () => !!(derivedPath() || resolveDataPath(process.env.GFD_EVENTS_PATH)),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const dp = derivedPath();
    if (dp) return loadDerived(dp, yearMin, yearMax);
    const p = resolveDataPath(process.env.GFD_EVENTS_PATH);
    if (!p) return [];
    const txt = readText(p);
    const rows: { props: Props; xy: [number, number] | null }[] = p.endsWith(".csv")
      ? parseCsv(txt).map((r) => ({ props: r, xy: null }))
      : (JSON.parse(txt).features as { properties: Props; geometry: { type: string; coordinates: unknown } | null }[]).map((f) => ({ props: f.properties, xy: centroid(f.geometry) }));
    const out: FloodEvent[] = [];
    for (const { props, xy } of rows) {
      const r = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v == null ? "" : String(v)]));
      const lon = num(pick(r, "dfo_centroid_x")) ?? xy?.[0] ?? null;
      const lat = num(pick(r, "dfo_centroid_y")) ?? xy?.[1] ?? null;
      const began = pick(r, "dfo_began", "began");
      const start = began ? new Date(isNaN(+began) ? began : +began).toISOString().slice(0, 10) : "";
      if (lat == null || lon == null || !start) continue;
      const year = +start.slice(0, 4);
      if (year < yearMin || year > yearMax) continue;
      const endRaw = pick(r, "dfo_ended", "ended");
      const end = endRaw ? new Date(isNaN(+endRaw) ? endRaw : +endRaw).toISOString().slice(0, 10) : start;
      const id = pick(r, "id", "system:index");
      out.push({
        id: `gfd-${id}`,
        name: `${pick(r, "dfo_main_cause") || "Flood"} (GFD ${id})`,
        country: pick(r, "gfd_country_name", "dfo_country", "cc"), region: regionFor(lat, lon), lat, lon,
        start, year, month: +start.slice(5, 7) - 1, durationDays: daysBetween(start, end),
        cause: mapCause(pick(r, "dfo_main_cause")),
        deaths: num(pick(r, "dfo_dead")), affected: num(pick(r, "dfo_displaced")),
        damageUsdM: null, areaKm2: num(pick(r, "area_km2", "flooded_area_km2")),
        provenance: "observed",
        sources: [{ source: "gfd", recordId: id, url: "https://global-flood-database.cloudtostreet.ai" }],
      });
    }
    return out;
  },
};
