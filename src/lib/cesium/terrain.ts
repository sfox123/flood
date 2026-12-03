import type { TerrainProvider } from "cesium";
import type { CesiumNS } from "./loader";

// Free global terrain: AWS Open Data "Terrain Tiles" (Mapzen Terrarium PNG
// encoding, ~30 m SRTM/GMTED/ETOPO blend incl. bathymetry), decoded into a
// Cesium heightmap provider. No account needed. Cesium World Terrain (ion
// token) is sharper and is used instead when a token is available.

const N = 65;
const MAX_LEVEL = 13;

export function makeFreeTerrain(C: CesiumNS, onError: () => void): TerrainProvider {
  const cache = new Map<string, Promise<Uint8ClampedArray>>();
  const tile = (z: number, x: number, y: number) => {
    const key = `${z}/${x}/${y}`;
    let p = cache.get(key);
    if (!p) {
      p = fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`)
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
        .then((b) => createImageBitmap(b))
        .then((img) => {
          const c = document.createElement("canvas");
          c.width = c.height = 256;
          const g = c.getContext("2d", { willReadFrequently: true })!;
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, 256, 256).data;
        })
        .catch((e) => { cache.delete(key); onError(); throw e; });
      cache.set(key, p);
      if (cache.size > 600) cache.delete(cache.keys().next().value as string);
    }
    return p;
  };

  return new C.CustomHeightmapTerrainProvider({
    width: N,
    height: N,
    tilingScheme: new C.WebMercatorTilingScheme(),
    callback: (x: number, y: number, level: number) => {
      const L = Math.min(level, MAX_LEVEL), sc = 2 ** (level - L);
      const px = Math.floor(x / sc), py = Math.floor(y / sc);
      const ox = (x % sc) / sc, oy = (y % sc) / sc;
      return tile(L, px, py).then((d) => {
        const out = new Float32Array(N * N);
        for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
          const u = Math.min(255, Math.floor((ox + i / (N - 1) / sc) * 256));
          const v = Math.min(255, Math.floor((oy + j / (N - 1) / sc) * 256));
          const k = (v * 256 + u) * 4;
          out[j * N + i] = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
        }
        return out;
      });
    },
  }) as unknown as TerrainProvider;
}
