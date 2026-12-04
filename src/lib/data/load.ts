import { ADAPTERS } from "./adapters";
import { attachLandmarks, mergeEvents } from "./merge";
import { ensureAll } from "./remote";
import type { EventsResponse, FloodEvent, SourceStatus } from "../types";

/** The derived files the loaders read; in production they come from the data bucket. */
const EVENT_FILES = ["emdat_floods.json", "dfo_floods.json", "desinventar_floods.json", "gfd_events.json"];

export async function loadAll(opts: { yearMin?: number; yearMax?: number; sample?: "auto" | "on" | "off" } = {}): Promise<EventsResponse> {
  await ensureAll(EVENT_FILES);
  const real = ADAPTERS.filter((a) => a.id !== "sample");
  const sources: SourceStatus[] = [];
  const events: FloodEvent[] = [];
  await Promise.all(real.map(async (a) => {
    const configured = a.isConfigured();
    let count = 0, status = configured ? "Ready" : `Not configured. ${a.setupHint}`;
    if (configured) {
      try {
        const rows = await a.load(opts);
        events.push(...rows);
        count = rows.length;
        status = a.kind === "model" || (a.kind === "observed-extent" && a.id === "gfm") ? "Connected (feeds the 3D replay)" : `Loaded ${count.toLocaleString("en")} records`;
      } catch (e) {
        status = `Error: ${(e as Error).message}`;
      }
    }
    sources.push({ id: a.id, name: a.name, kind: a.kind, coverage: a.coverage, licence: a.licence, url: a.url, configured, status, count });
  }));

  const env = process.env.INCLUDE_SAMPLE;
  const mode = opts.sample ?? (env === "0" ? "off" : env === "1" ? "on" : "auto");
  const useSample = mode === "on" || (mode === "auto" && events.length === 0);
  const sa = ADAPTERS.find((a) => a.id === "sample")!;
  let sampleCount = 0, landmarks: FloodEvent[] = [];
  if (useSample) { const rows = await sa.load(opts); events.push(...rows); sampleCount = rows.length; }
  // with real data, still bring in the landmark floods: they carry the curated 3D replays
  else landmarks = (await sa.load(opts)).filter((e) => e.landmark);
  sources.push({
    id: "sample", name: sa.name, kind: sa.kind, coverage: sa.coverage, licence: sa.licence, url: "",
    configured: true, count: sampleCount,
    status: useSample ? `In use: ${sampleCount.toLocaleString("en")} SAMPLE events (not real records)` : "Off: only its landmark replay scenes are used, matched to real records",
  });

  const order = ADAPTERS.map((a) => a.id);
  sources.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const merged = mergeEvents(events);
  return { events: landmarks.length ? attachLandmarks(merged, landmarks) : merged, sources, generatedAt: new Date().toISOString() };
}
