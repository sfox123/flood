export const fmt = (v: number | null | undefined): string => {
  if (v == null || !isFinite(v)) return "n/a";
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e4) return Math.round(v / 1e3) + "k";
  return Math.round(v).toLocaleString("en-US");
};

/** Damage is stored in million USD. */
export const fmtMoney = (m: number | null | undefined): string => {
  if (m == null || !isFinite(m)) return "n/a";
  if (m >= 1000) return "$" + (m / 1000).toFixed(1) + "B";
  if (m >= 1) return "$" + Math.round(m) + "M";
  return "$" + (m * 1000).toFixed(0) + "k";
};

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
