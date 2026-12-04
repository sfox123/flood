import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { CauseId } from "../../types";
import { MIRROR } from "../remote";

/** A data file's absolute path: in the repo, else in the copy fetched from the data bucket (see remote.ts). */
export function resolveDataPath(p: string | undefined): string | null {
  if (!p) return null;
  if (isAbsolute(p)) return existsSync(p) ? p : null;
  for (const full of [join(/*turbopackIgnore: true*/ process.cwd(), p), join(MIRROR, p)]) if (existsSync(full)) return full;
  return null;
}

export const readText = (p: string) => readFileSync(p, "utf8");

/** Map free-text cause / subtype strings from any database to our cause ids. */
export function mapCause(text: string): CauseId {
  const t = (text || "").toLowerCase();
  if (/dam|levee|dike|dyke|embankment|glof|outburst/.test(t)) return "dam-failure";
  if (/surge|coastal|tidal|tsunami/.test(t)) return "storm-surge";
  if (/cyclone|hurricane|typhoon|tropical storm/.test(t)) return "cyclone";
  if (/snow|ice|jam|thaw/.test(t)) return "snowmelt";
  if (/flash|torrential|mudflow|debris/.test(t)) return "flash";
  if (/monsoon/.test(t)) return "monsoon";
  return "heavy-rain";
}

export const pad2 = (n: number) => String(n).padStart(2, "0");

export function isoDate(y: number, m?: number | null, d?: number | null) {
  return `${y}-${pad2(m && m >= 1 ? m : 1)}-${pad2(d && d >= 1 ? d : 1)}`;
}

export function daysBetween(a: string, b: string) {
  const ms = Date.parse(b) - Date.parse(a);
  return isFinite(ms) ? Math.max(1, Math.round(ms / 864e5) + 1) : 1;
}

/** Coarse world-region label from coordinates, used when a source has none. */
export function regionFor(lat: number, lon: number): string {
  if (lon > 60 && lon < 98 && lat > 5 && lat < 37) return lon < 75 && lat > 24 ? "Pakistan & Afghanistan" : "South Asia";
  if (lon >= 98 && lon < 125 && lat > 18 && lat < 54) return "China";
  if (lon >= 92 && lon < 110 && lat > 5 && lat <= 28) return "Mainland Southeast Asia";
  if (lon >= 95 && lon < 141 && lat > -11 && lat <= 7) return "Indonesia & Malaysia";
  if (lon >= 116 && lon < 127 && lat > 4 && lat < 21) return "Philippines";
  if (lon >= 125 && lon < 146 && lat > 30 && lat < 46) return "Japan & Korea";
  if (lon > 110 && lat < -10) return "Australia & Pacific";
  if (lon < -30 && lat > 24) return "United States & Canada";
  if (lon < -60 && lat > 7) return "Mexico & Central America";
  if (lon < -66 && lat <= 12) return "Andes & Colombia";
  if (lon < -30) return "Brazil & Southern Cone";
  if (lon > -20 && lon < 45 && lat > 35) return "Europe";
  if (lon > 30 && lat > 45) return "Russia & Central Asia";
  if (lat > 12 && lon > -20 && lon < 63) return "Middle East & North Africa";
  if (lat < -10 && lon > 10) return "Southern Africa";
  if (lon > 28) return "East Africa";
  return "West Africa & Sahel";
}
