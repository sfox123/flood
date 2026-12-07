"use client";
// Legend on the world map: white-to-navy steps under the flat basin map, the cell ramp
// beside the globe. Also holds the flat / globe switch.
import { useStore } from "@/lib/store";
import { METRICS } from "@/lib/constants";
import { BLUES } from "@/lib/cesium/basinLayer";
import { CELL_RAMP } from "@/lib/cesium/hex";

export default function MapLegend() {
  const mode = useStore((s) => s.mode);
  const view = useStore((s) => s.view);
  const metric = useStore((s) => s.metric);
  const set = useStore((s) => s.set);
  if (mode !== "world") return null;
  const name = METRICS[metric].label;
  return (
    <>
      {view === "flat" ? (
        <div className="glass map-legend flat" title={`${name}, by river basin`}>
          <div className="steps">{BLUES.map((c) => <i key={c} style={{ background: c }} />)}</div>
          <div className="ends"><span>Low</span><span className="m">{name}</span><span>Severe</span></div>
        </div>
      ) : (
        <div className="glass map-legend globe" title={`${name}, by hexagon cell`}>
          <span>high</span>
          <div className="bar" style={{ background: `linear-gradient(to top, ${CELL_RAMP.join(",")})` }} />
          <span>low</span>
        </div>
      )}
      <div className="glass view-switch" role="group" aria-label="Map view">
        <button aria-pressed={view === "flat"} title="Flat map of river basins" onClick={() => set({ view: "flat" })}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" /><path d="M9 4v14M15 6v14" /></svg>
          Flat
        </button>
        <button aria-pressed={view === "globe"} title="3D globe of hexagon cells" onClick={() => set({ view: "globe" })}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" /></svg>
          Globe
        </button>
      </div>
    </>
  );
}
