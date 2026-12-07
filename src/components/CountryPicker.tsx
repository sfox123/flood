"use client";
// Top-bar country picker: type to search, a short scrollable list, keyboard friendly.
import { useEffect, useMemo, useRef, useState } from "react";
import { countryList, useStore } from "@/lib/store";

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export default function CountryPicker() {
  const events = useStore((s) => s.events);
  const country = useStore((s) => s.country);
  const set = useStore((s) => s.set);
  const countries = useMemo(() => countryList(events), [events]);
  const current = countries.find((c) => c.key === country);

  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const matches = useMemo(() => {
    const t = norm(q.trim());
    if (!t) return countries;
    // names starting with the text first, then names containing it
    const starts = countries.filter((c) => norm(c.name).startsWith(t) || c.key.toLowerCase() === t);
    const has = countries.filter((c) => !starts.includes(c) && norm(c.name).includes(t));
    return [...starts, ...has];
  }, [countries, q]);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => {
    (list.current?.children[hi] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }, [hi, open]);

  const pick = (key: string | null) => {
    set({ country: key, selectedHex: null, selectedId: null, tab: "dossier", panels: { ...useStore.getState().panels, right: true } });
    setOpen(false);
    setQ("");
    input.current?.blur();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHi((h) => Math.min(matches.length - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (open && matches[hi]) pick(matches[hi].key); }
    else if (e.key === "Escape") { setOpen(false); setQ(""); input.current?.blur(); }
  };

  return (
    <div className={`country-pick ${open ? "open" : ""}`} ref={box}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>
      <input
        ref={input}
        role="combobox"
        aria-expanded={open}
        aria-controls="country-list"
        aria-label="Search countries"
        placeholder={current ? current.name : "All countries"}
        className={current && !open ? "has" : ""}
        value={open ? q : current ? current.name : ""}
        onFocus={() => { setOpen(true); setQ(""); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={onKey}
      />
      {country && <button className="clear" aria-label="Show all countries" onClick={() => pick(null)}>×</button>}
      {open && (
        <div className="drop">
        {!q && country && <button className="all" onPointerDown={(e) => { e.preventDefault(); pick(null); }}>All countries</button>}
        <ul id="country-list" role="listbox" ref={list}>
          {matches.map((c, i) => (
            <li
              key={c.key}
              role="option"
              aria-selected={i === hi}
              className={c.key === country ? "cur" : ""}
              onPointerEnter={() => setHi(i)}
              onPointerDown={(e) => { e.preventDefault(); pick(c.key); }}
            >
              <span>{c.name}</span><small>{c.n.toLocaleString("en")}</small>
            </li>
          ))}
          {!matches.length && <li className="none">No country matches “{q}”</li>}
        </ul>
        </div>
      )}
    </div>
  );
}
