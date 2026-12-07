"use client";
// Sources tab: only what the app has. Each source with the years it actually covers
// (from the loaded floods) and how many records it gave, then the map layers we ship,
// then the services fetched live while you use the app.
import { useMemo } from "react";
import { useStore } from "@/lib/store";
import type { FloodEvent, SourceId, SourceStatus } from "@/lib/types";

/** What each flood source adds, in a line. */
const ROLE: Partial<Record<SourceId, string>> = {
  emdat: "Deaths, people affected and damage for every flood that met EM-DAT's criteria",
  dfo: "Large floods from news, government and satellite reports, with the area affected",
  desinventar: "Local losses from national databases, including small floods",
  delta: "National loss and damage records",
  gfd: "Flood footprints mapped from MODIS satellite images",
  gfm: "Flood extents mapped from Sentinel-1 radar (sees through cloud)",
};
const EXTENT: SourceId[] = ["gfd", "gfm"];

const LAYERS = [
  { name: "River basins", by: "HydroBASINS, WWF / HydroSHEDS", what: "The 1,341 basins of the flat map", licence: "Free with attribution" },
  { name: "Districts and provinces", by: "GADM 4.1 · FAO GAUL", what: "Place floods recorded by admin unit", licence: "Non-commercial" },
  { name: "Countries, coast, rivers", by: "Natural Earth", what: "Country outlines, the coastline and major rivers", licence: "Public domain" },
  { name: "Towns", by: "GeoNames", what: "Settlements named in the 3D replay", licence: "CC BY 4.0" },
];

const LIVE = [
  { name: "Esri World Imagery", what: "Satellite basemap in the 3D replay", when: "Replay" },
  { name: "Sentinel-2 cloudless 2020 (EOX)", what: "Alternative 10 m basemap", when: "Replay, when picked" },
  { name: "NASA GIBS (MODIS)", what: "Satellite image of the flood's own day, and the before/after swipe", when: "Replay" },
  { name: "AWS Terrain Tiles", what: "Relief under the replay water (Cesium World Terrain with an ion token)", when: "Replay" },
  { name: "CARTO labels", what: "Place names on the world map", when: "When turned on" },
  { name: "IWMI data bucket", what: "This app's flood files and each flood's satellite footprint, one at a time", when: "On demand" },
];

const span = (a: number, b: number) => (a === b ? `${a}` : `${a}–${b}`);

export default function SourcesTab() {
  const sources = useStore((s) => s.sources);
  const events = useStore((s) => s.events);

  // years each source really covers in the loaded floods
  const years = useMemo(() => {
    const m = new Map<SourceId, [number, number]>();
    for (const e of events as FloodEvent[])
      for (const w of e.sources) {
        const y = w.year ?? e.year, r = m.get(w.source);
        if (!r) m.set(w.source, [y, y]);
        else { if (y < r[0]) r[0] = y; if (y > r[1]) r[1] = y; }
      }
    return m;
  }, [events]);

  const have = sources.filter((s) => s.count > 0 && s.id !== "sample");
  const sample = sources.find((s) => s.id === "sample" && s.count > 0);
  const records = have.filter((s) => !EXTENT.includes(s.id));
  const extents = have.filter((s) => EXTENT.includes(s.id));
  const all = events.length ? span(Math.min(...events.map((e) => e.year)), Math.max(...events.map((e) => e.year))) : "";

  return (
    <>
      <div className="card">
        <div className="eyebrow">In the app</div>
        <div className="inv-big"><b className="mono">{events.length.toLocaleString("en")}</b><span>floods · {all}</span></div>
        <p className="note" style={{ marginTop: 0 }}>
          {sample
            ? "Sample data: no real source is loaded yet. Figures are approximate and partly synthetic."
            : `From ${have.length} sources. Records of the same flood are merged into one event, keeping every source.`}
        </p>
      </div>

      {records.length > 0 && (
        <div className="card">
          <div className="label">Flood records</div>
          {records.map((s) => <Row key={s.id} s={s} years={years.get(s.id)} unit="records" />)}
        </div>
      )}

      {extents.length > 0 && (
        <div className="card">
          <div className="label">Satellite flood maps <em>3D replay</em></div>
          {extents.map((s) => <Row key={s.id} s={s} years={years.get(s.id)} unit="floods mapped" />)}
        </div>
      )}

      <div className="card">
        <div className="label">Map layers</div>
        {LAYERS.map((l) => (
          <div key={l.name} className="src">
            <div className="n"><span>{l.name}</span><span className="mute" style={{ fontSize: 11, fontWeight: 400 }}>{l.licence}</span></div>
            <p>{l.what}. <span className="mute">{l.by}</span></p>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="label">Live <em>fetched as you use the app</em></div>
        {LIVE.map((l) => (
          <div key={l.name} className="src">
            <div className="n"><span>{l.name}</span><span className="badge live">{l.when.toUpperCase()}</span></div>
            <p>{l.what}</p>
          </div>
        ))}
      </div>
    </>
  );
}

function Row({ s, years, unit }: { s: SourceStatus; years?: [number, number]; unit: string }) {
  return (
    <div className="src">
      <div className="n">
        <span>{s.url ? <a href={s.url} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{s.name}</a> : s.name}</span>
        <span className="mono" style={{ fontSize: 12, color: "var(--accent)" }}>{years ? span(years[0], years[1]) : ""}</span>
      </div>
      <p>{ROLE[s.id] ?? s.coverage}</p>
      <p className="mono" style={{ fontSize: 10.5 }}>{s.count.toLocaleString("en")} {unit} · {s.licence}</p>
    </div>
  );
}
