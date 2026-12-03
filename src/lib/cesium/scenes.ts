// Hand-tuned replay settings for landmark events. Any other event gets an
// automatic scene derived from its location and footprint area.
export interface Town { name: string; lon: number; lat: number; pop: number }
export interface SceneConfig {
  rect: { w: number; s: number; e: number; n: number };
  towns: Town[];
  maxRise: number; // metres above normal river level at peak
  days: number;
  camera?: { lon: number; lat: number; h: number; heading: number; pitch: number };
}

export const CURATED: Record<string, SceneConfig> = {
  // Kalu Ganga, Ratnapura, Sri Lanka, May 2017 (the original 3D prototype)
  "lm-2017-lka-8": {
    rect: { w: 80.22, s: 6.58, e: 80.58, n: 6.88 },
    towns: [
      { name: "Ratnapura", lon: 80.3992, lat: 6.6828, pop: 50000 },
      { name: "Kuruwita", lon: 80.368, lat: 6.777, pop: 12000 },
      { name: "Pelmadulla", lon: 80.542, lat: 6.62, pop: 15000 },
      { name: "Eheliyagoda", lon: 80.27, lat: 6.85, pop: 18000 },
    ],
    maxRise: 11,
    days: 14,
    camera: { lon: 80.3, lat: 6.545, h: 5200, heading: 28, pitch: -22 },
  },
};

export function autoScene(lat: number, lon: number, areaKm2: number | null, affected: number | null, durationDays: number): SceneConfig {
  // footprint-based window, capped so terrain sampling stays fast
  const sideKm = Math.max(28, Math.min(160, Math.sqrt(areaKm2 ?? 1500) * 0.9));
  const hLat = sideKm / 2 / 111;
  const hLon = hLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const maxRise = Math.max(3, Math.min(10, 2.5 + 1.2 * Math.log10(1 + (affected ?? 20000) / 1000)));
  return {
    rect: { w: lon - hLon, e: lon + hLon, s: lat - hLat, n: lat + hLat },
    towns: [],
    maxRise,
    days: Math.max(6, Math.min(30, durationDays)),
  };
}
