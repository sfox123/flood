import { create } from "zustand";
import type { CauseId, FloodEvent, Metric, SourceStatus } from "./types";
import { CAUSE_IDS, YEAR_MAX, YEAR_MIN, type BasemapId } from "./constants";
import type { Hydro } from "./replay";
import type { VizStyle } from "./cesium/hotspots";
import type { MapView } from "./cesium/basinLayer";

export type Mode = "world" | "event";
export type Tab = "dossier" | "analytics" | "sources";

export interface ReplayState {
  eventId: string;
  ready: boolean;
  status: string;
  days: number;
  maxRise: number;
  rise: number;
  areaKm2: number;
  peakAreaKm2: number;
  towns: { name: string; pop: number; margin: number }[];
  hydro: Hydro | null;
  curated: boolean;
  /** The satellite footprint the water is clipped to; null = simulated mask. */
  observed: { source: "gfd" | "gfm"; credit: string; km2: number | null; scenes: number | null; dates: [string, string] | null; sceneDates: string[] | null; partial: boolean } | null;
}

interface State {
  events: FloodEvent[];
  sources: SourceStatus[];
  loading: boolean;
  loadError: string | null;

  mode: Mode;
  yearRange: [number, number];
  causes: CauseId[];
  metric: Metric;
  includeDetected: boolean;
  /** Country picked in the top bar (ISO3, or the name when a record has none); null = the world. */
  country: string | null;

  basemap: BasemapId;
  labels: boolean;
  ionToken: string;
  exag: number;
  layers: { hex: boolean; pins: boolean; water: boolean; extent: boolean; clip: boolean; depth: boolean; towns: boolean };
  viz: VizStyle;
  /** World map: flat light basin map, or the dark globe of cells. The panels follow (light / dark). */
  view: MapView;
  /** Bumped by the re-centre button; the globe flies home when it changes. */
  recenterSeq: number;

  /** The clicked hotspot cell or basin ("b:<index>") and its floods. */
  selectedHex: { cell: string; ids: string[]; label?: string } | null;
  selectedId: string | null;
  tab: Tab;
  panels: { left: boolean; right: boolean; bottom: boolean };

  sweeping: boolean;
  day: number;
  playing: boolean;
  speed: number;
  scenario: number;
  compare: boolean;
  split: number;
  replay: ReplayState | null;

  toast: string | null;

  set: (p: Partial<State>) => void;
  setLayer: (k: keyof State["layers"], v: boolean) => void;
  togglePanel: (k: keyof State["panels"]) => void;
  toggleCause: (c: CauseId) => void;
  selectEvent: (id: string | null) => void;
  openReplay: (id: string) => void;
  closeReplay: () => void;
  showToast: (msg: string) => void;
}

export const useStore = create<State>((set, get) => ({
  events: [],
  sources: [],
  loading: true,
  loadError: null,

  mode: "world",
  yearRange: [YEAR_MIN, YEAR_MAX],
  causes: [...CAUSE_IDS],
  metric: "count",
  includeDetected: true,
  country: null,

  basemap: "esri",
  labels: false,
  ionToken: "",
  exag: 1.5,
  layers: { hex: true, pins: true, water: true, extent: false, clip: true, depth: false, towns: true },
  viz: "cells",
  view: "flat",
  recenterSeq: 0,

  selectedHex: null,
  selectedId: null,
  tab: "dossier",
  panels: { left: true, right: true, bottom: true },

  sweeping: false,
  day: 0,
  playing: false,
  speed: 1,
  scenario: 0,
  compare: false,
  split: 0.5,
  replay: null,

  toast: null,

  set: (p) => set(p),
  setLayer: (k, v) => set({ layers: { ...get().layers, [k]: v } }),
  togglePanel: (k) => set({ panels: { ...get().panels, [k]: !get().panels[k] } }),
  toggleCause: (c) => {
    const cur = get().causes;
    set({ causes: cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c] });
  },
  selectEvent: (id) => set({ selectedId: id, tab: "dossier", panels: { ...get().panels, right: true } }),
  openReplay: (id) => set({ mode: "event", selectedId: id, day: 0, playing: false, scenario: 0, compare: false, replay: null, sweeping: false, tab: "dossier" }),
  closeReplay: () => set({ mode: "world", replay: null, playing: false, compare: false }),
  showToast: (msg) => {
    set({ toast: msg });
    setTimeout(() => { if (get().toast === msg) set({ toast: null }); }, 5000);
  },
}));

/** The key the country picker uses for an event. */
export const countryKey = (e: FloodEvent) => e.iso3 || e.country;

/** Events that pass the current filters. */
export function filterEvents(events: FloodEvent[], yearRange: [number, number], causes: CauseId[], includeDetected: boolean, country: string | null = null) {
  const cs = new Set(causes);
  return events.filter((e) => e.year >= yearRange[0] && e.year <= yearRange[1] && cs.has(e.cause) && (includeDetected || !e.detectedOnly) && (!country || countryKey(e) === country));
}

/** Countries with at least one flood: key, display name (the most common spelling), count. */
export function countryList(events: FloodEvent[]) {
  const m = new Map<string, { names: Map<string, number>; n: number }>();
  for (const e of events) {
    const k = countryKey(e);
    if (!k) continue;
    let c = m.get(k);
    if (!c) m.set(k, (c = { names: new Map(), n: 0 }));
    c.n++;
    c.names.set(e.country, (c.names.get(e.country) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([key, c]) => ({ key, name: [...c.names.entries()].sort((a, b) => b[1] - a[1])[0][0] || key, n: c.n }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
