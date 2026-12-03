// Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). No dependency.
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  if (!head) return [];
  const keys = head.map((h) => h.trim().replace(/^﻿/, ""));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

/** First non-empty value among several possible column names (case-insensitive). */
export function pick(row: Record<string, string>, ...names: string[]): string {
  for (const n of names) {
    if (row[n] != null && row[n] !== "") return row[n];
    const k = Object.keys(row).find((x) => x.toLowerCase() === n.toLowerCase());
    if (k && row[k] !== "") return row[k];
  }
  return "";
}

export const num = (s: string): number | null => {
  if (s == null || s === "") return null;
  const v = Number(String(s).replace(/[, ]/g, ""));
  return isFinite(v) ? v : null;
};
