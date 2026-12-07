"use client";
// Evidence for the selected flood: the Wikipedia article, the official reports ReliefWeb filed under
// the disaster, and news coverage. Titles, publishers and dates only: every item links out.
import { useEffect, useMemo, useState } from "react";
import type { FloodEvent } from "@/lib/types";

type Report = { d: string; t: string; src?: string; srcType?: string; fmt?: string; url?: string; origin?: string; lang?: string };
type Article = { d: string; t: string; url: string; domain: string; lang?: string };
type Evidence = {
  reliefweb: null | {
    disaster: { id: number; name: string; glide?: string; date?: string; url?: string; matchedBy: "glide" | "date" };
    total: number; formats: Record<string, number>; publishers: Record<string, number>;
    perDay: [string, number][]; reports: Report[];
  };
  wikipedia: null | { title: string; url: string; extract?: string; thumb?: string };
  news: null | { total: number; perDay: [string, number][]; articles: Article[] };
};

const cache = new Map<string, Evidence | null>();
const FMT_SHORT: Record<string, string> = {
  "Situation Report": "SITREP", Map: "MAP", Appeal: "APPEAL", Assessment: "ASSESSMENT", Analysis: "ANALYSIS",
  "News and Press Release": "PRESS", Infographic: "INFOGRAPHIC", "Evaluation and Lessons Learned": "LESSONS",
};
const fmtDay = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The flood's EM-DAT and DFO records, which is how evidence files are keyed. */
const recordIds = (ev: FloodEvent) =>
  [...new Set(ev.sources.filter((s) => (s.source === "emdat" || s.source === "dfo") && s.recordId).map((s) => `${s.source}-${s.recordId}`))];

export default function EvidenceCard({ ev }: { ev: FloodEvent }) {
  const ids = useMemo(() => recordIds(ev).join(","), [ev]);
  const [data, setData] = useState<Evidence | null | undefined>(() => (ids ? cache.get(ids) : null));
  const [all, setAll] = useState(false);

  useEffect(() => {
    setAll(false);
    if (!ids) { setData(null); return; }
    if (cache.has(ids)) { setData(cache.get(ids)); return; }
    setData(undefined);
    let live = true;
    fetch(`/api/evidence?ids=${encodeURIComponent(ids)}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d: Evidence | null) => {
        const v = d && (d.reliefweb || d.wikipedia || d.news) ? d : null;
        cache.set(ids, v);
        if (live) setData(v);
      });
    return () => { live = false; };
  }, [ids]);

  if (data === undefined) return <div className="card"><div className="label">Evidence</div><p className="note">Looking for reports…</p></div>;
  if (!data) return null; // nothing found (or evidence not built yet): no card

  const rw = data.reliefweb, wiki = data.wikipedia;
  const reports = rw ? (all ? rw.reports : rw.reports.slice(0, 6)) : [];
  return (
    <div className="card evidence">
      <div className="label">Evidence <em>{[rw && `${rw.total.toLocaleString("en")} reports`, wiki && "Wikipedia"].filter(Boolean).join(" · ")}</em></div>

      {wiki && (
        <div className="ev-wiki">
          <a href={wiki.url} target="_blank" rel="noreferrer" className="ev-title">{wiki.title} ↗</a>
          {wiki.extract && <p>{wiki.extract}</p>}
          <small>Wikipedia · CC BY-SA</small>
        </div>
      )}

      {rw && (
        <div className="ev-rw">
          <div className="ev-head">
            <a href={rw.disaster.url} target="_blank" rel="noreferrer" className="ev-title">{rw.disaster.name} ↗</a>
            <small>
              ReliefWeb (UN OCHA){rw.disaster.glide ? ` · GLIDE ${rw.disaster.glide}` : ""}
              {rw.disaster.matchedBy === "date" ? " · matched by country and date" : ""}
            </small>
          </div>
          {rw.perDay.length > 1 && <Spark perDay={rw.perDay} />}
          <div className="ev-fmts">
            {Object.entries(rw.formats).slice(0, 5).map(([k, n]) => <span key={k} className="badge off">{FMT_SHORT[k] ?? k.toUpperCase()} {n}</span>)}
          </div>
          <ul className="ev-list">
            {reports.map((r, i) => (
              <li key={i}>
                <a href={r.url} target="_blank" rel="noreferrer">{r.t}</a>
                <span>{fmtDay(r.d)} · {r.src ?? "Unknown"}{r.fmt ? ` · ${FMT_SHORT[r.fmt] ?? r.fmt}` : ""}{r.lang && r.lang !== "en" ? ` · ${r.lang.toUpperCase()}` : ""}</span>
              </li>
            ))}
          </ul>
          <div className="ev-more">
            {rw.reports.length > 6 && <button className="btn ghost" onClick={() => setAll(!all)}>{all ? "Fewer" : `Show ${rw.reports.length} key reports`}</button>}
            {rw.disaster.url && <a href={rw.disaster.url} target="_blank" rel="noreferrer">All {rw.total.toLocaleString("en")} on ReliefWeb ↗</a>}
          </div>
        </div>
      )}
      <p className="note">Titles and links only; each report belongs to its publisher.</p>
    </div>
  );
}

/** Reports per week, as a strip of bars. */
function Spark({ perDay }: { perDay: [string, number][] }) {
  const weeks = useMemo(() => {
    const t0 = Date.parse(perDay[0][0]), m = new Map<number, number>();
    for (const [d, n] of perDay) { const w = Math.floor((Date.parse(d) - t0) / (7 * 864e5)); m.set(w, (m.get(w) ?? 0) + n); }
    const last = Math.max(...m.keys());
    return Array.from({ length: Math.min(last + 1, 80) }, (_, i) => m.get(i) ?? 0);
  }, [perDay]);
  const max = Math.max(...weeks), W = 100 / weeks.length;
  return (
    <div className="ev-spark" title="Reports per week">
      <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
        {weeks.map((n, i) => n > 0 && <rect key={i} x={i * W + W * 0.1} width={W * 0.8} y={24 - Math.max(1.5, (n / max) * 24)} height={Math.max(1.5, (n / max) * 24)} />)}
      </svg>
      <div><span>{fmtDay(perDay[0][0])}</span><span>reports per week</span><span>{fmtDay(perDay[perDay.length - 1][0])}</span></div>
    </div>
  );
}
