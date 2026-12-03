// DesInventar (UNDRR) and its successor, DELTA Resilience.
//
// DesInventar: national disaster loss databases at admin-unit level. Export
// per-country CSVs (desinventar.net, "Download" or the Sendai DesInventar
// site) into ./data/desinventar/<iso>.csv. Records are tied to admin units,
// not points, so the CSV needs lat/lon columns joined from an admin-unit
// centroid table (see README, "Geocoding"). Rows without coordinates are skipped.
//
// DELTA Resilience: UNDRR's new loss and damage tracking system. Its API is
// still being rolled out per country, so the endpoint is configurable. Set
// DELTA_API_BASE (+ DELTA_API_TOKEN) to an endpoint returning JSON records.
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseCsv, pick, num } from "../csv";
import type { FloodEvent } from "../../types";
import type { FloodSourceAdapter } from "./types";
import { isoDate, mapCause, readText, regionFor } from "./util";

const dir = () => join(process.cwd(), "data", "desinventar");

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
  coverage: "~90 countries, local-level losses incl. small floods, varies by country (1970s–)",
  licence: "Open (per national database terms)",
  url: "https://www.desinventar.net",
  setupHint: "Put per-country CSVs with lat/lon in data/desinventar/.",
  isConfigured: () => existsSync(dir()) && readdirSync(dir()).some((f) => f.endsWith(".csv")),
  async load({ yearMin = -Infinity, yearMax = Infinity }) {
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
