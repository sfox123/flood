"use client";
// Sources tab: the data inventory (what we need, how we collect it, what we
// have, what's next) followed by the live status of each loader.
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { GROUPS, type Access, type Availability, type GroupId } from "@/lib/data/catalog";
import type { DatasetStatus, InventoryResponse } from "@/lib/data/inventory";
import type { SourceStatus } from "@/lib/types";

const STATUS: Record<Availability, { label: string; cls: string; color: string }> = {
  have: { label: "IN SYSTEM", cls: "ok", color: "#34d399" },
  partial: { label: "OPEN ISSUES", cls: "sample", color: "#f59e0b" },
  simulated: { label: "SIMULATED", cls: "obs", color: "#a855f7" },
  missing: { label: "TO COLLECT", cls: "miss", color: "#ff3b5c" },
  live: { label: "LIVE SERVICE", cls: "live", color: "#00e5ff" },
};
const ORDER: Availability[] = ["have", "live", "partial", "simulated", "missing"];
const ACCESS: Record<Access, string> = { open: "Free download", account: "Needs account", key: "Needs API key", request: "On request" };
const ready = (d: DatasetStatus) => d.status === "have" || d.status === "live";

const size = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default function SourcesTab() {
  const [inv, setInv] = useState<InventoryResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    setErr(null);
    fetch("/api/catalog")
      .then((r) => { if (!r.ok) throw new Error(`API ${r.status}`); return r.json() as Promise<InventoryResponse>; })
      .then(setInv)
      .catch((e: Error) => setErr(e.message));
  };
  useEffect(load, []);

  if (err) return <div className="card"><p className="note">Could not check the data inventory ({err}). <button className="btn ghost" onClick={load}>Retry</button></p></div>;
  if (!inv) return <div className="card"><p className="note">Checking the data inventory…</p></div>;

  const ds = inv.datasets;
  const byId = new Map(ds.map((d) => [d.id, d]));
  // licensed raw files sitting in public/ are downloadable by anyone
  const exposed = [...new Set(ds.filter((d) => d.restricted).flatMap((d) => d.files.map((f) => f.path)).filter((p) => p.startsWith("public/")))];
  const groups = Object.keys(GROUPS) as GroupId[];

  return (
    <>
      <Summary ds={ds} onRefresh={load} checkedAt={inv.checkedAt} storage={inv.storage} />

      {inv.storage.error && (
        <div className="card warn">
          <div className="label">Data bucket unreachable</div>
          <p className="note" style={{ color: "var(--t-pink)", marginTop: 0 }}>
            Could not list <span className="mono">s3://{inv.storage.bucket}</span>: {inv.storage.error}. Check FLOOD_DATA_ROLE_ARN and the role's trust policy.
          </p>
        </div>
      )}

      {exposed.length > 0 && (
        <div className="card warn">
          <div className="label">Licence warning</div>
          <p className="note" style={{ color: "var(--t-pink)", marginTop: 0 }}>
            These files are in <span className="mono">public/</span>, so anyone can download them from the site, and their licences forbid redistribution. Move them to <span className="mono">data/raw/</span>:
          </p>
          {exposed.map((p) => <div key={p} className="mono ds-file" style={{ color: "var(--t-pink)" }}>{p.slice(7)}</div>)}
        </div>
      )}

      <NextActions ds={ds} />

      <div className="card">
        <div className="label">Collection plan</div>
        <div className="phases">
          {inv.phases.map((ph) => {
            const items = ph.ids.map((id) => byId.get(id)).filter(Boolean) as DatasetStatus[];
            const done = items.filter(ready).length;
            const open = items.filter((d) => !ready(d));
            const state = !open.length ? "Done"
              : done === 0 && open.every((d) => d.access === "account" || d.access === "key") ? "Waiting for accounts"
              : open.every((d) => d.status === "partial") ? "Open issues"
              : done ? "In progress" : "Not started";
            return (
              <div key={ph.name} className="phase-row">
                <div className="ph-head"><b>{ph.name}</b><span className={`ph-state s-${state.split(" ")[0].toLowerCase()}`}>{state} · {done}/{items.length}</span></div>
                <p>{ph.goal}</p>
                <div className="ph-dots">
                  {items.map((d) => <span key={d.id} title={`${d.name}: ${STATUS[d.status].label}`} style={{ background: STATUS[d.status].color }} />)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {groups.map((g) => {
        const items = ds.filter((d) => d.group === g);
        if (!items.length) return null;
        return (
          <div key={g} className="card">
            <div className="label">{GROUPS[g].name}</div>
            <p className="note" style={{ marginTop: -4, marginBottom: 6 }}>{GROUPS[g].powers}</p>
            {items.map((d) => <Dataset key={d.id} d={d} />)}
          </div>
        );
      })}

      <Loaders />
    </>
  );
}

function Summary({ ds, onRefresh, checkedAt, storage }: { ds: DatasetStatus[]; onRefresh: () => void; checkedAt: string; storage: InventoryResponse["storage"] }) {
  const counts = ORDER.map((s) => ({ s, n: ds.filter((d) => d.status === s).length })).filter((c) => c.n);
  return (
    <div className="card">
      <div className="label">
        Data inventory
        <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={onRefresh} title={`Checked ${new Date(checkedAt).toLocaleTimeString()}`}>Re-check</button>
      </div>
      <div className="inv-big"><b className="mono">{ds.filter(ready).length}</b><span>of {ds.length} datasets ready</span></div>
      <div className="inv-bar">
        {counts.map((c) => <i key={c.s} style={{ flex: c.n, background: STATUS[c.s].color }} title={`${STATUS[c.s].label}: ${c.n}`} />)}
      </div>
      <div className="inv-legend">
        {counts.map((c) => <span key={c.s}><i style={{ background: STATUS[c.s].color }} />{STATUS[c.s].label.toLowerCase()} <b className="mono">{c.n}</b></span>)}
      </div>
      <LoadedNote />
      {storage.kind === "bucket" && <p className="note">Data files are read from the private data bucket, not shipped with the site.</p>}
    </div>
  );
}

/** What the map is actually showing right now. */
function LoadedNote() {
  const sources = useStore((s) => s.sources);
  const total = useStore((s) => s.events.length);
  const sample = sources.find((s) => s.id === "sample" && s.count > 0);
  const real = sources.filter((s) => s.id !== "sample" && s.count > 0);
  if (sample || !real.length) return <p className="note">The map shows clearly labelled sample data until the Phase 1 data is in place.</p>;
  const names = real.map((s) => `${s.name} (${s.count.toLocaleString("en")})`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return (
    <p className="note">
      The map shows <b style={{ color: "var(--ink)" }}>{total.toLocaleString("en")} floods</b> from real records: {list}, merged where they describe the same flood.
    </p>
  );
}

/** The concrete next steps: data we don't have yet first (accounts before downloads), then upkeep. */
function NextActions({ ds }: { ds: DatasetStatus[] }) {
  const rank: Record<Access, number> = { account: 0, key: 0, request: 1, open: 2 };
  const todo = ds
    .filter((d) => d.todo && !(d.live))
    .sort((a, b) => Number(ready(a)) - Number(ready(b)) || rank[a.access] - rank[b.access] || a.priority - b.priority);
  if (!todo.length) return null;
  return (
    <div className="card">
      <div className="label">Next actions <em>{todo.length}</em></div>
      <ol className="todo">
        {todo.map((d) => (
          <li key={d.id}>
            <span>{d.todo}</span>
            <small>
              {d.name}
              {d.access !== "open" && <span className="acc">{ACCESS[d.access]}</span>}
            </small>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Dataset({ d }: { d: DatasetStatus }) {
  const st = STATUS[d.status];
  const present = d.files.length > 0 || d.configured.length > 0;
  const latest = d.files.reduce<string | null>((m, f) => (!m || f.modified > m ? f.modified : m), null);
  return (
    <details className="ds">
      <summary>
        <span className="ds-name">{d.name}<small>{d.provider}</small></span>
        <span className="ds-tags">
          {!ready(d) && d.access !== "open" && <span className="chip acc-chip" title={ACCESS[d.access]}>{d.access === "key" ? "KEY" : d.access === "account" ? "ACCOUNT" : "REQUEST"}</span>}
          {d.priority === 1 && !ready(d) && <span className="chip">P1</span>}
          <span className={`badge ${st.cls}`}>{st.label}</span>
        </span>
      </summary>
      <dl>
        <dt>Powers</dt><dd>{d.powers}</dd>
        <dt>We need</dt><dd>{d.need}</dd>
        <dt>Coverage</dt><dd>{d.coverage}</dd>
        <dt>Format</dt><dd>{d.format}</dd>
        <dt>Access</dt><dd>{ACCESS[d.access]} · {d.licence}</dd>
        {d.simulatedNow && !present && <><dt>Today</dt><dd style={{ color: "var(--t-purple)" }}>{d.simulatedNow}</dd></>}
        {present && (
          <>
            <dt>In system</dt>
            <dd>
              {d.found && <div>{d.found}</div>}
              {d.files.slice(0, d.files.length > 6 ? 3 : 6).map((f) => <div key={f.path} className="mono ds-file">{f.path} · {size(f.bytes)} · {day(f.modified)}</div>)}
              {d.files.length > 6 && (
                <div className="mono ds-file">… and {d.files.length - 3} more files · {size(d.files.slice(3).reduce((a, f) => a + f.bytes, 0))}{latest ? ` · latest ${day(latest)}` : ""}</div>
              )}
              {d.configured.map((k) => <div key={k} className="mono ds-file">{k} is set</div>)}
            </dd>
          </>
        )}
        {present && d.gaps && d.gaps.length > 0 && (
          <><dt style={{ color: "var(--t-amber)" }}>Open issues</dt><dd><ul>{d.gaps.map((g) => <li key={g}>{g}</li>)}</ul></dd></>
        )}
        {present && d.caveats && d.caveats.length > 0 && (
          <><dt>Caveats</dt><dd className="mute"><ul>{d.caveats.map((g) => <li key={g}>{g}</li>)}</ul></dd></>
        )}
        <dt>How to collect</dt>
        <dd><ol>{d.collect.map((c) => <li key={c}>{c}</li>)}</ol></dd>
      </dl>
      {d.url && <a className="ds-link" href={d.url} target="_blank" rel="noreferrer">Open source ↗</a>}
    </details>
  );
}

/** Live status of each loader (what /api/events actually read). */
function Loaders() {
  const sources = useStore((s) => s.sources);
  const kindLabel: Record<SourceStatus["kind"], string> = { impact: "Impact records", "observed-extent": "Observed extent", model: "Model", demo: "Demo" };
  return (
    <div className="card">
      <div className="label">Loaders feeding the map</div>
      {sources.map((src) => (
        <div key={src.id} className="src">
          <div className="n">
            <span>{src.url ? <a href={src.url} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{src.name}</a> : src.name}</span>
            <span className={`badge ${src.id === "sample" ? (src.count ? "sample" : "off") : src.configured ? "ok" : "off"}`}>{src.id === "sample" ? (src.count ? "IN USE" : "OFF") : src.configured ? "CONNECTED" : "NOT SET UP"}</span>
          </div>
          <p><b className="mute">{kindLabel[src.kind]}.</b> {src.coverage}</p>
          <p>{src.status}</p>
        </div>
      ))}
      <p className="note">Loaders live in <span className="mono">src/lib/data/adapters</span>. They read <span className="mono">data/derived/</span>, which <span className="mono">python scripts/build_derived.py</span> rebuilds from <span className="mono">data/raw/</span>. <span className="mono">npm run data:upload</span> copies it to the private bucket the live site reads.</p>
    </div>
  );
}
