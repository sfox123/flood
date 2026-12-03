"use client";
import { useMemo } from "react";
import { filterEvents, useStore } from "@/lib/store";
import { CAUSES, CAUSE_IDS, MONTHS, SCENARIOS } from "@/lib/constants";
import { fmt, fmtMoney } from "@/lib/format";
import { satelliteCoverage } from "@/lib/replay";
import type { FloodEvent, SourceStatus } from "@/lib/types";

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
          {tab === "dossier" ? <Dossier /> : tab === "analytics" ? <Analytics /> : <Sources />}
        </div>
      </aside>
    </>
  );
}

// ---------------------------------------------------------------- dossier
function Dossier() {
  const s = useStore();
  const byId = useMemo(() => new Map(s.events.map((e) => [e.id, e])), [s.events]);
  const ev = s.selectedId ? byId.get(s.selectedId) : undefined;
  const filtered = useMemo(() => filterEvents(s.events, s.yearRange, s.causes, s.includeDetected), [s.events, s.yearRange, s.causes, s.includeDetected]);

  const hexList = s.selectedHex ? s.selectedHex.ids.map((i) => byId.get(i)!).filter(Boolean).sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0) || b.year - a.year) : null;
  const top = useMemo(() => [...filtered].sort((a, b) => (b.deaths ?? 0) - (a.deaths ?? 0)).slice(0, 8), [filtered]);
  const landmarks = s.events.filter((e) => e.landmark).sort((a, b) => b.year - a.year);

  return (
    <>
      {s.mode === "event" && ev && <ReplayCard ev={ev} />}
      {s.mode === "world" && ev && <EventCard ev={ev} />}
      {s.mode === "world" && hexList && (
        <div className="card">
          <div className="label">Hexagon: {hexList.length} floods <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => s.set({ selectedHex: null })}>Clear</button></div>
          <EventList list={hexList.slice(0, 40)} current={s.selectedId} onPick={(id) => s.selectEvent(id)} />
          {hexList.length > 40 && <p className="note">Showing the 40 deadliest of {hexList.length}.</p>}
        </div>
      )}
      {s.mode === "world" && !hexList && (
        <div className="card">
          <div className="label">Deadliest in view</div>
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
            <div className="s">{MONTHS[e.month]} {e.year} · {e.detectedOnly ? "no impact record" : `${fmt(e.deaths)} deaths`}</div>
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
      {ev.detectedOnly && <span className="badge obs">DETECTED, NOT RECORDED</span>}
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
        <div className="stat"><span>Deaths</span><b style={{ color: "#fb7185" }}>{fmt(ev.deaths)}</b></div>
        <div className="stat"><span>Affected</span><b>{fmt(ev.affected)}</b></div>
        <div className="stat"><span>Damage</span><b style={{ color: "#fcd34d" }}>{fmtMoney(ev.damageUsdM)}</b></div>
      </div>
      <div className="stats3" style={{ borderTop: 0, marginTop: 4, paddingTop: 4 }}>
        <div className="stat"><span>Area</span><b>{ev.areaKm2 ? `${fmt(ev.areaKm2)} km²` : "n/a"}</b></div>
        <div className="stat"><span>Region</span><b style={{ fontSize: 11 }}>{ev.region}</b></div>
        <div className="stat"><span>Seen by</span><b style={{ fontSize: 11, color: cov.color }}>{cov.label.split(" ")[0]}</b></div>
      </div>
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
          <div className="stat"><span>Deaths</span><b style={{ color: "#fb7185" }}>{fmt(ev.deaths)}</b></div>
          <div className="stat"><span>Affected</span><b>{fmt(ev.affected)}</b></div>
          <div className="stat"><span>Peak rise</span><b style={{ color: "#67e8f9" }}>{replay ? `${(replay.maxRise * SCENARIOS[scenario].mult).toFixed(1)} m` : "…"}</b></div>
        </div>
        <ProvBadges ev={ev} />
        {replay?.status && <p className="note" style={{ color: "#fcd34d" }}>{replay.status}</p>}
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
        <Lineage name="Hydrograph" kind={glofas ? "real" : "sim"} text={glofas ? `GloFAS v4 discharge (${replay?.hydro?.station ?? "nearest cell"}).` : "Synthetic unit hydrograph scaled to the event. Run scripts/fetch_glofas.py for real discharge."} />
        <Lineage name="Flood extent" kind="sim" text="Simulated GFM-style mask. Connect GFM (Sentinel-1) or GFD (MODIS) for observed extents." />
        <Lineage name="People exposed" kind="model" text="Recorded affected population scaled by the inundated share of the peak area." />
      </div>
    </>
  );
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

// ---------------------------------------------------------------- analytics
function Analytics() {
  const s = useStore();
  const evs = useMemo(() => filterEvents(s.events, s.yearRange, s.causes, s.includeDetected), [s.events, s.yearRange, s.causes, s.includeDetected]);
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
                <rect x={10 + i * bw + 2} y={98 - h} width={bw - 4} height={h} rx={2} fill="#00e5ff" fillOpacity={0.35 + 0.5 * (d.n / maxN)} />
                <text x={10 + i * bw + bw / 2} y={112} textAnchor="middle" fill="#94a3b8" fontSize="8" fontFamily="JetBrains Mono">{String(d.d).slice(2)}s</text>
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
            <span><span style={{ color: "#67e8f9" }}>{v.n}</span> · <span style={{ color: "#d8b4fe" }}>{v.un}</span></span>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- sources
function Sources() {
  const sources = useStore((s) => s.sources);
  const kindLabel: Record<SourceStatus["kind"], string> = { impact: "Impact records", "observed-extent": "Observed extent", model: "Model", demo: "Demo" };
  return (
    <div className="card">
      <div className="label">Data sources</div>
      {sources.map((src) => (
        <div key={src.id} className="src">
          <div className="n">
            <span>{src.url ? <a href={src.url} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{src.name}</a> : src.name}</span>
            <span className={`badge ${src.id === "sample" ? (src.count ? "sample" : "off") : src.configured ? "ok" : "off"}`}>{src.id === "sample" ? (src.count ? "IN USE" : "OFF") : src.configured ? "CONNECTED" : "NOT SET UP"}</span>
          </div>
          <p><b className="mute">{kindLabel[src.kind]}.</b> {src.coverage}</p>
          <p>{src.status}</p>
          <p style={{ color: "#64748b" }}>Licence: {src.licence}</p>
        </div>
      ))}
      <p className="note">Adapters live in <span className="mono">src/lib/data/adapters</span>. Configure them with <span className="mono">.env.local</span> (see README).</p>
    </div>
  );
}
