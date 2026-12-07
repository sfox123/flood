"use client";
import { useEffect, useMemo, useRef } from "react";
import { countryList, filterEvents, useStore } from "@/lib/store";
import { fmt, fmtMoney } from "@/lib/format";
import { IwmiMark } from "./Logo";
import CountryPicker from "./CountryPicker";
import { SCENARIOS } from "@/lib/constants";
import { phaseOf } from "@/lib/replay";

export default function TopBar() {
  const events = useStore((s) => s.events);
  const yearRange = useStore((s) => s.yearRange);
  const causes = useStore((s) => s.causes);
  const includeDetected = useStore((s) => s.includeDetected);
  const country = useStore((s) => s.country);
  const mode = useStore((s) => s.mode);
  const selectedId = useStore((s) => s.selectedId);
  const replay = useStore((s) => s.replay);
  const day = useStore((s) => s.day);
  const scenario = useStore((s) => s.scenario);
  const sources = useStore((s) => s.sources);
  const set = useStore((s) => s.set);
  const openReplay = useStore((s) => s.openReplay);
  const closeReplay = useStore((s) => s.closeReplay);
  const bar = useRef<HTMLElement>(null);

  // the panels sit below the bar: when it wraps onto two lines on a narrower screen, move them down with it
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty("--top", `${Math.ceil(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    return () => { ro.disconnect(); root.style.removeProperty("--top"); };
  }, []);

  const filtered = useMemo(() => filterEvents(events, yearRange, causes, includeDetected, country), [events, yearRange, causes, includeDetected, country]);
  const countries = useMemo(() => countryList(events), [events]);
  const k = useMemo(() => ({
    n: filtered.length,
    deaths: filtered.reduce((a, e) => a + (e.deaths ?? 0), 0),
    affected: filtered.reduce((a, e) => a + (e.affected ?? 0), 0),
    damage: filtered.reduce((a, e) => a + (e.damageUsdM ?? 0), 0),
    unrecorded: filtered.filter((e) => e.detectedOnly).length,
  }), [filtered]);
  const usingSample = sources.some((s) => s.id === "sample" && s.count > 0);
  const ev = events.find((e) => e.id === selectedId);

  const exposed = replay && ev && replay.peakAreaKm2 > 0
    ? (ev.affected ?? replay.peakAreaKm2 * 300) * Math.min(1.2, replay.areaKm2 / replay.peakAreaKm2) * SCENARIOS[scenario].mult
    : 0;

  return (
    <header className="glass top" ref={bar}>
      <div className="brand">
        <IwmiMark />
        <div>
          <b>IWMI</b><i>FLOOD INTELLIGENCE</i>
          <small>International Water Management Institute</small>
        </div>
      </div>
      <div className="modes" role="group" aria-label="View">
        <button aria-pressed={mode === "world"} onClick={() => (mode === "event" ? closeReplay() : set({ selectedHex: null }))}>World archive</button>
        <button aria-pressed={mode === "event"} disabled={!ev && mode !== "event"} title={ev ? "" : "Pick a flood on the map first"} onClick={() => ev && mode !== "event" && openReplay(ev.id)}>3D replay</button>
      </div>
      {mode === "world" && <CountryPicker />}
      {usingSample && <span className="sample-flag" title="No real data source is configured yet. See the Sources tab.">SAMPLE DATA</span>}
      <div className="kpis">
        {mode === "world" ? (
          <>
            <Kpi label={`${country ? (countries.find((c) => c.key === country)?.name ?? country) + " floods" : "Floods"} ${yearRange[0]}–${yearRange[1]}`} value={fmt(k.n)} color="var(--t-cyan)" />
            <Kpi label="Deaths" value={fmt(k.deaths)} color="var(--t-rose)" />
            <Kpi label="People affected" value={fmt(k.affected)} color="var(--t-amber)" />
            <Kpi label="Damage" value={fmtMoney(k.damage)} color="var(--t-amber)" />
            <Kpi label="Unrecorded" value={fmt(k.unrecorded)} color="var(--t-purple)" />
          </>
        ) : (
          <>
            <Kpi label="Water level" value={replay?.ready ? `+${replay.rise.toFixed(1)} m` : "…"} color="var(--t-cyan)" />
            <Kpi label="Inundated" value={replay?.ready ? `${fmt(replay.areaKm2)} km²` : "…"} color="var(--t-rose)" />
            <Kpi label="People exposed (model)" value={replay?.ready ? fmt(exposed) : "…"} color="var(--t-amber)" />
            <Kpi label="Phase" value={replay ? phaseOf(day, replay.days) : "…"} color="var(--t-purple)" />
          </>
        )}
      </div>
    </header>
  );
}

function Kpi({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="kpi">
      <span>{label}</span>
      <b style={{ color }}>{value}</b>
    </div>
  );
}
