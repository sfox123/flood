// Observed flood footprints for the 3D replay (client side).
// /api/footprint serves one GeoJSON Feature per flood, keyed by its DFO number:
// the Global Flood Database (MODIS, 2000-2018) or Copernicus GFM (Sentinel-1, 2015-).
import type { FloodEvent } from "./types";

type Ring = number[][];
type Poly = Ring[];
export interface Footprint {
  source: "gfd" | "gfm";
  credit: string;
  polys: Poly[];
  bbox: [number, number, number, number];
  km2: number | null;
  scenes: number | null;
  dates: [string, string] | null;
  /** Days a satellite pass saw the area (GFM). */
  sceneDates: string[] | null;
}
export interface Rect { w: number; s: number; e: number; n: number }

/** The DFO number of a flood that has a GFD or GFM record, else null (no footprint to ask for). */
export function footprintId(e: FloodEvent): string | null {
  const s = e.sources.find((x) => (x.source === "gfd" || x.source === "gfm") && x.recordId);
  return s?.recordId ?? null;
}

export async function fetchFootprint(id: string): Promise<Footprint | null> {
  const res = await fetch(`/api/footprint?id=${encodeURIComponent(id)}`);
  if (!res.ok) return null;
  const f = (await res.json()) as { properties?: Record<string, unknown>; geometry?: { type: string; coordinates: unknown } | null };
  const g = f.geometry;
  if (!g) return null;
  const polys = (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []) as Poly[];
  if (!polys.length) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of polys) for (const [x, y] of p[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const pr = f.properties ?? {};
  const dates = Array.isArray(pr.dates) && pr.dates.length === 2 ? (pr.dates as [string, string]) : null;
  return {
    source: res.headers.get("x-source") === "gfm" ? "gfm" : "gfd",
    credit: res.headers.get("x-credit") ?? "",
    polys, bbox: [w, s, e, n],
    km2: typeof pr.km2 === "number" ? pr.km2 : null,
    scenes: typeof pr.scenes === "number" ? pr.scenes : null,
    dates,
    sceneDates: Array.isArray(pr.sceneDates) ? (pr.sceneDates as string[]) : null,
  };
}

const kmPerDegLon = (lat: number) => 111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));

/** Shoelace area (degrees²) and centroid of a polygon's outer ring minus its holes. */
function polyStats(p: Poly) {
  let a = 0, cx = 0, cy = 0;
  p.forEach((ring, k) => {
    let ra = 0, rx = 0, ry = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      ra += f; rx += (ring[j][0] + ring[i][0]) * f; ry += (ring[j][1] + ring[i][1]) * f;
    }
    const sign = k === 0 ? 1 : -1;
    a += (sign * Math.abs(ra)) / 2;
    if (ra) { cx += sign * Math.abs(ra / 2) * (rx / (3 * ra)); cy += sign * Math.abs(ra / 2) * (ry / (3 * ra)); }
  });
  return { a, cx: a ? cx / a : p[0][0][0], cy: a ? cy / a : p[0][0][1] };
}

/**
 * The replay window for a footprint: its bounding box with a margin, square on the ground.
 * Footprints wider than maxKm get a maxKm window on their area-weighted centre (partial = true).
 */
export function sceneRect(fp: Footprint, maxKm = 220, minKm = 24): { rect: Rect; partial: boolean } {
  const [w, s, e, n] = fp.bbox;
  const lat = (s + n) / 2, kx = kmPerDegLon(lat), ky = 110.57;
  const spanKm = Math.max((e - w) * kx, (n - s) * ky) * 1.12;
  let cx = (w + e) / 2, cy = lat;
  const partial = spanKm > maxKm;
  if (partial) {
    let A = 0, X = 0, Y = 0;
    for (const p of fp.polys) { const st = polyStats(p); A += st.a; X += st.a * st.cx; Y += st.a * st.cy; }
    if (A > 0) { cx = X / A; cy = Y / A; }
  }
  const side = Math.max(minKm, Math.min(maxKm, spanKm));
  const hx = side / 2 / kmPerDegLon(cy), hy = side / 2 / ky;
  if (partial) { // keep the window inside the footprint's box where it can be
    cx = Math.min(Math.max(cx, w + hx), e - hx);
    cy = Math.min(Math.max(cy, s + hy), n - hy);
  }
  return { rect: { w: cx - hx, e: cx + hx, s: cy - hy, n: cy + hy }, partial };
}

/** Fill the footprint into a w×h canvas over rect (north up, white = flooded, antialiased edges). */
export function rasterize(fp: Footprint, rect: Rect, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  const sx = w / (rect.e - rect.w), sy = h / (rect.n - rect.s);
  g.fillStyle = "#fff";
  for (const p of fp.polys) {
    g.beginPath();
    for (const ring of p) {
      ring.forEach(([x, y], i) => (i ? g.lineTo : g.moveTo).call(g, (x - rect.w) * sx, (rect.n - y) * sy));
      g.closePath();
    }
    g.fill("evenodd");
  }
  return c;
}
