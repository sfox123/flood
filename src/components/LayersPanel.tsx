"use client";
import { useState } from "react";
import { useStore } from "@/lib/store";
import { useShallow } from "zustand/react/shallow";
import { BASEMAPS, CAUSES, CAUSE_IDS, METRICS, SCENARIOS, type BasemapId } from "@/lib/constants";
import type { Metric } from "@/lib/types";
import type { VizStyle } from "@/lib/cesium/hotspots";

const STYLES: { id: VizStyle; label: string; note: string }[] = [
  { id: "cells", label: "Cells", note: "Flat hexagon mosaic" },
  { id: "beams", label: "Light beams", note: "Pillars over a heat glow" },
  { id: "glow", label: "Heat glow", note: "Flat density surface" },
  { id: "dots", label: "Pulse dots", note: "Glowing markers" },
  { id: "hex", label: "Columns", note: "Extruded hexagons" },
];

export default function LayersPanel() {
  const s = useStore(useShallow((s) => ({ basemap: s.basemap, causes: s.causes, compare: s.compare, events: s.events, exag: s.exag, includeDetected: s.includeDetected, ionToken: s.ionToken, labels: s.labels, layers: s.layers, metric: s.metric, mode: s.mode, panels: s.panels, replay: s.replay, scenario: s.scenario, selectedId: s.selectedId, set: s.set, setLayer: s.setLayer, toggleCause: s.toggleCause, togglePanel: s.togglePanel, view: s.view, viz: s.viz })));
  const [tok, setTok] = useState("");
  const open = s.panels.left;
  const ev = s.events.find((e) => e.id === s.selectedId);

  return (
    <>
      {!open && <button className="glass reopen l" onClick={() => s.togglePanel("left")}>☰ Layers</button>}
      <aside className={`glass panel left ${open ? "" : "closed"}`} aria-label="Layers and filters">
        <div className="head">
          <h2>{s.mode === "world" ? "Layers & filters" : "Replay controls"}</h2>
          <button className="collapse" aria-label="Collapse panel" onClick={() => s.togglePanel("left")}>‹</button>
        </div>
        <div className="body">
          {s.mode === "event" && (
            <>
              <div className="sec">
                <div className="label">Climate stress test <em>×{SCENARIOS[s.scenario].mult.toFixed(2)}</em></div>
                <div className="grid2">
                  {SCENARIOS.map((sc, i) => (
                    <button key={sc.label} className="opt" aria-pressed={s.scenario === i} onClick={() => s.set({ scenario: i })} title={sc.desc}>{sc.label}</button>
                  ))}
                </div>
              </div>
              <div className="sec">
                <div className="label">Water</div>
                <Toggle label="3D flood water" checked={s.layers.water} onChange={(v) => s.setLayer("water", v)} />
                <Toggle label={s.replay?.observed ? "Clip to satellite extent" : "Clip to simulated extent"} checked={s.layers.clip} onChange={(v) => s.setLayer("clip", v)} />
                <Toggle label={<><i className="sw" style={{ background: "#a855f7" }} />{s.replay?.observed ? `Observed max extent (${s.replay.observed.source === "gfm" ? "Sentinel-1" : "MODIS"})` : "Simulated max extent"}</>} checked={s.layers.extent} onChange={(v) => s.setLayer("extent", v)} />
                <Toggle label="Colour by depth" checked={s.layers.depth} onChange={(v) => s.setLayer("depth", v)} />
                <Toggle label="Settlements" checked={s.layers.towns} onChange={(v) => s.setLayer("towns", v)} />
                {s.layers.depth && (<><div className="legend" style={{ background: "linear-gradient(90deg,#8cf2ff,#009ef2,#2633bf,#8c26a6)", marginTop: 6 }} /><div className="ll"><span>shallow</span><span>deep</span></div></>)}
              </div>
              <div className="sec">
                <div className="label">Before / after swipe</div>
                <Toggle label="MODIS 7-2-1 on the replay day" checked={s.compare} onChange={(v) => s.set({ compare: v })} />
                <p className="note">Right of the line: NASA MODIS false colour for the date on the timeline, where flood water shows dark blue. Available from 2000.{ev && ev.year < 2000 ? " This event is older, so a recent day is shown." : ""}</p>
              </div>
            </>
          )}

          {s.mode === "world" && (
            <div className="sec">
              <div className="label">Map view</div>
              <div className="seg">
                <button aria-pressed={s.view === "flat"} onClick={() => s.set({ view: "flat" })}>Flat map</button>
                <button aria-pressed={s.view === "globe"} onClick={() => s.set({ view: "globe" })}>Globe</button>
              </div>
              <p className="note">{s.view === "flat" ? "River basins (HydroBASINS) shaded by the measure below." : "Floods grouped into hexagon cells on a 3D globe."}</p>
            </div>
          )}

          {s.mode === "event" && (<>
          <div className="sec">
            <div className="label">Satellite basemap</div>
            <div className="choice">
              {(Object.keys(BASEMAPS) as BasemapId[]).map((id) => (
                <button key={id} className="opt" aria-pressed={s.basemap === id} onClick={() => s.set({ basemap: id })}>
                  {BASEMAPS[id].label}<small>{BASEMAPS[id].note}</small>
                </button>
              ))}
            </div>
            <Toggle label="Borders & place names" checked={s.labels} onChange={(v) => s.set({ labels: v })} />
          </div>

          <div className="sec">
            <div className="label">Terrain relief <em>×{s.exag}</em></div>
            <div className="seg">
              {[1, 1.5, 3, 5].map((x) => (
                <button key={x} aria-pressed={s.exag === x} onClick={() => s.set({ exag: x })}>{x}×</button>
              ))}
            </div>
            <p className="note">{s.ionToken ? "Cesium World Terrain (ion)." : "Free AWS terrain (~30 m). Add a Cesium ion token for sharper relief."}</p>
            {!s.ionToken && (
              <div className="tok" style={{ marginTop: 6 }}>
                <input className="input" placeholder="Cesium ion token" value={tok} onChange={(e) => setTok(e.target.value)} />
                <button className="btn" onClick={() => tok.trim() && s.set({ ionToken: tok.trim() })}>Use</button>
              </div>
            )}
          </div>
          </>)}

          {s.mode === "world" && (
            <>
              <div className="sec">
                <div className="label">Map layers</div>
                {s.view === "globe" && <Toggle label="Flood cells" checked={s.layers.hex} onChange={(v) => s.setLayer("hex", v)} />}
                <Toggle label="Individual floods (zoomed in)" checked={s.layers.pins} onChange={(v) => s.setLayer("pins", v)} />
                <Toggle label={<><i className="sw" style={{ background: "var(--un)" }} />Include unrecorded floods</>} checked={s.includeDetected} onChange={(v) => s.set({ includeDetected: v })} />
                <Toggle label="Place names" checked={s.labels} onChange={(v) => s.set({ labels: v })} />
              </div>
              {s.view === "globe" && <div className="sec">
                <div className="label">Cell style</div>
                <div className="grid2 styles">
                  {STYLES.map((st) => (
                    <button key={st.id} className={`opt sty ${st.id}`} aria-pressed={s.viz === st.id} onClick={() => s.set({ viz: st.id })}>
                      <i aria-hidden="true" />{st.label}<small>{st.note}</small>
                    </button>
                  ))}
                </div>
              </div>}
              <div className="sec">
                <div className="label">Shade by</div>
                <select value={s.metric} onChange={(e) => s.set({ metric: e.target.value as Metric })}>
                  {(Object.keys(METRICS) as Metric[]).map((m) => <option key={m} value={m}>{METRICS[m].label}</option>)}
                </select>
                <p className="note">{s.metric === "count" ? "Square-root scale" : s.metric === "detected" ? "Square-root scale" : "Log scale"}; the legend is on the map.</p>
              </div>
              <div className="sec">
                <div className="label">Cause</div>
                <div className="pills">
                  {CAUSE_IDS.map((c) => (
                    <button key={c} className="pill" aria-pressed={s.causes.includes(c)} onClick={() => s.toggleCause(c)}>
                      <i style={{ background: CAUSES[c].color }} />{CAUSES[c].name}
                    </button>
                  ))}
                </div>
              </div>
              <p className="note">Drag on the timeline below to pick years. Click a {s.view === "flat" ? "basin" : "cell"} for its floods, or zoom in to see individual events.</p>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: React.ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="row">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
