// Hydrograph and satellite-coverage helpers for the 3D replay.

/** Gamma-shaped unit hydrograph, peak (=1) at 33% of the window. */
export function unitHydrograph(day: number, days: number) {
  const x = Math.max(day, 0) / (days * 0.33);
  return x <= 0 ? 0 : Math.pow(x, 3) * Math.exp(3 * (1 - x));
}

export interface Hydro {
  source: "glofas" | "synthetic";
  station?: string;
  level?: number[];
  discharge?: number[];
}

/** Water rise (m above normal level) on a given replay day. */
export function riseAt(day: number, days: number, maxRise: number, mult: number, hydro: Hydro | null) {
  if (hydro?.source === "glofas" && hydro.level?.length) {
    const L = hydro.level, f = (day / days) * (L.length - 1), i = Math.floor(f), k = f - i;
    const v = (L[Math.min(i, L.length - 1)] ?? 0) * (1 - k) + (L[Math.min(i + 1, L.length - 1)] ?? 0) * k;
    return v * mult;
  }
  return maxRise * mult * unitHydrograph(day, days);
}

/**
 * Which satellites could have seen this flood, and on which replay days. With the days GFM
 * actually found Sentinel-1 passes (passDays), those; otherwise the typical revisit.
 */
export function satelliteCoverage(year: number, days: number, passDays: number[] | null = null): { label: string; passes: number[]; color: string } {
  const every = (step: number, off: number) => { const p: number[] = []; for (let d = off; d <= days; d += step) p.push(d); return p; };
  if (passDays) return { label: "Sentinel-1 (GFM)", passes: passDays.filter((d) => d >= 0 && d <= days), color: "#a855f7" };
  if (year >= 2015) return { label: "Sentinel-1 radar", passes: every(6, 2), color: "#a855f7" };
  if (year >= 2000) return { label: "MODIS daily (cloud-limited)", passes: every(1, 0.5), color: "#38bdf8" };
  if (year >= 1984) return { label: "Landsat (16-day)", passes: every(16, 3), color: "#34d399" };
  return { label: "Before satellites: reconstructed", passes: [], color: "#64748b" };
}

export function phaseOf(day: number, days: number) {
  return day < days * 0.27 ? "RISING" : day < days * 0.42 ? "PEAK" : "RECEDING";
}

export function addDays(iso: string, d: number) {
  const t = Date.parse(iso + "T00:00:00Z");
  return isFinite(t) ? new Date(t + Math.floor(d) * 864e5).toISOString().slice(0, 10) : iso;
}
