// EM-DAT, the International Disaster Database (CRED / UCLouvain).
// https://public.emdat.be — free registration, non-commercial use only and no
// redistribution of the raw data, so the app reads YOUR local copy:
//
//   1. Put the xlsx export in data/raw/ and run `python scripts/build_derived.py`.
//      That writes data/derived/emdat_floods.json: every flood, with a map
//      position from its coordinates, admin units or country (read by default).
//   2. Or point EMDAT_CSV_PATH at a CSV of the export (only rows with
//      coordinates can be used that way).
//
// Never commit these files or put them in public/.
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent, GeoPrecision } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { isoDate, daysBetween, mapCause, readText, regionFor, resolveDataPath } from "./util";

const DERIVED = "data/derived/emdat_floods.json";

/** One record of data/derived/emdat_floods.json (see scripts/build_derived.py). */
interface DerivedFlood {
  id: string; year: number; month?: number; day?: number; endYear?: number; endMonth?: number; endDay?: number;
  subtype: string; iso: string; country: string; region: string; subregion: string;
  name?: string; location?: string; origin?: string; associated?: string; river?: string;
  lat: number; lon: number; geo: GeoPrecision; units?: number;
  deaths?: number; affected?: number; damageK?: number; damageAdjK?: number; areaKm2?: number;
  ext?: Record<string, string[]>;
}

const jsonPath = () => resolveDataPath(process.env.EMDAT_JSON_PATH || DERIVED);
const csvPath = () => resolveDataPath(process.env.EMDAT_CSV_PATH);

export const emdatAdapter: FloodSourceAdapter = {
  id: "emdat",
  name: "EM-DAT (CRED)",
  kind: "impact",
  coverage: "Global, 1900–present, events meeting EM-DAT entry criteria",
  licence: "Non-commercial, registration required, no raw redistribution",
  url: "https://public.emdat.be",
  setupHint: "Put the EM-DAT xlsx export in data/raw/ and run python scripts/build_derived.py.",
  isConfigured: () => !!(jsonPath() || csvPath()),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const jp = jsonPath();
    if (jp) return loadDerived(jp, yearMin, yearMax);
    const cp = csvPath();
    return cp ? loadCsv(cp, yearMin, yearMax) : [];
  },
};

function loadDerived(path: string, yearMin: number, yearMax: number): FloodEvent[] {
  const rows = JSON.parse(readText(path)) as DerivedFlood[];
  const out: FloodEvent[] = [];
  for (const r of rows) {
    if (r.year < yearMin || r.year > yearMax) continue;
    const start = isoDate(r.year, r.month, r.day);
    const end = isoDate(r.endYear ?? r.year, r.endMonth ?? r.month, r.endDay ?? r.day);
    const dmgK = r.damageAdjK ?? r.damageK;
    const place = r.location ? r.location.split(/[;(]/)[0].trim().slice(0, 60) : r.country;
    out.push({
      id: `emdat-${r.id}`,
      name: r.name || `${r.subtype}, ${place}`,
      country: r.country, iso3: r.iso,
      region: regionFor(r.lat, r.lon), lat: r.lat, lon: r.lon,
      start, year: r.year, month: (r.month ?? 1) - 1,
      durationDays: daysBetween(start, end),
      cause: mapCause(`${r.subtype} ${r.origin ?? ""} ${r.associated ?? ""}`),
      deaths: r.deaths ?? null, affected: r.affected ?? null,
      damageUsdM: dmgK == null ? null : dmgK / 1000, areaKm2: r.areaKm2 ?? null,
      geo: r.geo, location: r.location,
      provenance: "observed",
      sources: [
        { source: "emdat", recordId: r.id, url: "https://public.emdat.be" },
        // cross-references EM-DAT already knows about (e.g. DFO archive numbers)
        ...(r.ext?.DFO ?? []).map((id) => ({ source: "dfo" as const, recordId: id })),
      ],
    });
  }
  return out;
}

function loadCsv(path: string, yearMin: number, yearMax: number): FloodEvent[] {
  const out: FloodEvent[] = [];
  for (const r of parseCsv(readText(path))) {
    if (!/flood/i.test(pick(r, "Disaster Type", "Disaster Subgroup"))) continue;
    const year = num(pick(r, "Start Year", "Year"));
    const lat = num(pick(r, "Latitude")), lon = num(pick(r, "Longitude"));
    // rows without coordinates need the derived JSON (admin-unit geocoding)
    if (year == null || year < yearMin || year > yearMax || lat == null || lon == null) continue;
    const m = num(pick(r, "Start Month")), d = num(pick(r, "Start Day"));
    const start = isoDate(year, m, d);
    const ey = num(pick(r, "End Year")) ?? year;
    const end = isoDate(ey, num(pick(r, "End Month")) ?? m, num(pick(r, "End Day")) ?? d);
    const dmgK = num(pick(r, "Total Damage, Adjusted ('000 US$)", "Total Damage ('000 US$)", "Total Damages ('000 US$)"));
    const id = pick(r, "DisNo.", "Dis No");
    out.push({
      id: `emdat-${id}`,
      name: pick(r, "Event Name") || `${pick(r, "Disaster Subtype") || "Flood"}, ${pick(r, "Location").slice(0, 60)}`,
      country: pick(r, "Country"), iso3: pick(r, "ISO"),
      region: regionFor(lat, lon), lat, lon, start, year, month: (m ?? 1) - 1,
      durationDays: daysBetween(start, end),
      cause: mapCause(`${pick(r, "Disaster Subtype")} ${pick(r, "Origin", "Associated Types", "Associated Dis")}`),
      deaths: num(pick(r, "Total Deaths")), affected: num(pick(r, "Total Affected")),
      damageUsdM: dmgK == null ? null : dmgK / 1000, areaKm2: null,
      geo: "point",
      provenance: "observed",
      sources: [{ source: "emdat", recordId: id, url: "https://public.emdat.be" }],
    });
  }
  return out;
}
