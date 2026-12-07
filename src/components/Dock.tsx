"use client";
import { useEffect, useMemo, useRef } from "react";
import { useStore } from "@/lib/store";
import { SCENARIOS, YEAR_MAX, YEAR_MIN } from "@/lib/constants";
import { addDays, phaseOf, riseAt, satelliteCoverage } from "@/lib/replay";
import { useSize } from "./useSize";

export default function Dock() {
  const mode = useStore((s) => s.mode);
  const open = useStore((s) => s.panels.bottom);
  const toggle = useStore((s) => s.togglePanel);
  return (
    <section className={`glass strong dock ${open ? "" : "closed"}`} aria-label="Timeline">
      {mode === "world" ? <WorldTimeline /> : <ReplayTimeline />}
      <button className="collapse" style={{ position: "absolute", right: 10, top: 9 }} aria-label={open ? "Collapse timeline" : "Expand timeline"} onClick={() => toggle("bottom")}>{open ? "▾" : "▴"}</button>
    </section>
  );
}

// ---------------------------------------------------------------- world: 1900-2025 archive
function WorldTimeline() {
  const events = useStore((s) => s.events);
  const causes = useStore((s) => s.causes);
  const includeDetected = useStore((s) => s.includeDetected);
  const [y0, y1] = useStore((s) => s.yearRange);
  const sweeping = useStore((s) => s.sweeping);
  const set = useStore((s) => s.set);
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const drag = useRef<number | null>(null);

  const perYear = useMemo(() => {
    const cs = new Set(causes);
    const a = new Array(YEAR_MAX - YEAR_MIN + 1).fill(0).map(() => ({ n: 0, un: 0, big: 0 }));
    for (const e of events) {
      if (!cs.has(e.cause) || (!includeDetected && e.detectedOnly) || e.year < YEAR_MIN || e.year > YEAR_MAX) continue;
      const b = a[e.year - YEAR_MIN];
      b.n++;
      if (e.detectedOnly) b.un++;
      if ((e.deaths ?? 0) > 1000) b.big++;
    }
    return a;
  }, [events, causes, includeDetected]);
  const max = Math.max(1, ...perYear.map((b) => b.n));
  const landmarks = useMemo(() => events.filter((e) => e.landmark), [events]);

  // sweep animation: a 15-year window walking through the archive
  useEffect(() => {
    if (!sweeping) return;
    const id = setInterval(() => {
      const s = useStore.getState();
      const span = 15;
      let start = s.yearRange[1] - s.yearRange[0] === span ? s.yearRange[0] + 1 : YEAR_MIN;
      if (start + span > YEAR_MAX) { s.set({ sweeping: false, yearRange: [YEAR_MIN, YEAR_MAX] }); return; }
      s.set({ yearRange: [start, start + span] });
    }, 260);
    return () => clearInterval(id);
  }, [sweeping]);

  const L = 34, R = 12, T = 12, B = h - 16;
  const x = (y: number) => L + ((w - L - R) * (y - YEAR_MIN)) / (YEAR_MAX - YEAR_MIN + 1);
  const bw = Math.max(1, (w - L - R) / (YEAR_MAX - YEAR_MIN + 1) - 1);
  const yearAt = (clientX: number, rect: DOMRect) => Math.round(Math.max(YEAR_MIN, Math.min(YEAR_MAX, YEAR_MIN + ((clientX - rect.left - L) / (rect.width - L - R)) * (YEAR_MAX - YEAR_MIN + 1) - 0.5)));

  const onDown = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = yearAt(e.clientX, r);
    drag.current = y;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    set({ yearRange: [y, y], sweeping: false });
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag.current == null) return;
    const y = yearAt(e.clientX, e.currentTarget.getBoundingClientRect());
    set({ yearRange: [Math.min(drag.current, y), Math.max(drag.current, y)] });
  };
  const onUp = () => { drag.current = null; };

  return (
    <>
      <button className="play" aria-label={sweeping ? "Pause" : "Play through history"} onClick={() => set({ sweeping: !sweeping })}>{sweeping ? "❚❚" : "▶"}</button>
      <div className="ctl">
        <span className="t1">{y0 === y1 ? y0 : `${y0} – ${y1}`}</span>
        <span className="t2">{sweeping ? "Playing 125 years of floods…" : "Drag across the bars to choose years"}</span>
      </div>
      <div className="right" style={{ marginRight: 34 }}>
        <div className="speed">
          <button aria-pressed={y0 === YEAR_MIN && y1 === YEAR_MAX} onClick={() => set({ yearRange: [YEAR_MIN, YEAR_MAX], sweeping: false })}>All</button>
          <button aria-pressed={y0 === 1985 && y1 === YEAR_MAX} onClick={() => set({ yearRange: [1985, YEAR_MAX], sweeping: false })}>Satellite era</button>
          <button aria-pressed={y0 === 2000 && y1 === YEAR_MAX} onClick={() => set({ yearRange: [2000, YEAR_MAX], sweeping: false })}>2000+</button>
        </div>
      </div>
      <div className="chart" ref={ref} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {w > 0 && h > 20 && (
          <svg>
            <rect x={x(y0)} y={T - 6} width={Math.max(2, x(y1 + 1) - x(y0))} height={B - T + 6} fill="var(--sel-fill)" stroke="var(--sel-line)" />
            {perYear.map((b, i) => {
              const yr = YEAR_MIN + i, inR = yr >= y0 && yr <= y1;
              const hh = ((B - T) * b.n) / max, hu = ((B - T) * b.un) / max;
              return (
                <g key={yr}>
                  <rect x={x(yr)} y={B - hh} width={bw} height={hh} fill={inR ? "var(--bar)" : "var(--bar-off)"} fillOpacity={inR ? 0.85 : 0.6} />
                  {hu > 0 && <rect x={x(yr)} y={B - hh} width={bw} height={hu} fill={inR ? "var(--un-bar)" : "var(--un-off)"} fillOpacity={0.9} />}
                </g>
              );
            })}
            {landmarks.map((e) => (
              <g key={e.id}>
                <line x1={x(e.year) + bw / 2} x2={x(e.year) + bw / 2} y1={T - 4} y2={B} stroke="var(--mark)" strokeOpacity={0.4} strokeDasharray="2 3" />
                <circle cx={x(e.year) + bw / 2} cy={T - 4} r={2.5} fill="var(--mark)" />
              </g>
            ))}
            {[1900, 1925, 1950, 1975, 2000, 2025].map((yr) => <text key={yr} x={x(yr)} y={h - 3} textAnchor="middle">{yr}</text>)}
            <text x={L - 6} y={T + 6} textAnchor="end">{max}</text>
            <text x={w - R} y={T - 1} textAnchor="end" fill="var(--un-bar)">■ unrecorded  <tspan fill="var(--mark)">● landmark</tspan></text>
          </svg>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- event: hydrograph replay
function ReplayTimeline() {
  const replay = useStore((s) => s.replay);
  const day = useStore((s) => s.day);
  const playing = useStore((s) => s.playing);
  const speed = useStore((s) => s.speed);
  const scenario = useStore((s) => s.scenario);
  const ev = useStore((s) => s.events.find((e) => e.id === s.selectedId));
  const set = useStore((s) => s.set);
  const closeReplay = useStore((s) => s.closeReplay);
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const dragging = useRef(false);

  if (!ev) return null;
  const days = replay?.days ?? 14;
  const maxRise = (replay?.maxRise ?? 8) * SCENARIOS[3].mult;
  const passDays = replay?.observed?.sceneDates?.map((d) => (Date.parse(d) - Date.parse(ev.start)) / 864e5 + 0.5) ?? null;
  const cov = satelliteCoverage(ev.year, days, passDays);
  const mult = SCENARIOS[scenario].mult;
  const L = 40, R = 12, T = 16, B = h - 15;
  const x = (d: number) => L + ((w - L - R) * d) / days;
  const y = (v: number) => B - ((B - T) * v) / (maxRise * 1.05);
  const curve = (m: number) => {
    let p = "";
    for (let i = 0; i <= 160; i++) { const d = (days * i) / 160; p += (i ? "L" : "M") + x(d).toFixed(1) + "," + y(riseAt(d, days, replay?.maxRise ?? 8, m, replay?.hydro ?? null)).toFixed(1); }
    return p;
  };
  const observed = cov.passes.some((p) => Math.abs(p - day) < 0.35);
  const step = maxRise > 9 ? 5 : maxRise > 4 ? 2 : 1;
  const ticks = [1, 2, 3, 4].map((k) => k * step).filter((v) => v < maxRise && (B - T) / (maxRise / step) > 12);
  const dayAt = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(days, ((e.clientX - r.left - L) / (r.width - L - R)) * days));
  };
  const date = new Date(addDays(ev.start, day) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  return (
    <>
      <button className="play" disabled={!replay?.ready} aria-label={playing ? "Pause" : "Play"} onClick={() => set({ playing: !playing, day: !playing && day >= days - 0.01 ? 0 : day })}>{playing ? "❚❚" : "▶"}</button>
      <div className="ctl">
        <span className="t1">Day {Math.floor(day)}</span>
        <span className="t2">{date}</span>
        <span className={`phase ${phaseOf(day, days)}`}>{phaseOf(day, days)}</span>
        <span className={`badge ${observed ? "obs" : ""}`}>{observed ? `${cov.label.toUpperCase()} PASS: OBSERVED` : cov.passes.length ? "BETWEEN PASSES: TERRAIN-INTERPOLATED" : cov.label.toUpperCase()}</span>
        {replay && !replay.ready && <span className="t2">{replay.status}</span>}
      </div>
      <div className="right" style={{ marginRight: 34 }}>
        <div className="speed">
          {[0.5, 1, 2].map((v) => <button key={v} aria-pressed={speed === v} onClick={() => set({ speed: v })}>{v}×</button>)}
        </div>
        <button className="btn ghost" onClick={closeReplay}>✕ Exit replay</button>
      </div>
      <div
        className="chart"
        ref={ref}
        onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); set({ day: dayAt(e), playing: false }); }}
        onPointerMove={(e) => dragging.current && set({ day: dayAt(e) })}
        onPointerUp={() => (dragging.current = false)}
      >
        {w > 0 && h > 20 && (
          <svg>
            <defs>
              <linearGradient id="hf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--accent)" stopOpacity=".35" /><stop offset="1" stopColor="var(--accent)" stopOpacity=".02" /></linearGradient>
            </defs>
            {ticks.map((v) => (
              <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke="var(--grid)" strokeDasharray="3 4" /><text x={L - 5} y={y(v) + 3} textAnchor="end">{v} m</text></g>
            ))}
            {scenario > 0 && <path d={curve(1)} fill="none" stroke="#64748b" strokeDasharray="4 4" strokeWidth={1.2} />}
            <path d={`${curve(mult)}L${x(days)},${B}L${L},${B}Z`} fill="url(#hf)" />
            <path d={curve(mult)} fill="none" stroke={scenario > 0 ? "#f59e0b" : "var(--accent)"} strokeWidth={2} />
            {cov.passes.length < 40 && cov.passes.map((d) => <polygon key={d} points={`${x(d)},${T - 10} ${x(d) + 4},${T - 5} ${x(d)},${T} ${x(d) - 4},${T - 5}`} fill={cov.color} />)}
            <text x={w / 2} y={h - 2} textAnchor="middle" fill={cov.color}>◆ {cov.label} · {replay?.hydro?.source === "glofas" ? "GloFAS discharge" : "synthetic hydrograph"}</text>
            <text x={L} y={h - 2}>Day 0</text>
            <text x={w - R} y={h - 2} textAnchor="end">Day {days}</text>
            <line x1={x(day)} x2={x(day)} y1={T - 6} y2={B} stroke="#ff3b5c" strokeWidth={2} />
            <circle cx={x(day)} cy={y(riseAt(day, days, replay?.maxRise ?? 8, mult, replay?.hydro ?? null))} r={4} fill="#ff3b5c" stroke="#fff" strokeWidth={1.5} />
          </svg>
        )}
      </div>
    </>
  );
}

