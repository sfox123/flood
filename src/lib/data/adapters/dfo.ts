// Dartmouth Flood Observatory, Global Active Archive of Large Flood Events.
// "Global Flood Records" v0.9.0 (1985–2023), Zenodo DOI 10.5281/zenodo.19288171, CC0 / CC BY 4.0.
// Put Global_Flood_Records.gpkg in data/raw/dfo/ and run `python scripts/build_derived.py`:
// that writes data/derived/dfo_floods.json (read by default) with a position (centre of
// the mapped flood area), the country found by point-in-polygon, and the EM-DAT records
// that cite each flood. DFO_CSV_PATH still accepts a CSV with lat/long columns.
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

const DERIVED = "data/derived/dfo_floods.json";
const URL = "https://doi.org/10.5281/zenodo.19288171";

interface DerivedDfo {
  id: string; glide?: string; start: string; end: string; country: string; iso?: string; subdivision?: string;
  lat: number; lon: number; areaKm2?: number; deaths?: number; displaced?: number; cause?: string;
  severity?: number; impactIndex?: number; emdat?: string[];
}

const toIso = (s: string) => {
  if (!s) return "";
  const t = Date.parse(s);
  return isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
};
const jsonPath = () => resolveDataPath(process.env.DFO_JSON_PATH || DERIVED);
const csvPath = () => resolveDataPath(process.env.DFO_CSV_PATH);

export const dfoAdapter: FloodSourceAdapter = {
  id: "dfo",
  name: "Dartmouth Flood Observatory",
  kind: "observed-extent",
  coverage: "Global large floods, 1985–2023 (Global Flood Records v0.9.0), from news, government and satellite sources",
  licence: "CC0 1.0 (file) / CC BY 4.0 (Zenodo record); cite DFO",
  url: URL,
  setupHint: "Put Global_Flood_Records.gpkg (Zenodo) in data/raw/dfo/ and run python scripts/build_derived.py.",
  isConfigured: () => !!(jsonPath() || csvPath()),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const jp = jsonPath();
    if (jp) return loadDerived(jp, yearMin, yearMax);
    const p = csvPath();
    if (!p) return [];
    const out: FloodEvent[] = [];
    for (const r of parseCsv(readText(p))) {
      const start = toIso(pick(r, "Began", "began", "start_date", "Start"));
      const lat = num(pick(r, "lat", "Lat", "centroid_y", "dfo_centroid_y"));
      const lon = num(pick(r, "long", "lon", "Long", "centroid_x", "dfo_centroid_x"));
      if (!start || lat == null || lon == null) continue;
      const year = +start.slice(0, 4);
      if (year < yearMin || year > yearMax) continue;
      const end = toIso(pick(r, "Ended", "ended", "end_date")) || start;
      const id = pick(r, "ID", "id", "dfo_id", "Register #");
      const dead = num(pick(r, "Dead", "dead", "deaths"));
      const displaced = num(pick(r, "Displaced", "displaced"));
      const severity = num(pick(r, "Severity", "severity"));
      const area = num(pick(r, "Area", "area", "area_km2"));
      const dur = daysBetween(start, end);
      out.push({
        id: `dfo-${id}`,
        name: `${pick(r, "MainCause", "main_cause") || "Flood"} (DFO ${id})`,
        country: pick(r, "Country", "country"), region: regionFor(lat, lon), lat, lon,
        start, year, month: +start.slice(5, 7) - 1, durationDays: dur,
        cause: mapCause(pick(r, "MainCause", "main_cause")),
        deaths: dead, affected: displaced, damageUsdM: null, areaKm2: area,
        magnitude: area && severity ? Math.round(Math.log10(dur * severity * area) * 10) / 10 : null,
        provenance: "observed",
        sources: [{ source: "dfo", recordId: id, url: "https://floodobservatory.colorado.edu" }],
      });
    }
    return out;
  },
};

function loadDerived(path: string, yearMin: number, yearMax: number): FloodEvent[] {
  const out: FloodEvent[] = [];
  for (const r of JSON.parse(readText(path)) as DerivedDfo[]) {
    const year = +r.start.slice(0, 4);
    if (year < yearMin || year > yearMax) continue;
    const dur = daysBetween(r.start, r.end);
    out.push({
      id: `dfo-${r.id}`,
      name: `${r.cause || "Flood"}, ${r.subdivision ? r.subdivision.split(",")[0].trim() : r.country}`.slice(0, 80),
      country: r.country, iso3: r.iso, region: regionFor(r.lat, r.lon), lat: r.lat, lon: r.lon, geo: "extent",
      start: r.start, year, month: +r.start.slice(5, 7) - 1, durationDays: dur,
      cause: mapCause(r.cause ?? ""),
      deaths: r.deaths ?? null, affected: r.displaced ?? null, damageUsdM: null, areaKm2: r.areaKm2 ?? null,
      magnitude: r.areaKm2 && r.severity ? Math.round(Math.log10(dur * r.severity * r.areaKm2) * 10) / 10 : null,
      provenance: "observed",
      sources: [
        { source: "dfo", recordId: r.id, url: URL },
        ...(r.emdat ?? []).map((id) => ({ source: "emdat" as const, recordId: id, url: "https://public.emdat.be" })),
      ],
    });
  }
  return out;
}
