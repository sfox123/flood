// River basins for the flat world map (client side): HydroBASINS level 4 from /api/basins.
// Each flood is placed in the basin that contains its map position, and the map shades
// every basin by the chosen measure.
import type { FloodEvent, Metric } from "./types";
import { metricValue } from "./cesium/hex";

type Ring = [number, number][];
export interface Basin {
  idx: number;
  id: number;
  km2: number;
  countries: string[];
  /** Polygons, each [outer, ...holes], [lon, lat]. */
  polys: Ring[][];
  bbox: [number, number, number, number];
}
export interface BasinAgg { idx: number; ids: string[]; value: number; norm: number }

/** Lines drawn over the basins: the land's outline, the edges between basins, major rivers. */
export interface BasinLines { coast: Ring[]; borders: Ring[]; rivers: Ring[] }
export interface BasinData { basins: Basin[]; lines: BasinLines }

let loading: Promise<BasinData> | null = null;

export const loadBasins = (): Promise<Basin[]> => loadBasinData().then((d) => d.basins);

export function loadBasinData(): Promise<BasinData> {
  loading ??= fetch("/api/basins?v=2") // bump when basins.json changes shape
    .then((r) => (r.ok ? r.json() : { features: [] }))
    .then((fc: { features: { geometry: { type: string; coordinates: unknown }; properties: { id: number; km2: number; countries: string[] } }[]; coast?: Ring[]; borders?: Ring[]; rivers?: Ring[] }) => ({
      lines: { coast: fc.coast ?? [], borders: fc.borders ?? [], rivers: fc.rivers ?? [] },
      basins: fc.features.map((f, idx) => {
        const polys = (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates) as Ring[][];
        let w = 180, s = 90, e = -180, n = -90;
        for (const p of polys) for (const [x, y] of p[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
        return { idx, id: f.properties.id, km2: f.properties.km2, countries: f.properties.countries, polys, bbox: [w, s, e, n] as Basin["bbox"] };
      }),
    }))
    .catch(() => { loading = null; return { basins: [], lines: { coast: [], borders: [], rivers: [] } }; });
  return loading;
}

export const basinName = (b: Basin) => `${b.countries.length ? b.countries.join(" · ") : "River"} basin`;

function inRing(x: number, y: number, r: Ring) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inBasin(x: number, y: number, b: Basin) {
  for (const p of b.polys) if (inRing(x, y, p[0]) && !p.slice(1).some((h) => inRing(x, y, h))) return true;
  return false;
}

let grid = new Map<number, number[]>();

/** 1-degree grid of the basins whose box touches each cell. */
function gridIndex(basins: Basin[]) {
  const g = new Map<number, number[]>();
  for (const b of basins) {
    const [w, s, e, n] = b.bbox;
    for (let x = Math.floor(w); x <= Math.floor(e); x++)
      for (let y = Math.floor(s); y <= Math.floor(n); y++) {
        const k = (x + 180) * 200 + (y + 90);
        let a = g.get(k);
        if (!a) g.set(k, (a = []));
        a.push(b.idx);
      }
  }
  return g;
}

/** The basin containing (lon, lat), or -1: a CPU lookup, so hovering needs no GPU pick. */
export function basinAt(lon: number, lat: number, basins: Basin[]): number {
  if (hoverFor !== basins) { hoverGrid = gridIndex(basins); hoverFor = basins; }
  const x = ((((lon + 180) % 360) + 360) % 360) - 180; // the flat map scrolls past ±180°
  for (const i of hoverGrid.get((Math.floor(x) + 180) * 200 + (Math.floor(lat) + 90)) ?? []) if (inBasin(x, lat, basins[i])) return i;
  return -1;
}
let hoverGrid = new Map<number, number[]>(), hoverFor: Basin[] | null = null;

const assigned = new Map<string, number>(); // event id -> basin index (-1 = none), kept across filter changes
let assignedFor: Basin[] | null = null;

/**
 * The basin each flood falls in (event id -> basin index). Points just off the simplified
 * coast (island and delta floods) go to the nearest basin within ~1 degree.
 */
export function assignBasins(events: FloodEvent[], basins: Basin[]): Map<string, number> {
  if (assignedFor !== basins) { assigned.clear(); assignedFor = basins; grid = gridIndex(basins); }
  const out = assigned;
  const cand = (x: number, y: number) => grid.get((Math.floor(x) + 180) * 200 + (Math.floor(y) + 90)) ?? [];
  for (const e of events) {
    if (out.has(e.id)) continue;
    let found = -1;
    for (const i of cand(e.lon, e.lat)) if (inBasin(e.lon, e.lat, basins[i])) { found = i; break; }
    if (found < 0) {
      let best = 1.2;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
        for (const i of cand(e.lon + dx, e.lat + dy)) {
          const d = nearestVertex(e.lon, e.lat, basins[i]);
          if (d < best) { best = d; found = i; }
        }
    }
    out.set(e.id, found);
  }
  return out;
}

function nearestVertex(x: number, y: number, b: Basin) {
  let best = Infinity;
  for (const p of b.polys) for (const [vx, vy] of p[0]) { const d = Math.hypot(vx - x, vy - y); if (d < best) best = d; }
  return best;
}

/** Floods per basin and the measure summed over them, normalised 0-1 (sqrt for counts, log for impacts). */
export function aggregateBasins(events: FloodEvent[], metric: Metric, assign: Map<string, number>): Map<number, BasinAgg> {
  const m = new Map<number, BasinAgg>();
  for (const e of events) {
    const i = assign.get(e.id);
    if (i == null || i < 0) continue;
    const v = metricValue(e, metric);
    if (metric !== "count" && v <= 0) continue;
    let a = m.get(i);
    if (!a) m.set(i, (a = { idx: i, ids: [], value: 0, norm: 0 }));
    a.ids.push(e.id);
    a.value += v;
  }
  let max = 0;
  m.forEach((a) => (max = Math.max(max, a.value)));
  const log = metric === "deaths" || metric === "affected" || metric === "damage";
  m.forEach((a) => (a.norm = max <= 0 ? 0 : log ? Math.log1p(a.value) / Math.log1p(max) : Math.sqrt(a.value / max)));
  return m;
}
