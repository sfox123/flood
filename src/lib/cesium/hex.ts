// World view: aggregate events into H3 cells so thousands of floods never
// overlap. The cells feed every hotspot style (beams, pulse dots, columns) and
// picking. Resolution follows the camera height.
import { latLngToCell, cellToBoundary, cellToLatLng } from "h3-js";
import type { FloodEvent, Metric } from "../types";

export interface HexCell {
  cell: string;
  ids: string[];
  value: number;
  norm: number;
  lon: number;
  lat: number;
  boundary: [number, number][]; // [lon, lat]
}

export const resForHeight = (h: number) => (h > 9e6 ? 1 : h > 3.5e6 ? 2 : h > 1.3e6 ? 3 : 4);
/** Finer cells for the flat-cell mosaic on the globe. */
export const cellResForHeight = (h: number) => (h > 7e6 ? 2 : h > 2.5e6 ? 3 : h > 9e5 ? 4 : 5);
export const HEX_MAX_HEIGHT: Record<number, number> = { 1: 1.3e6, 2: 7e5, 3: 3e5, 4: 1.2e5 };

export function metricValue(e: FloodEvent, m: Metric): number {
  switch (m) {
    case "count": return 1;
    case "deaths": return e.deaths ?? 0;
    case "affected": return e.affected ?? 0;
    case "damage": return e.damageUsdM ?? 0;
    case "detected": return e.detectedOnly ? 1 : 0;
  }
}

export function aggregateHex(events: FloodEvent[], metric: Metric, res: number): HexCell[] {
  const map = new Map<string, { ids: string[]; value: number }>();
  for (const e of events) {
    const v = metricValue(e, metric);
    if (metric !== "count" && v <= 0) continue;
    const c = latLngToCell(e.lat, e.lon, res);
    let g = map.get(c);
    if (!g) map.set(c, (g = { ids: [], value: 0 }));
    g.ids.push(e.id);
    g.value += v;
  }
  let max = 0;
  map.forEach((g) => (max = Math.max(max, g.value)));
  const log = metric === "deaths" || metric === "affected" || metric === "damage";
  const out: HexCell[] = [];
  map.forEach((g, cell) => {
    let b = cellToBoundary(cell).map(([lat, lng]) => [lng, lat] as [number, number]);
    const lons = b.map((p) => p[0]);
    if (Math.max(...lons) - Math.min(...lons) > 180) b = b.map(([x, y]) => [x < 0 ? x + 360 : x, y]);
    // shrink towards the centre for a small gap between columns
    const cx = b.reduce((a, p) => a + p[0], 0) / b.length, cy = b.reduce((a, p) => a + p[1], 0) / b.length;
    b = b.map(([x, y]) => [cx + (x - cx) * 0.86, cy + (y - cy) * 0.86]);
    const norm = max <= 0 ? 0 : log ? Math.log1p(g.value) / Math.log1p(max) : Math.sqrt(g.value / max);
    const [lat, lon] = cellToLatLng(cell);
    out.push({ cell, ids: g.ids, value: g.value, norm, lon, lat, boundary: b });
  });
  return out;
}

type RGB = [number, number, number];
const hexRgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;

/** The globe's cell ramp, low to high: slate, teal, sage, sand, orange, red. */
export const CELL_RAMP = ["#2b4361", "#376a86", "#4b97a3", "#93c4ab", "#e6d68a", "#e79c5b", "#cf4f3c"];

/** Linear blend through evenly spaced hex colour stops. Returns [r,g,b] 0-1. */
export function rampOf(stops: string[], t: number): RGB {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), k = x - i;
  const a = hexRgb(stops[i]), b = hexRgb(stops[i + 1]);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** Sequential ramp: deep teal -> cyan -> amber -> rose. Returns [r,g,b] 0-1. */
export function ramp(t: number): [number, number, number] {
  const stops: [number, [number, number, number]][] = [
    [0, [0.05, 0.36, 0.45]],
    [0.35, [0.0, 0.9, 1.0]],
    [0.7, [0.96, 0.62, 0.04]],
    [1, [1.0, 0.23, 0.36]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, a] = stops[i - 1], [t1, b] = stops[i], k = (t - t0) / (t1 - t0);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
  }
  return stops[stops.length - 1][1];
}
