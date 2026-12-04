import type { CauseId, Metric } from "./types";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const CAUSES: Record<CauseId, { name: string; color: string }> = {
  "heavy-rain": { name: "Heavy rain", color: "#38bdf8" },
  monsoon: { name: "Monsoon", color: "#00e5ff" },
  cyclone: { name: "Tropical cyclone", color: "#a855f7" },
  snowmelt: { name: "Snowmelt / ice jam", color: "#93c5fd" },
  "dam-failure": { name: "Dam / levee failure", color: "#ff3b5c" },
  flash: { name: "Flash flood", color: "#f59e0b" },
  "storm-surge": { name: "Storm surge", color: "#34d399" },
};
export const CAUSE_IDS = Object.keys(CAUSES) as CauseId[];

export const METRICS: Record<Metric, { label: string; short: string }> = {
  count: { label: "Number of floods", short: "Floods" },
  deaths: { label: "Deaths", short: "Deaths" },
  affected: { label: "People affected", short: "Affected" },
  damage: { label: "Damage (US$)", short: "Damage" },
  detected: { label: "Floods missing from impact databases", short: "Unrecorded" },
};

export const YEAR_MIN = 1900;
export const YEAR_MAX = 2025;

export type BasemapId = "esri" | "s2cloudless" | "gibs";

export const BASEMAPS: Record<BasemapId, { label: string; note: string }> = {
  esri: { label: "Esri World Imagery", note: "Sub-metre to 15 m mosaic, global" },
  s2cloudless: { label: "Sentinel-2 cloudless 2020", note: "EOX, 10 m, CC BY-NC-SA 4.0" },
  gibs: { label: "MODIS on the event day", note: "NASA GIBS, 250 m, daily since 2000" },
};

/** Climate stress-test multipliers applied to the replayed peak water level. */
export const SCENARIOS = [
  { label: "As observed", mult: 1.0, desc: "Replay of the recorded event" },
  { label: "+15% peak (+1.5 °C)", mult: 1.15, desc: "Clausius-Clapeyron style intensification" },
  { label: "+30% peak (+2 °C)", mult: 1.3, desc: "High-emission extreme tail" },
  { label: "Embankment breach", mult: 1.45, desc: "Defence failure surge" },
];
