// Cross-source de-duplication, in two steps:
//  1. explicit cross-references: a record that names another source's record
//     (EM-DAT lists DFO numbers, DFO lists EM-DAT ids) is the same flood;
//  2. the rest match when they are in the same country, start within
//     WINDOW_DAYS and lie within RADIUS_KM. A record placed only at a country or
//     province centre can't be compared by distance, so country + date decides.
//     National loss records (DesInventar) inside an EM-DAT event's dates join it.
// The merged event keeps every source as a "witness", which the UI shows as
// source consensus. Impact figures come from the highest-priority impact
// source; extent/area from the observed-extent sources; the position from
// whichever record is located most precisely.
import type { FloodEvent, GeoPrecision, SourceId, SourceRef } from "../types";

const RADIUS_KM = 250;
const WINDOW_DAYS = 12;
const IMPACT_PRIORITY: SourceId[] = ["emdat", "delta", "desinventar", "dfo", "gfd", "gfm", "sample"];
const EXTENT_PRIORITY: SourceId[] = ["gfd", "gfm", "dfo"]; // measured flooded area before DFO's affected area
const GEO_RANK: Record<GeoPrecision, number> = { point: 0, adm2: 1, extent: 2, adm1: 3, country: 4 };
/** "Unrecorded" = no impact database (or curated sample) has the flood, whatever figures it carries. */
const IMPACT_DBS = new Set<SourceId>(["emdat", "delta", "desinventar", "sample"]);
const unrecorded = (g: FloodEvent[]) => !g.some((x) => x.sources.some((s) => IMPACT_DBS.has(s.source)));

const km = (a: FloodEvent, b: FloodEvent) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const rank = (list: SourceId[], e: FloodEvent) => Math.min(...e.sources.map((s) => { const i = list.indexOf(s.source); return i < 0 ? 99 : i; }));
const geoRank = (e: FloodEvent) => GEO_RANK[e.geo ?? "point"];
const refKey = (s: SourceRef) => `${s.source}:${s.recordId ?? ""}`;
const loose = (e: FloodEvent) => geoRank(e) >= GEO_RANK.adm1;

const DAY = 864e5;
/** Does an EM-DAT member's date range (start → start + duration, ±3 days) overlap e's own range? */
const spansDate = (g: FloodEvent[], e: FloodEvent) => {
  const t0 = Date.parse(e.start), t1 = t0 + Math.max(0, e.durationDays - 1) * DAY;
  return g.some((m) => m.sources[0].source === "emdat" && m.iso3 === e.iso3 &&
    t1 >= Date.parse(m.start) - 3 * DAY && t0 <= Date.parse(m.start) + (m.durationDays + 3) * DAY);
};
/** A group stays open for matching until its WINDOW_DAYS pass, or until its EM-DAT event ends. */
const openUntil = (g: FloodEvent[]) =>
  Math.max(Date.parse(g[0].start) + WINDOW_DAYS * DAY, ...g.filter((m) => m.sources[0].source === "emdat").map((m) => Date.parse(m.start) + (m.durationDays + 3) * DAY));

/** A group's representative for matching: its most authoritative record (DFO rather than its GFD footprint). */
const lead = (c: FloodEvent[]) => [...c].sort((a, b) => rank(IMPACT_PRIORITY, a) - rank(IMPACT_PRIORITY, b))[0];
/** Can the already-linked records c join group g as one? Judged by c's lead record, and none of c's sources may already be in g. */
function sameFloodGroup(g: FloodEvent[], c: FloodEvent[]) {
  if (c.length === 1) return sameFlood(g, c[0]);
  const have = new Set(g.map((x) => x.sources[0].source));
  return !c.some((x) => have.has(x.sources[0].source)) && sameFlood(g, lead(c));
}

function sameFlood(g: FloodEvent[], e: FloodEvent) {
  // compare with the group's EM-DAT record when it has one, else its earliest record
  const a = g.find((m) => m.sources[0].source === "emdat") ?? g[0];
  if (a.provenance !== "observed" || e.provenance !== "observed") return false;
  if (a.iso3 && e.iso3 && a.iso3 !== e.iso3) return false;
  const src = e.sources[0].source;
  // national loss records (DesInventar) falling inside an EM-DAT event's dates are parts of that
  // event: a long flood is often logged as several local events. Joining them avoids double counting.
  if (src === "desinventar" && e.iso3 && spansDate(g, e)) return true;
  if (g.some((x) => x.sources[0].source === src)) return false;
  if (Math.abs(Date.parse(e.start) - Date.parse(a.start)) > WINDOW_DAYS * DAY) return false;
  if (km(a, e) < RADIUS_KM) return true;
  return !!(a.iso3 && e.iso3) && (loose(a) || loose(e));
}

export function mergeEvents(all: FloodEvent[]): FloodEvent[] {
  // 1. explicit cross-references (union-find over record ids)
  const parent = all.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const primary = new Map<string, number>();
  all.forEach((e, i) => { const s = e.sources[0]; if (s?.recordId) primary.set(refKey(s), i); });
  all.forEach((e, i) => e.sources.slice(1).forEach((s) => {
    const j = s.recordId ? primary.get(refKey(s)) : undefined;
    if (j != null && j !== i) parent[find(i)] = find(j);
  }));
  const comps = new Map<number, FloodEvent[]>();
  all.forEach((e, i) => { const r = find(i); const c = comps.get(r); if (c) c.push(e); else comps.set(r, [e]); });

  // 2a. EM-DAT floods are anchors: every other record joins the anchor closest to it in time
  //     and space (not simply the first one that fits), so a big national-database event lands
  //     on the EM-DAT flood it belongs to rather than on a small record a week earlier.
  const sortByStart = (c: FloodEvent[]) => c.sort((a, b) => a.start.localeCompare(b.start));
  const all2 = [...comps.values()].map(sortByStart);
  const anchors = all2.filter((c) => c.some((x) => x.sources[0].source === "emdat"));
  const byIso = new Map<string, FloodEvent[][]>();
  for (const c of anchors) for (const iso of new Set(c.map((x) => x.iso3).filter(Boolean) as string[])) {
    const l = byIso.get(iso); if (l) l.push(c); else byIso.set(iso, [c]);
  }
  const leftovers: FloodEvent[][] = [];
  const singles = all2.filter((c) => !anchors.includes(c)).sort((a, b) => a[0].start.localeCompare(b[0].start));
  for (const c of singles) {
    // a group linked by cross-references (a DFO record and its GFD footprint) matches as one, through its lead record
    const e = lead(c);
    if (e.provenance !== "observed" || !e.iso3) { leftovers.push(c); continue; }
    const t = Date.parse(e.start);
    let best: FloodEvent[] | null = null, bestScore = Infinity;
    for (const g of byIso.get(e.iso3) ?? []) {
      if (!sameFloodGroup(g, c)) continue;
      const m = g.find((x) => x.sources[0].source === "emdat")!;
      const score = Math.abs(t - Date.parse(m.start)) / DAY + km(m, e) / 100;
      if (score < bestScore) { best = g; bestScore = score; }
    }
    if (best) best.push(...c);
    else leftovers.push(c);
  }

  // 2b. the rest (e.g. a DesInventar record and a DFO record of the same local flood) match greedily
  const groups: FloodEvent[][] = [...anchors];
  const open: FloodEvent[][] = [];
  for (const u of leftovers) {
    const t = Date.parse(u[0].start);
    for (let i = open.length - 1; i >= 0; i--) if (t > openUntil(open[i])) open.splice(i, 1);
    const g = open.find((g) => sameFloodGroup(g, u));
    if (g) g.push(...u);
    else { groups.push(u); open.push(u); }
  }

  return groups.map((g) => {
    if (g.length === 1) return { ...g[0], detectedOnly: g[0].detectedOnly ?? unrecorded(g) };
    const impact = [...g].sort((a, b) => rank(IMPACT_PRIORITY, a) - rank(IMPACT_PRIORITY, b));
    const extent = [...g].sort((a, b) => rank(EXTENT_PRIORITY, a) - rank(EXTENT_PRIORITY, b));
    const where = [...g].sort((a, b) => geoRank(a) - geoRank(b))[0];
    const base = impact[0];
    const firstNum = <K extends keyof FloodEvent>(list: FloodEvent[], k: K) => list.map((x) => x[k]).find((v) => v != null) ?? null;
    const seen = new Set<string>();
    return {
      ...base,
      name: g.find((x) => x.sources[0].source === "emdat")?.name || base.name,
      lat: where.lat, lon: where.lon, geo: where.geo,
      deaths: firstNum(impact, "deaths") as number | null,
      affected: firstNum(impact, "affected") as number | null,
      damageUsdM: firstNum(impact, "damageUsdM") as number | null,
      areaKm2: firstNum(extent, "areaKm2") as number | null,
      magnitude: firstNum(extent, "magnitude") as number | null,
      durationDays: Math.max(...g.map((x) => x.durationDays)),
      sources: g.flatMap((x) => x.sources.map((s) => ({ ...s, year: s.year ?? x.year }))).filter((s) => { const k = refKey(s); if (seen.has(k)) return false; seen.add(k); return true; }),
      detectedOnly: unrecorded(g),
    };
  });
}

/**
 * Attach the sample landmark floods (which carry the curated 3D replay scenes) to the
 * matching real record: same country, start within LANDMARK_DAYS. The landmark keeps its
 * id, name and precise position; figures and sources come from the real record.
 * Landmarks with no match stay as clearly labelled sample entries.
 */
const LANDMARK_DAYS = 75;
export function attachLandmarks(events: FloodEvent[], landmarks: FloodEvent[]): FloodEvent[] {
  const out = [...events];
  for (const lm of landmarks) {
    const t = Date.parse(lm.start);
    let best = -1, bestScore = -1;
    out.forEach((e, i) => {
      if (e.landmark || e.iso3 !== lm.iso3 || Math.abs(Date.parse(e.start) - t) > LANDMARK_DAYS * 864e5) return;
      // must be the same scale of disaster, not a minor flood that happened nearby in time
      // (e.g. EM-DAT files Katrina and Idai as storms, so their flood records are small side events)
      const big = (a: number | null | undefined, b: number | null | undefined) => !!a && !!b && a >= 0.2 * b;
      if ((lm.deaths || lm.affected) && !big(e.deaths, lm.deaths) && !big(e.affected, lm.affected)) return;
      const score = (e.deaths ?? 0) * 1000 + (e.affected ?? 0);
      if (score > bestScore) { best = i; bestScore = score; }
    });
    if (best < 0) { out.push(lm); continue; }
    const e = out[best];
    out[best] = { ...e, id: lm.id, name: lm.name, lat: lm.lat, lon: lm.lon, geo: "point", landmark: true, sources: [...e.sources, ...lm.sources] };
  }
  return out;
}
