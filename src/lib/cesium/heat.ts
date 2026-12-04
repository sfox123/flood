// Heat glow: a kernel-density surface drawn on demand, tile by tile, as a
// Cesium imagery layer, so it drapes over terrain like any other imagery.
// The kernel has a fixed size in degrees (chosen from the camera height by the
// caller), so tiles of different zoom levels side by side match without seams.
import type { ImageryProvider } from "cesium";
import type { CesiumNS } from "./loader";

export interface HeatPoint { lon: number; lat: number; w: number }

const TILE = 256;
const BUCKET = 4; // degrees per spatial-index bucket
const COLS = 360 / BUCKET;

type RGB = [number, number, number];
const TEAL: [number, RGB][] = [
  [0, [6, 70, 100]],
  [0.3, [0, 190, 230]],
  [0.55, [90, 236, 255]],
  [0.76, [245, 158, 11]],
  [0.92, [255, 59, 92]],
  [1, [255, 110, 135]],
];
const PURPLE: [number, RGB][] = [
  [0, [76, 29, 149]],
  [0.5, [168, 85, 247]],
  [0.85, [217, 70, 239]],
  [1, [250, 232, 255]],
];

/** 256-entry RGBA lookup: accumulated density (0-255) -> colour. Sparse areas fade to clear. */
function makeLut(purple: boolean): Uint8ClampedArray {
  const stops = purple ? PURPLE : TEAL;
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let c: RGB = stops[stops.length - 1][1];
    for (let s = 1; s < stops.length; s++) {
      if (t <= stops[s][0]) {
        const [t0, a] = stops[s - 1], [t1, b] = stops[s], k = (t - t0) / (t1 - t0);
        c = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
        break;
      }
    }
    const x = Math.min(1, Math.max(0, (t - 0.05) / 0.6));
    const alpha = x * x * (3 - 2 * x) * 0.78;
    lut.set([c[0], c[1], c[2], alpha * 255], i * 4);
  }
  return lut;
}

const blank = () => {
  const c = document.createElement("canvas");
  c.width = c.height = TILE;
  return c;
};

/** Smooth kernel, 1 at the centre falling to exactly 0 at q = 1 (q = distance / radius). */
const E3 = Math.exp(-3);
const kernelAt = (q2: number) => (Math.exp(-3 * q2) - E3) / (1 - E3);

/**
 * @param radiusDeg kernel radius in degrees of latitude
 * @param gain      opacity each unit of weight adds at the kernel centre
 */
export function createHeatProvider(C: CesiumNS, points: HeatPoint[], purple: boolean, radiusDeg: number, gain: number): ImageryProvider {
  const scheme = new C.GeographicTilingScheme();
  const lut = makeLut(purple);
  const buckets = new Map<number, HeatPoint[]>();
  for (const p of points) {
    const row = Math.min(180 / BUCKET - 1, Math.floor((p.lat + 90) / BUCKET));
    const col = Math.min(COLS - 1, Math.floor((p.lon + 180) / BUCKET));
    const key = row * COLS + col;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = []));
    b.push(p);
  }

  const requestImage = (x: number, y: number, level: number) => {
    const r = scheme.tileXYToRectangle(x, y, level);
    const west = C.Math.toDegrees(r.west), east = C.Math.toDegrees(r.east);
    const south = C.Math.toDegrees(r.south), north = C.Math.toDegrees(r.north);
    const degPx = (east - west) / TILE;
    const rad = Math.min(600, radiusDeg / degPx); // kernel radius in tile pixels
    if (rad < 0.6) return Promise.resolve(blank());
    const mLat = rad * degPx;
    const mLon = Math.min(180, mLat / Math.max(0.2, Math.cos(C.Math.toRadians(Math.max(Math.abs(south), Math.abs(north))))));

    // accumulate density in floats: canvas alpha is 8-bit, so faint overlapping splats would stall
    const acc = new Float32Array(TILE * TILE);
    let drawn = 0;

    const r0 = Math.max(0, Math.floor((south - mLat + 90) / BUCKET));
    const r1 = Math.min(180 / BUCKET - 1, Math.floor((north + mLat + 90) / BUCKET));
    const c0 = Math.floor((west - mLon + 180) / BUCKET), c1 = Math.floor((east + mLon + 180) / BUCKET);
    const seen = new Set<number>();
    for (let row = r0; row <= r1; row++) {
      for (let cc = c0; cc <= c1; cc++) {
        const col = ((cc % COLS) + COLS) % COLS;
        const key = row * COLS + col;
        if (seen.has(key)) continue;
        seen.add(key);
        const b = buckets.get(key);
        if (!b) continue;
        for (const p of b) {
          // bring the point to the copy of the world nearest this tile (dateline wrap)
          let lon = p.lon;
          if (lon < west - mLon) lon += 360;
          else if (lon > east + mLon) lon -= 360;
          if (lon < west - mLon || lon > east + mLon || p.lat < south - mLat || p.lat > north + mLat) continue;
          const a = p.w * gain;
          if (a < 1e-4) continue;
          const px = (lon - west) / degPx, py = (north - p.lat) / degPx;
          // a degree of longitude shrinks towards the poles, so the kernel is wider in tile pixels there
          const rx = Math.min(rad * 4, rad / Math.max(0.25, Math.cos(C.Math.toRadians(p.lat))));
          const x0 = Math.max(0, Math.floor(px - rx)), x1 = Math.min(TILE - 1, Math.ceil(px + rx));
          const y0 = Math.max(0, Math.floor(py - rad)), y1 = Math.min(TILE - 1, Math.ceil(py + rad));
          const irx2 = 1 / (rx * rx), iry2 = 1 / (rad * rad);
          for (let yy = y0; yy <= y1; yy++) {
            const dy = yy + 0.5 - py, qy = dy * dy * iry2;
            if (qy >= 1) continue;
            const base = yy * TILE;
            for (let xx = x0; xx <= x1; xx++) {
              const dx = xx + 0.5 - px, q2 = qy + dx * dx * irx2;
              if (q2 < 1) acc[base + xx] += a * kernelAt(q2);
            }
          }
          drawn++;
        }
      }
    }
    const canvas = blank();
    if (drawn) {
      const g = canvas.getContext("2d")!;
      const img = g.createImageData(TILE, TILE), d = img.data;
      for (let i = 0; i < acc.length; i++) {
        const v = acc[i];
        if (v <= 0) continue;
        const j = Math.min(255, Math.round((1 - Math.exp(-v)) * 255)) * 4, o = i * 4;
        d[o] = lut[j]; d[o + 1] = lut[j + 1]; d[o + 2] = lut[j + 2]; d[o + 3] = lut[j + 3];
      }
      g.putImageData(img, 0, 0);
    }
    return Promise.resolve(canvas);
  };

  // Minimal ImageryProvider: Cesium only needs these members.
  const provider = {
    tilingScheme: scheme,
    rectangle: scheme.rectangle,
    tileWidth: TILE,
    tileHeight: TILE,
    minimumLevel: 0,
    maximumLevel: 8,
    tileDiscardPolicy: undefined,
    errorEvent: new C.Event(),
    credit: undefined,
    proxy: undefined,
    hasAlphaChannel: true,
    getTileCredits: () => [],
    requestImage,
    pickFeatures: () => undefined,
  };
  return provider as unknown as ImageryProvider;
}
