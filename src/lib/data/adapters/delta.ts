// DesInventar (UNDRR) and its successor, DELTA Resilience.
//
// DesInventar: national disaster loss databases at admin-unit level. Download
// https://www.desinventar.net/DesInventar/download/DI_export_<iso>.zip into
// data/raw/desinventar/ and run `python scripts/build_derived.py`. That keeps the
// flood records, places each at its admin unit's centre, and groups them into
// events (data/derived/desinventar_floods.json, read by default). Per-country CSVs
// with lat/lon in data/desinventar/ still work.
//
// DELTA Resilience: UNDRR's new loss and damage tracking system. Its API is
// still being rolled out per country, so the endpoint is configurable. Set
// DELTA_API_BASE (+ DELTA_API_TOKEN) to an endpoint returning JSON records.
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import type { GeoPrecision } from "../../types";
import { daysBetween, isoDate, mapCause, readText, regionFor, resolveDataPath } from "./util";

const dir = () => join(process.cwd(), "data", "desinventar");
const DERIVED = "data/derived/desinventar_floods.json";
const derivedPath = () => resolveDataPath(DERIVED);
/** Death tolls this high in a national loss database have so far always been entry errors. */
const DEATHS_REVIEW = 3000;

/** One event of data/derived/desinventar_floods.json (see scripts/build_derived.py). */
interface DerivedDI {
  id: string; iso: string; country: string; year: number; month?: number; day?: number; end?: string;
  types: string[]; districts?: string[]; records: number; units: number; lat: number; lon: number; geo: GeoPrecision;
  deaths: number; missing?: number; injured?: number; affected?: number; housesDestroyed?: number; lossUsd?: number; glide?: string;
}

function loadDerived(path: string, yearMin: number, yearMax: number): FloodEvent[] {
  const out: FloodEvent[] = [];
  for (const r of JSON.parse(readText(path)) as DerivedDI[]) {
    if (r.year < yearMin || r.year > yearMax) continue;
    const start = isoDate(r.year, r.month, r.day);
    const where = r.districts?.length ? r.districts.slice(0, 2).join(", ") + (r.units > 2 ? ` +${r.units - 2} areas` : "") : r.country;
    out.push({
      id: `desinventar-${r.id}`,
      name: `Flood, ${where}`,
      country: r.country, iso3: r.iso, region: regionFor(r.lat, r.lon), lat: r.lat, lon: r.lon, geo: r.geo,
      start, year: r.year, month: (r.month ?? 1) - 1, durationDays: r.end ? daysBetween(start, r.end) : 1,
      cause: mapCause(r.types.join(" ")),
      deaths: r.deaths >= DEATHS_REVIEW ? null : r.deaths, affected: r.affected ?? null,
      note: r.deaths >= DEATHS_REVIEW ? `DesInventar reports ${r.deaths.toLocaleString("en")} deaths for this event. That is held back as a likely entry error until reviewed.` : undefined, damageUsdM: r.lossUsd ? r.lossUsd / 1e6 : null, areaKm2: null,
      location: r.districts?.join(", "),
      provenance: "observed",
      sources: [{ source: "desinventar", recordId: r.id, url: "https://www.desinventar.net" }],
    });
  }
  return out;
}

function rowToEvent(r: Record<string, string>, source: "desinventar" | "delta", i: number): FloodEvent | null {
  if (!/flood|inund|avenida|aluvi|flash/i.test(pick(r, "event", "hazard", "Event", "hazard_type"))) return null;
  const year = num(pick(r, "year", "Year"));
  const lat = num(pick(r, "lat", "latitude")), lon = num(pick(r, "lon", "lng", "longitude"));
  if (year == null || lat == null || lon == null) return null;
  const m = num(pick(r, "month", "Month")), d = num(pick(r, "day", "Day"));
  const id = pick(r, "serial", "id", "record_id") || String(i);
  return {
    id: `${source}-${pick(r, "level0", "country_iso3", "country")}-${id}`,
    name: `${pick(r, "event", "hazard") || "Flood"}, ${pick(r, "level1", "admin1", "location")}`,
    country: pick(r, "country", "level0"), iso3: pick(r, "country_iso3"),
    region: regionFor(lat, lon), lat, lon,
    start: isoDate(year, m, d), year, month: (m ?? 1) - 1, durationDays: num(pick(r, "duration", "duration_days")) ?? 1,
    cause: mapCause(`${pick(r, "event", "hazard")} ${pick(r, "cause")}`),
    deaths: num(pick(r, "deaths", "dead")), affected: num(pick(r, "affected", "directly_affected")),
    damageUsdM: (() => { const v = num(pick(r, "losses_usd", "economic_loss_usd")); return v == null ? null : v / 1e6; })(),
    areaKm2: null, provenance: "observed", sources: [{ source, recordId: id }],
  };
}

export const desinventarAdapter: FloodSourceAdapter = {
  id: "desinventar",
  name: "DesInventar (UNDRR)",
  kind: "impact",
  coverage: "24 national databases (South & Southeast Asia, Africa), local-level losses incl. small floods, 1970s–2026",
  licence: "Open (per national database terms)",
  url: "https://www.desinventar.net",
  setupHint: "Download DI_export_<iso>.zip files into data/raw/desinventar/ and run python scripts/build_derived.py.",
  isConfigured: () => !!derivedPath() || (existsSync(dir()) && readdirSync(dir()).some((f) => f.endsWith(".csv"))),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const dp = derivedPath();
    if (dp) return loadDerived(dp, yearMin, yearMax);
    if (!this.isConfigured()) return [];
    const out: FloodEvent[] = [];
    for (const f of readdirSync(dir()).filter((x) => x.endsWith(".csv"))) {
      parseCsv(readText(join(dir(), f))).forEach((r, i) => {
        const e = rowToEvent(r, "desinventar", i);
        if (e && e.year >= yearMin && e.year <= yearMax) out.push(e);
      });
    }
    return out;
  },
};

export const deltaAdapter: FloodSourceAdapter = {
  id: "delta",
  name: "UNDRR DELTA Resilience",
  kind: "impact",
  coverage: "Successor to DesInventar; national loss & damage records (rolling out)",
  licence: "Per national agreement",
  url: "https://www.undrr.org/building-risk-knowledge/disaster-losses-and-damages-tracking-system-delta-resilience",
  setupHint: "Set DELTA_API_BASE (and DELTA_API_TOKEN) once your country instance exposes an API.",
  isConfigured: () => !!process.env.DELTA_API_BASE,
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
    const base = process.env.DELTA_API_BASE;
    if (!base) return [];
    const res = await fetch(`${base.replace(/\/$/, "")}/records?hazard=flood`, {
      headers: process.env.DELTA_API_TOKEN ? { Authorization: `Bearer ${process.env.DELTA_API_TOKEN}` } : {},
      next: { revalidate: 86400 },
    });
    if (!res.ok) throw new Error(`DELTA API ${res.status}`);
    const json = (await res.json()) as Record<string, unknown>[] | { records: Record<string, unknown>[] };
    const rows = Array.isArray(json) ? json : json.records;
    return rows
      .map((o, i) => rowToEvent(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v == null ? "" : String(v)])), "delta", i))
      .filter((e): e is FloodEvent => !!e && e.year >= yearMin && e.year <= yearMax);
  },
};
