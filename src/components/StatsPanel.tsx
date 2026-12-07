"use client";
import { useMemo } from "react";
import { countryList, filterEvents, useStore } from "@/lib/store";
import { useShallow } from "zustand/react/shallow";
import { CAUSES, CAUSE_IDS, MONTHS, SCENARIOS } from "@/lib/constants";
import { fmt, fmtMoney } from "@/lib/format";
import { satelliteCoverage } from "@/lib/replay";
import type { FloodEvent } from "@/lib/types";
import SourcesTab from "./SourcesTab";
import EvidenceCard from "./EvidenceCard";

const title = (e: FloodEvent) => e.name || `${CAUSES[e.cause].name} flood, ${e.country}`;

export default function StatsPanel() {
  const open = useStore((s) => s.panels.right);
  const tab = useStore((s) => s.tab);
  const set = useStore((s) => s.set);
  const toggle = useStore((s) => s.togglePanel);
  return (
    <>
      {!open && <button className="glass reopen r" onClick={() => toggle("right")}>Details ☰</button>}
      <aside className={`glass strong panel right ${open ? "" : "closed"}`} aria-label="Details">
        <div className="head">
          <h2>Intelligence</h2>
          <button className="collapse" aria-label="Collapse panel" onClick={() => toggle("right")}>›</button>
        </div>
        <div className="tabs" role="tablist">
          {(["dossier", "analytics", "sources"] as const).map((t) => (
            <button key={t} role="tab" aria-pressed={tab === t} onClick={() => set({ tab: t })}>{t === "dossier" ? "Dossier" : t === "analytics" ? "Analytics" : "Sources"}</button>
          ))}
        </div>
        <div className="body" style={{ paddingTop: 12 }}>
          {tab === "dossier" ? <Dossier /> : tab === "analytics" ? <Analytics /> : <SourcesTab />}
        </div>
      </aside>
    </>
  );
}

// ---------------------------------------------------------------- dossier
function Dossier() {
  const s = useStore(useShallow((s) => ({ causes: s.causes, country: s.country, events: s.events, includeDetected: s.includeDetected, mode: s.mode, openReplay: s.openReplay, selectEvent: s.selectEvent, selectedHex: s.selectedHex, selectedId: s.selectedId, set: s.set, yearRange: s.yearRange })));
  const byId = useMemo(() => new Map(s.events.map((e) => [e.id, e])), [s.events]);
  const ev = s.selectedId ? byId.get(s.selectedId) : undefined;
  const filtered = useMemo(() => filterEvents(s.events, s.yearRange, s.causes, s.includeDetected, s.country), [s.events, s.yearRange, s.causes, s.includeDetected, s.country]);

  const hexList = s.selectedHex ? s.selectedHex.ids.map((i) => byId.get(i)!).filter(Boolean).sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0) || b.year - a.year) : null;
  const top = useMemo(() => [...filtered].sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0)).slice(0, 8), [filtered]);
  const landmarks = s.events.filter((e) => e.landmark).sort((a, b) => b.year - a.year);

  return (
    <>
      {s.mode === "event" && ev && <ReplayCard ev={ev} />}
      {s.mode === "world" && ev && <EventCard ev={ev} />}
      {ev && ev.provenance === "observed" && <EvidenceCard ev={ev} />}
      {s.mode === "world" && hexList && (
        <div className="card">
          <div className="label">This area: {hexList.length} floods <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => s.set({ selectedHex: null })}>Clear</button></div>
          <EventList list={hexList.slice(0, 40)} current={s.selectedId} onPick={(id) => s.selectEvent(id)} />
          {hexList.length > 40 && <p className="note">Showing the 40 deadliest of {hexList.length}.</p>}
        </div>
      )}
      {s.mode === "world" && !ev && !hexList && s.country && <CountryCard evs={filtered} />}
      {s.mode === "world" && !hexList && (
        <div className="card">
          <div className="label">{s.country ? "Deadliest floods" : "Deadliest in view"}</div>
          <EventList list={top} current={s.selectedId} onPick={(id) => s.selectEvent(id)} />
        </div>
      )}
      <div className="card">
        <div className="label">Landmark floods <em>3D replay</em></div>
        <div className="list">
          {landmarks.map((e) => (
            <button key={e.id} className="item" aria-current={e.id === s.selectedId} onClick={() => s.openReplay(e.id)}>
              <div style={{ minWidth: 0 }}><div className="t">{e.name}</div><div className="s">{e.country} · {e.year}</div></div>
              <span className="go">▶</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

function EventList({ list, current, onPick }: { list: FloodEvent[]; current: string | null; onPick: (id: string) => void }) {
  return (
    <div className="list">
      {list.map((e) => (
        <button key={e.id} className="item" aria-current={e.id === current} onClick={() => onPick(e.id)}>
          <div style={{ minWidth: 0 }}>
            <div className="t">{title(e)}</div>
            <div className="s">{MONTHS[e.month]} {e.year} · {e.deaths != null ? `${fmt(e.deaths)} deaths` : "deaths not reported"}{e.detectedOnly ? " · not in EM-DAT" : ""}</div>
          </div>
          <span className="go" style={{ color: CAUSES[e.cause].color }}>●</span>
        </button>
      ))}
    </div>
  );
}

function ProvBadges({ ev }: { ev: FloodEvent }) {
  return (
    <div className="badges">
      {ev.provenance !== "observed" && <span className="badge sample">{ev.provenance === "synthetic" ? "SYNTHETIC SAMPLE" : "SAMPLE · APPROX. FIGURES"}</span>}
      {ev.detectedOnly && <span className="badge obs" title="No impact database (EM-DAT, DesInventar) has this flood">NOT IN IMPACT DATABASES</span>}
      {ev.sources.filter((x) => x.source !== "sample").map((x, i) => <span key={i} className="badge ok">{x.source.toUpperCase()}</span>)}
    </div>
  );
}

function EventCard({ ev }: { ev: FloodEvent }) {
  const openReplay = useStore((s) => s.openReplay);
  const cov = satelliteCoverage(ev.year, ev.durationDays);
  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
        <div>
          <div className="eyebrow">Flood dossier</div>
          <h3>{title(ev)}</h3>
          <div className="m">{ev.country} · {MONTHS[ev.month]} {ev.year} · {CAUSES[ev.cause].name} · {ev.durationDays} days</div>
        </div>
        <button className="btn primary" onClick={() => openReplay(ev.id)}>3D ▶</button>
      </div>
      <div className="stats3">
        <div className="stat"><span>Deaths</span><b style={{ color: "var(--t-rose)" }}>{fmt(ev.deaths)}</b></div>
        <div className="stat"><span>Affected</span><b>{fmt(ev.affected)}</b></div>
        <div className="stat"><span>Damage</span><b style={{ color: "var(--t-amber)" }}>{fmtMoney(ev.damageUsdM)}</b></div>
      </div>
      <div className="stats3" style={{ borderTop: 0, marginTop: 4, paddingTop: 4 }}>
        <div className="stat"><span>Area</span><b>{ev.areaKm2 ? `${fmt(ev.areaKm2)} km²` : "n/a"}</b></div>
        <div className="stat"><span>Region</span><b style={{ fontSize: 11 }}>{ev.region}</b></div>
        <div className="stat"><span>Seen by</span><b style={{ fontSize: 11, color: cov.color }}>{cov.label.split(" ")[0]}</b></div>
      </div>
      {ev.geo && ev.geo !== "point" && (
        <p className="note">
          Map position: {ev.geo === "extent" ? "centre of the mapped flood area (DFO)." : <>centre of the {ev.geo === "adm2" ? "district(s)" : ev.geo === "adm1" ? "province(s)" : "country"} the record names. The source gives no coordinates.</>}
        </p>
      )}
      {ev.note && <p className="note" style={{ color: "var(--t-amber)" }}>{ev.note}</p>}
      {ev.location && <p className="note" style={{ color: "var(--dim)" }}>{ev.location.length > 220 ? ev.location.slice(0, 220) + "…" : ev.location}</p>}
      <ProvBadges ev={ev} />
    </div>
  );
}

function ReplayCard({ ev }: { ev: FloodEvent }) {
  const replay = useStore((s) => s.replay);
  const scenario = useStore((s) => s.scenario);
  const terrain = useStore((s) => (s.ionToken ? "Cesium World Terrain" : "AWS Terrain Tiles (~30 m)"));
  const glofas = replay?.hydro?.source === "glofas";
  return (
    <>
      <div className="card">
        <div className="eyebrow">3D flood replay</div>
        <h3>{title(ev)}</h3>
        <div className="m">{ev.country} · {MONTHS[ev.month]} {ev.year} · scenario: {SCENARIOS[scenario].label}</div>
        <div className="stats3">
          <div className="stat"><span>Deaths</span><b style={{ color: "var(--t-rose)" }}>{fmt(ev.deaths)}</b></div>
          <div className="stat"><span>Affected</span><b>{fmt(ev.affected)}</b></div>
          <div className="stat"><span>Peak rise</span><b style={{ color: "var(--t-cyan)" }}>{replay ? `${(replay.maxRise * SCENARIOS[scenario].mult).toFixed(1)} m` : "…"}</b></div>
        </div>
        <ProvBadges ev={ev} />
        {replay?.status && <p className="note" style={{ color: "var(--t-amber)" }}>{replay.status}</p>}
      </div>
      {replay && replay.towns.length > 0 && (
        <div className="card">
          <div className="label">Settlements <em>margin to water</em></div>
          {replay.towns.map((t) => (
            <div key={t.name} className={`town ${t.margin > 0 ? "wet" : ""}`}>
              <b>{t.name} · ~{fmt(t.pop)}</b>
              <span>{t.margin > 0 ? `${t.margin.toFixed(1)} m deep` : `${(-t.margin).toFixed(0)} m above`}</span>
            </div>
          ))}
        </div>
      )}
      <div className="card">
        <div className="label">What is real, what is modelled</div>
        <Lineage name="Satellite imagery" kind="real" text="Esri / Sentinel-2 / NASA MODIS tiles, as selected." />
        <Lineage name="Terrain" kind="real" text={terrain} />
        <Lineage name="River surface" kind="model" text="HAND-style proxy computed from the terrain (local valley floor, smoothed)." />
        <Lineage name="Hydrograph" kind={glofas ? "real" : "sim"} text={glofas ? `GloFAS v4 discharge (${replay?.hydro?.station ?? "nearest cell"}).` : `Synthetic unit hydrograph${replay?.observed ? ", its peak set so the water fills the observed extent" : " scaled to the event"}. Run scripts/fetch_glofas.py for real discharge.`} />
        <Lineage name="Flood extent" kind={replay?.observed ? "real" : "sim"} text={extentText(replay?.observed ?? null, !!replay?.ready)} />
        <Lineage name="People exposed" kind="model" text="Recorded affected population scaled by the inundated share of the peak area." />
      </div>
    </>
  );
}

const fmtDay = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function extentText(o: NonNullable<ReturnType<typeof useStore.getState>["replay"]>["observed"], ready: boolean) {
  if (!o) return ready
    ? "Simulated mask (low ground near rivers): no satellite footprint for this flood. GFD covers large floods 2000–2018, Copernicus GFM DFO's floods 2015–2023."
    : "Looking for a satellite footprint…";
  const area = o.km2 != null ? ` ${Math.round(o.km2).toLocaleString("en")} km² flooded.` : "";
  const part = o.partial ? " The footprint is wider than the scene: the replay shows its most flooded part." : "";
  if (o.source === "gfm") {
    const when = o.dates ? (o.dates[0] === o.dates[1] ? ` on ${fmtDay(o.dates[0])}` : `, ${fmtDay(o.dates[0])} to ${fmtDay(o.dates[1])}`) : "";
    const passes = o.scenes != null ? ` from ${o.scenes} Sentinel-1 pass${o.scenes === 1 ? "" : "es"}` : "";
    return `Copernicus GFM: largest flood extent seen${passes}${when} (radar, sees through cloud; passes are days apart, so the true peak may be larger).${area}${part} Credit: Copernicus Emergency Management Service.`;
  }
  return `Global Flood Database: MODIS footprint over the whole flood (1 km cells at least 20% flooded; cloud can hide water).${area}${part} Tellman et al. 2021, CC BY-NC 4.0.`;
}

function Lineage({ name, kind, text }: { name: string; kind: "real" | "model" | "sim"; text: string }) {
  const cls = kind === "real" ? "ok" : kind === "model" ? "" : "sample";
  return (
    <div className="src">
      <div className="n">{name}<span className={`badge ${cls}`}>{kind === "real" ? "DATA" : kind === "model" ? "MODELLED" : "SIMULATED"}</span></div>
      <p>{text}</p>
    </div>
  );
}

/** Country picked in the top bar: its flood record under the current filters. */
function CountryCard({ evs }: { evs: FloodEvent[] }) {
  const s = useStore(useShallow((s) => ({ causes: s.causes, country: s.country, events: s.events, includeDetected: s.includeDetected, set: s.set, yearRange: s.yearRange })));
  const name = useMemo(() => countryList(s.events).find((c) => c.key === s.country)?.name ?? s.country, [s.events, s.country]);
  const st = useMemo(() => {
    const sum = (f: (e: FloodEvent) => number | null | undefined) => evs.reduce((a, e) => a + (f(e) ?? 0), 0);
    const years = evs.map((e) => e.year);
    const byYear = new Map<number, number>();
    evs.forEach((e) => byYear.set(e.year, (byYear.get(e.year) ?? 0) + (e.deaths ?? 0)));
    const worst = [...byYear.entries()].sort((a, b) => b[1] - a[1])[0];
    const cause = CAUSE_IDS.map((c) => ({ c, n: evs.filter((e) => e.cause === c).length })).sort((a, b) => b.n - a.n)[0];
    const decades = new Map<number, number>();
    evs.forEach((e) => { const d = Math.floor(e.year / 10) * 10; decades.set(d, (decades.get(d) ?? 0) + 1); });
    const recent = evs.filter((e) => e.year >= 2000).length;
    return {
      n: evs.length, deaths: sum((e) => e.deaths), affected: sum((e) => e.affected), damage: sum((e) => e.damageUsdM),
      unrecorded: evs.filter((e) => e.detectedOnly).length, first: years.length ? Math.min(...years) : null, last: years.length ? Math.max(...years) : null,
      worst, cause, recent, decades: [...decades.entries()].sort((a, b) => a[0] - b[0]),
    };
  }, [evs]);
  if (!st.n) return <div className="card"><div className="eyebrow">Country</div><h3>{name}</h3><p className="note">No floods match the current filters.</p></div>;
  const maxD = Math.max(1, ...st.decades.map((d) => d[1]));
  return (
    <div className="card">
      <div className="label" style={{ marginBottom: 2 }}><span className="eyebrow">Country profile</span><button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => s.set({ country: null })}>Clear</button></div>
      <h3>{name}</h3>
      <div className="m">{st.first === st.last ? st.first : `${st.first}–${st.last}`} · {st.n.toLocaleString("en")} floods{st.unrecorded ? ` · ${st.unrecorded} not in impact databases` : ""}</div>
      <div className="stats3">
        <div className="stat"><span>Deaths</span><b style={{ color: "var(--t-rose)" }}>{fmt(st.deaths)}</b></div>
        <div className="stat"><span>Affected</span><b>{fmt(st.affected)}</b></div>
        <div className="stat"><span>Damage</span><b style={{ color: "var(--t-amber)" }}>{fmtMoney(st.damage)}</b></div>
        <div className="stat"><span>Since 2000</span><b>{st.recent.toLocaleString("en")}</b></div>
        <div className="stat"><span>Main cause</span><b style={{ fontSize: 12 }}>{st.cause && st.cause.n ? CAUSES[st.cause.c].name : "n/a"}</b></div>
        <div className="stat"><span>Deadliest year</span><b>{st.worst && st.worst[1] > 0 ? st.worst[0] : "n/a"}</b></div>
      </div>
      <svg viewBox="0 0 300 64" style={{ width: "100%", height: 64, marginTop: 8 }} aria-label="Floods per decade">
        {st.decades.map(([d, n], i) => {
          const bw = 300 / st.decades.length, h = (n / maxD) * 44;
          return (
            <g key={d}>
              <rect x={i * bw + 1.5} y={48 - h} width={Math.max(2, bw - 3)} height={h} rx={2} fill="var(--bar)" fillOpacity={0.4 + 0.5 * (n / maxD)}><title>{`${d}s: ${n} floods`}</title></rect>
              {(st.decades.length <= 8 || i % 2 === 0) && <text x={i * bw + bw / 2} y={60} textAnchor="middle" fill="var(--mute)" fontSize="8" fontFamily="JetBrains Mono">{String(d).slice(2)}s</text>}
            </g>
          );
        })}
      </svg>
      <p className="note" style={{ marginTop: 2 }}>Floods per decade. The map, timeline and Analytics tab now show {name} only.</p>
    </div>
  );
}

// ---------------------------------------------------------------- analytics
function Analytics() {
  const s = useStore(useShallow((s) => ({ causes: s.causes, country: s.country, events: s.events, includeDetected: s.includeDetected, set: s.set, yearRange: s.yearRange })));
  const evs = useMemo(() => filterEvents(s.events, s.yearRange, s.causes, s.includeDetected, s.country), [s.events, s.yearRange, s.causes, s.includeDetected, s.country]);
  const decades = useMemo(() => {
    const out: { d: number; n: number; deaths: number }[] = [];
    for (let d = Math.floor(s.yearRange[0] / 10) * 10; d <= s.yearRange[1]; d += 10) {
      const sub = evs.filter((e) => e.year >= d && e.year < d + 10);
      out.push({ d, n: sub.length, deaths: sub.reduce((a, e) => a + (e.deaths ?? 0), 0) });
    }
    return out;
  }, [evs, s.yearRange]);
  const maxN = Math.max(1, ...decades.map((d) => d.n));
  const causes = CAUSE_IDS.map((c) => ({ c, n: evs.filter((e) => e.cause === c).length })).sort((a, b) => b.n - a.n);
  const maxC = Math.max(1, causes[0]?.n ?? 1);
  const regions = useMemo(() => {
    const m = new Map<string, { n: number; un: number; deaths: number }>();
    evs.forEach((e) => { const r = m.get(e.region) ?? { n: 0, un: 0, deaths: 0 }; r.n++; if (e.detectedOnly) r.un++; r.deaths += e.deaths ?? 0; m.set(e.region, r); });
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8);
  }, [evs]);
  const W = 300, H = 120, bw = (W - 20) / Math.max(1, decades.length);

  return (
    <>
      <div className="card">
        <div className="label">Floods per decade <em>{evs.length.toLocaleString("en")}</em></div>
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: 130 }}>
          {decades.map((d, i) => {
            const h = (d.n / maxN) * 88;
            return (
              <g key={d.d}>
                <rect x={10 + i * bw + 2} y={98 - h} width={bw - 4} height={h} rx={2} fill="var(--bar)" fillOpacity={0.35 + 0.5 * (d.n / maxN)} />
                <text x={10 + i * bw + bw / 2} y={112} textAnchor="middle" fill="var(--mute)" fontSize="8" fontFamily="JetBrains Mono">{String(d.d).slice(2)}s</text>
              </g>
            );
          })}
        </svg>
        <p className="note">Early decades look quiet partly because fewer floods were recorded. Reporting bias is real in every archive.</p>
      </div>
      <div className="card bars">
        <div className="label">Cause</div>
        {causes.map(({ c, n }) => (
          <div className="b" key={c}>
            <div><span>{CAUSES[c].name}</span><span className="mono mute">{n}</span></div>
            <div className="track"><div className="fill" style={{ width: `${(n / maxC) * 100}%`, background: CAUSES[c].color }} /></div>
          </div>
        ))}
      </div>
      <div className="card">
        <div className="label">Regions <em>floods · unrecorded</em></div>
        {regions.map(([r, v]) => (
          <div key={r} className="town">
            <b style={{ fontWeight: 500 }}>{r}</b>
            <span><span style={{ color: "var(--t-cyan)" }}>{v.n}</span> · <span style={{ color: "var(--t-purple)" }}>{v.un}</span></span>
          </div>
        ))}
      </div>
    </>
  );
}
