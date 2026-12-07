"use client";
// Mounts the Cesium viewer and keeps it in sync with the store.
import { useEffect, useRef } from "react";
import { loadCesium } from "@/lib/cesium/loader";
import { GlobeController } from "@/lib/cesium/controller";
import { CURATED, autoScene, type SceneConfig } from "@/lib/cesium/scenes";
import { countryKey, filterEvents, useStore } from "@/lib/store";
import { SCENARIOS } from "@/lib/constants";
import { addDays, riseAt, type Hydro } from "@/lib/replay";
import { fetchFootprint, footprintId, sceneRect, type Footprint } from "@/lib/footprint";

export default function Globe({ onHover }: { onHover: (h: { x: number; y: number; html: string } | null) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const ctl = useRef<GlobeController | null>(null);

  // ---- create the viewer once
  useEffect(() => {
    let disposed = false, unsub = () => {};
    const st = useStore.getState;
    loadCesium()
      .then((C) => {
        if (disposed || !el.current) return;
        const token = process.env.NEXT_PUBLIC_CESIUM_ION_TOKEN || safeLocal("iwmiIonToken") || "";
        if (token) st().set({ ionToken: token });
        const savedView = safeLocal("iwmiView");
        if (savedView === "flat" || savedView === "globe") st().set({ view: savedView });
        const c = new GlobeController(C, el.current, {
          onPickHex: (cell, ids, label) => st().set({ selectedHex: { cell, ids, label }, selectedId: null, tab: "dossier", panels: { ...st().panels, right: true } }),
          onPickEvent: (id) => st().selectEvent(id),
          onPickNothing: () => { if (st().mode === "world") st().set({ selectedHex: null }); },
          onHover,
          onStatus: (m) => st().showToast(m),
          safeArea,
        }, token);
        ctl.current = c;
        Object.assign(window, { iwmi: c, iwmiStore: useStore }); // handy for debugging in the console
        syncAll(c);
        // the map draws on demand: any state change (filters, selection, view…) wakes it for a moment
        unsub = useStore.subscribe(() => c.wake());

        // animation loop: water surface + replay clock
        let last = performance.now(), lastUi = 0;
        c.viewer.scene.preRender.addEventListener(() => {
          const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000);
          last = now;
          c.tick(now / 1000);
          const s = st();
          if (s.mode === "event" && s.replay?.ready && s.playing) {
            let day = s.day + (dt * s.replay.days * s.speed) / 18;
            let playing = true;
            if (day >= s.replay.days) { day = s.replay.days; playing = false; }
            if (now - lastUi > 80 || !playing) { lastUi = now; s.set({ day, playing }); }
            else useStore.setState({ day }); // cheap path; panels read day throttled
          }
        });
      })
      .catch((e: Error) => useStore.getState().set({ loadError: e.message }));
    return () => {
      disposed = true;
      unsub();
      ctl.current?.destroy();
      ctl.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- store -> globe subscriptions
  useEffect(() => {
    const unsub = useStore.subscribe((s, p) => {
      const c = ctl.current;
      if (!c) return;
      if (s.events !== p.events || s.yearRange !== p.yearRange || s.causes !== p.causes || s.metric !== p.metric || s.includeDetected !== p.includeDetected || s.country !== p.country || s.selectedHex?.cell !== p.selectedHex?.cell)
        c.setData(filterEvents(s.events, s.yearRange, s.causes, s.includeDetected, s.country), s.metric, s.selectedHex?.cell ?? null);
      if (s.viz !== p.viz) c.setVizStyle(s.viz);
      if (s.view !== p.view) {
        safeSetLocal("iwmiView", s.view);
        if (s.selectedHex) useStore.setState({ selectedHex: null }); // basins and cells don't carry over
        void c.setMapView(s.view);
      }
      if (s.country !== p.country && s.mode === "world") {
        const box = s.country ? countryBox(s.events.filter((e) => countryKey(e) === s.country)) : null;
        if (box) c.flyToBox(box); else c.flyHome(1.4);
      }
      if (s.recenterSeq !== p.recenterSeq) c.recenter();
      if (s.layers.hex !== p.layers.hex || s.layers.pins !== p.layers.pins) c.setLayerVisibility({ hex: s.layers.hex, pins: s.layers.pins });
      if (s.basemap !== p.basemap || (s.basemap === "gibs" && s.selectedId !== p.selectedId)) c.setBasemap(s.basemap, eventDate(s.selectedId));
      if (s.labels !== p.labels) c.setLabels(s.labels);
      if (s.exag !== p.exag) c.setExaggeration(s.exag);
      if (s.ionToken !== p.ionToken) void c.setTerrain(s.ionToken).then((ok) => { if (ok && s.ionToken) safeSetLocal("iwmiIonToken", s.ionToken); });
      if (s.mode !== p.mode || (s.mode === "event" && s.selectedId !== p.selectedId && p.mode === "event")) onModeChange(c, s.mode, s.selectedId);
      if (s.selectedId !== p.selectedId) c.setSelectedEvent(s.selectedId);
      if (s.selectedId !== p.selectedId && s.mode === "world" && s.selectedId) {
        const e = s.events.find((x) => x.id === s.selectedId);
        if (e) c.flyToEvent(e);
      }
      const r = c.replay;
      if (r) {
        if (s.layers.water !== p.layers.water) r.setVisible(s.layers.water);
        if (s.layers.clip !== p.layers.clip) { r.setClip(s.layers.clip); pushStats(); }
        if (s.layers.extent !== p.layers.extent) r.setExtentVisible(s.layers.extent);
        if (s.layers.depth !== p.layers.depth) r.setDepthColors(s.layers.depth);
        if (s.layers.towns !== p.layers.towns) r.setTownsVisible(s.layers.towns);
        if (s.replay?.ready && (s.day !== p.day || s.scenario !== p.scenario || s.replay !== p.replay && !p.replay?.ready)) applyDay();
      }
      if (s.compare !== p.compare || s.split !== p.split || (s.compare && Math.floor(s.day) !== Math.floor(p.day))) {
        const e = s.events.find((x) => x.id === s.selectedId);
        c.setCompare(s.compare && s.mode === "event", e ? addDays(e.start, s.day) : null, s.split);
      }
    });
    return unsub;
  }, []);

  return <div id="globe" ref={el} />;
}

// ---------------------------------------------------------------- helpers
function safeLocal(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSetLocal(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
function eventDate(id: string | null) {
  const e = id ? useStore.getState().events.find((x) => x.id === id) : null;
  return e?.start ?? null;
}

/** Screen area covered by the top bar, side panels and timeline dock. */
function safeArea() {
  const W = window.innerWidth, H = window.innerHeight;
  const rect = (sel: string) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  };
  const top = rect(".top"), dock = rect(".dock");
  const left = rect(".panel.left:not(.closed)"), right = rect(".panel.right:not(.closed)");
  const narrow = W <= 860; // panels stack above the dock on small screens
  return {
    top: top ? top.bottom : 0,
    bottom: dock ? H - dock.top : 0,
    left: left && !narrow ? left.right : 0,
    right: right && !narrow ? W - right.left : 0,
  };
}

/** A country's extent from its floods' positions (5th-95th percentile, so an overseas territory doesn't stretch it). */
function countryBox(evs: { lon: number; lat: number }[]) {
  if (!evs.length) return null;
  const q = (a: number[], t: number) => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * t)))];
  const xs = evs.map((e) => e.lon).sort((a, b) => a - b), ys = evs.map((e) => e.lat).sort((a, b) => a - b);
  const lo = evs.length > 20 ? 0.05 : 0, hi = 1 - lo;
  return { w: q(xs, lo), e: q(xs, hi), s: q(ys, lo), n: q(ys, hi) };
}

function syncAll(c: GlobeController) {
  const s = useStore.getState();
  c.setVizStyle(s.viz);
  void c.setMapView(s.view, false);
  c.setData(filterEvents(s.events, s.yearRange, s.causes, s.includeDetected, s.country), s.metric, s.selectedHex?.cell ?? null);
  c.setLayerVisibility({ hex: s.layers.hex, pins: s.layers.pins });
  c.setExaggeration(s.exag);
  if (s.basemap !== "esri") c.setBasemap(s.basemap, eventDate(s.selectedId));
  if (s.labels) c.setLabels(true);
  c.setSelectedEvent(s.selectedId);
  if (s.mode === "event") onModeChange(c, "event", s.selectedId);
}

let replayToken = 0;

async function onModeChange(c: GlobeController, mode: "world" | "event", id: string | null) {
  const token = ++replayToken;
  const set = useStore.getState().set;
  if (mode === "world" || !id) {
    c.setCompare(false, null);
    void c.enterWorld();
    return;
  }
  const s = useStore.getState();
  const e = s.events.find((x) => x.id === id);
  if (!e) return;
  c.setWorldMode(false);
  const curated = CURATED[e.id];
  const cfg = curated ?? autoScene(e.lat, e.lon, e.areaKm2, e.affected, e.durationDays);
  set({ replay: { eventId: e.id, ready: false, status: "Sampling terrain and building the water surface…", days: cfg.days, maxRise: cfg.maxRise, rise: 0, areaKm2: 0, peakAreaKm2: 0, towns: [], hydro: null, curated: !!curated, observed: null }, day: 0 });

  // the river level (GloFAS when fetched) and the satellite footprint (GFD / GFM), in parallel
  const fpId = curated ? null : footprintId(e);
  const [hydro, footprint] = await Promise.all([
    fetch(`/api/hydrograph/${encodeURIComponent(e.id)}`).then((r) => r.json() as Promise<Hydro>).catch(() => null),
    fpId ? fetchFootprint(fpId).catch(() => null) : Promise.resolve(null as Footprint | null),
  ]);
  let partial = false;
  if (footprint) ({ rect: cfg.rect, partial } = sceneRect(footprint));
  // automatic scenes have no hand-entered towns: use the largest GeoNames places in the scene
  if (!curated && !cfg.towns.length) {
    const { w, s: so, e: ea, n } = cfg.rect;
    try {
      const r = (await fetch(`/api/places?w=${w}&s=${so}&e=${ea}&n=${n}&limit=8`).then((res) => res.json())) as { places?: SceneConfig["towns"] };
      cfg.towns = r.places ?? [];
    } catch { /* no places file: replay runs without towns */ }
  }
  if (token !== replayToken) return;
  const glofasRise = hydro?.source === "glofas" && hydro.level?.length ? Math.max(...hydro.level) : null;

  try {
    const r = await c.startReplay(cfg, s.exag, glofasRise ?? cfg.maxRise, footprint);
    if (token !== replayToken) return;
    // without a measured river level, an observed footprint sets the peak: the rise that fills it
    const peakRise = glofasRise ?? r.observedRise() ?? cfg.maxRise;
    const observed = footprint && r.observed
      ? { source: footprint.source, credit: footprint.credit, km2: footprint.km2, scenes: footprint.scenes, dates: footprint.dates, sceneDates: footprint.sceneDates, partial }
      : null;
    const L = useStore.getState().layers;
    r.setVisible(L.water); r.setClip(L.clip); r.setExtentVisible(L.extent); r.setDepthColors(L.depth); r.setTownsVisible(L.towns);
    const peakAreaKm2 = r.areaAt(peakRise);
    set({ replay: { ...useStore.getState().replay!, ready: true, status: "", maxRise: peakRise, peakAreaKm2, hydro, observed }, day: cfg.days * 0.05, playing: true });
    applyDay();
  } catch (err) {
    if (token !== replayToken) return;
    set({ replay: { ...useStore.getState().replay!, status: `Could not build the replay: ${(err as Error).message}. The terrain tiles may be unreachable.` } });
  }
}

let lastStats = 0;
function applyDay() {
  const s = useStore.getState();
  const c = (window as unknown as { iwmi?: GlobeController }).iwmi;
  const r = c?.replay;
  if (!r || !s.replay) return;
  const rise = riseAt(s.day, s.replay.days, s.replay.maxRise, SCENARIOS[s.scenario].mult, s.replay.hydro);
  r.setRise(rise);
  const now = performance.now();
  if (now - lastStats > 90 || !s.playing) { lastStats = now; pushStats(rise); }
}

function pushStats(rise?: number) {
  const s = useStore.getState();
  const c = (window as unknown as { iwmi?: GlobeController }).iwmi;
  const r = c?.replay;
  if (!r || !s.replay) return;
  const st = r.stats();
  useStore.setState({ replay: { ...s.replay, rise: rise ?? s.replay.rise, areaKm2: st.areaKm2, towns: st.wetTowns } });
}
