"use client";
import { useCallback, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { useStore } from "@/lib/store";
import type { EventsResponse } from "@/lib/types";
import TopBar from "./TopBar";
import LayersPanel from "./LayersPanel";
import StatsPanel from "./StatsPanel";
import Dock from "./Dock";
import Swipe from "./Swipe";
import MapLegend from "./MapLegend";

const Globe = dynamic(() => import("./Globe"), { ssr: false });

export default function FloodApp() {
  const loading = useStore((s) => s.loading);
  const loadError = useStore((s) => s.loadError);
  const toast = useStore((s) => s.toast);
  const panels = useStore((s) => s.panels);
  const view = useStore((s) => s.view);
  // the map tooltip is updated straight in the DOM: as React state it re-rendered every panel on each mouse move
  const tip = useRef<HTMLDivElement>(null);
  const setHover = useCallback((h: { x: number; y: number; html: string } | null) => {
    const el = tip.current;
    if (!el) return;
    if (!h) { el.style.display = "none"; return; }
    el.style.left = `${h.x + 14}px`;
    el.style.top = `${h.y + 14}px`;
    if (el.dataset.html !== h.html) { el.innerHTML = h.html; el.dataset.html = h.html; } // built with escaped text by the controller
    el.style.display = "block";
  }, []);

  useEffect(() => {
    fetch("/api/events")
      .then((r) => { if (!r.ok) throw new Error(`API ${r.status}`); return r.json() as Promise<EventsResponse>; })
      .then((d) => useStore.getState().set({ events: d.events, sources: d.sources, loading: false }))
      .catch((e: Error) => useStore.getState().set({ loading: false, loadError: `Could not load flood events: ${e.message}` }));
  }, []);

  return (
    <div className={`app ${view === "flat" ? "light" : "dark"} ${panels.bottom ? "" : "dock-closed"} ${panels.right ? "" : "right-closed"}`}>
      <Globe onHover={setHover} />
      <div className="vignette" />
      <TopBar />
      <LayersPanel />
      <StatsPanel />
      <Dock />
      <button
        className="glass recenter"
        title="Re-centre the globe"
        aria-label="Re-centre the globe"
        onClick={() => useStore.setState((s) => ({ recenterSeq: s.recenterSeq + 1 }))}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="7" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      </button>
      <MapLegend />
      <Swipe />
      <div ref={tip} className="tooltip" style={{ display: "none" }} />
      {toast && <div className="toast" role="status">{toast}</div>}
      {loadError && <div className="toast" role="alert" style={{ borderColor: "rgba(255,59,92,.6)", color: "var(--t-pink)" }}>{loadError}</div>}
      {loading && (
        <div className="loading"><div><div className="ring" /><div>Loading the flood archive…</div></div></div>
      )}
    </div>
  );
}
