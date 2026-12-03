"use client";
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useStore } from "@/lib/store";
import type { EventsResponse } from "@/lib/types";
import TopBar from "./TopBar";
import LayersPanel from "./LayersPanel";
import StatsPanel from "./StatsPanel";
import Dock from "./Dock";
import Swipe from "./Swipe";

const Globe = dynamic(() => import("./Globe"), { ssr: false });

export default function FloodApp() {
  const loading = useStore((s) => s.loading);
  const loadError = useStore((s) => s.loadError);
  const toast = useStore((s) => s.toast);
  const dockOpen = useStore((s) => s.panels.bottom);
  const [hover, setHover] = useState<{ x: number; y: number; html: string } | null>(null);

  useEffect(() => {
    fetch("/api/events")
      .then((r) => { if (!r.ok) throw new Error(`API ${r.status}`); return r.json() as Promise<EventsResponse>; })
      .then((d) => useStore.getState().set({ events: d.events, sources: d.sources, loading: false }))
      .catch((e: Error) => useStore.getState().set({ loading: false, loadError: `Could not load flood events: ${e.message}` }));
  }, []);

  return (
    <div className={`app ${dockOpen ? "" : "dock-closed"}`}>
      <Globe onHover={setHover} />
      <div className="vignette" />
      <TopBar />
      <LayersPanel />
      <StatsPanel />
      <Dock />
      <Swipe />
      {hover && <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }} dangerouslySetInnerHTML={{ __html: hover.html }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
      {loadError && <div className="toast" role="alert" style={{ borderColor: "rgba(255,59,92,.6)", color: "#fecdd3" }}>{loadError}</div>}
      {loading && (
        <div className="loading"><div><div className="ring" /><div>Loading the flood archive…</div></div></div>
      )}
    </div>
  );
}
