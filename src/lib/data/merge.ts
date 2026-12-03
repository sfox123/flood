// Cross-source de-duplication. Two records are the same flood when they are in
// the same country, start within WINDOW_DAYS and lie within RADIUS_KM.
// The merged event keeps every source as a "witness", which the UI shows as
// source consensus. Impact figures come from the highest-priority impact
// source; extent/area from the observed-extent sources.
import type { FloodEvent, SourceId } from "../types";

const RADIUS_KM = 250;
const WINDOW_DAYS = 12;
const IMPACT_PRIORITY: SourceId[] = ["emdat", "delta", "desinventar", "dfo", "gfd", "sample"];
const EXTENT_PRIORITY: SourceId[] = ["gfd", "dfo", "gfm"];

const km = (a: FloodEvent, b: FloodEvent) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const rank = (list: SourceId[], e: FloodEvent) => Math.min(...e.sources.map((s) => { const i = list.indexOf(s.source); return i < 0 ? 99 : i; }));

export function mergeEvents(all: FloodEvent[]): FloodEvent[] {
  const sorted = [...all].sort((a, b) => a.start.localeCompare(b.start));
  const groups: FloodEvent[][] = [];
  const open: FloodEvent[][] = [];
  for (const e of sorted) {
    const t = Date.parse(e.start);
    // drop groups whose first record is too old to match
    for (let i = open.length - 1; i >= 0; i--) if (t - Date.parse(open[i][0].start) > WINDOW_DAYS * 864e5) open.splice(i, 1);
    const g = e.provenance === "observed"
      ? open.find((g) => g[0].provenance === "observed" && !g.some((x) => x.sources[0].source === e.sources[0].source) && (g[0].iso3 && e.iso3 ? g[0].iso3 === e.iso3 : true) && km(g[0], e) < RADIUS_KM)
      : undefined;
    if (g) g.push(e);
    else { const ng = [e]; groups.push(ng); open.push(ng); }
  }
  return groups.map((g) => {
    if (g.length === 1) return { ...g[0], detectedOnly: g[0].detectedOnly ?? (g[0].deaths == null && g[0].affected == null) };
    const impact = [...g].sort((a, b) => rank(IMPACT_PRIORITY, a) - rank(IMPACT_PRIORITY, b));
    const extent = [...g].sort((a, b) => rank(EXTENT_PRIORITY, a) - rank(EXTENT_PRIORITY, b));
    const base = impact[0];
    const firstNum = <K extends keyof FloodEvent>(list: FloodEvent[], k: K) => list.map((x) => x[k]).find((v) => v != null) ?? null;
    return {
      ...base,
      name: g.find((x) => x.sources[0].source === "emdat")?.name || base.name,
      deaths: firstNum(impact, "deaths") as number | null,
      affected: firstNum(impact, "affected") as number | null,
      damageUsdM: firstNum(impact, "damageUsdM") as number | null,
      areaKm2: firstNum(extent, "areaKm2") as number | null,
      magnitude: firstNum(extent, "magnitude") as number | null,
      durationDays: Math.max(...g.map((x) => x.durationDays)),
      sources: g.flatMap((x) => x.sources),
      detectedOnly: g.every((x) => x.deaths == null && x.affected == null),
    };
  });
}
