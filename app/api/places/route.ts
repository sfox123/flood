import type { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureDerived } from "@/lib/data/remote";

export const runtime = "nodejs";

// GeoNames populated places (data/derived/places.json, built by scripts/build_derived.py):
// [name, lon, lat, population, iso3], largest first. Loaded once per server process.
type Place = [string, number, number, number, string];
let cache: Place[] | null = null;

function places(): Place[] {
  if (cache) return cache;
  const p = resolveDataPath("data/derived/places.json");
  cache = p ? (JSON.parse(readFileSync(p, "utf8")) as Place[]) : [];
  return cache;
}

/** GET /api/places?w=&s=&e=&n=&limit= : the largest places inside a lon/lat box. */
export async function GET(req: NextRequest) {
  if (!cache) await ensureDerived("places.json").catch(() => false);
  const q = req.nextUrl.searchParams;
  const [w, s, e, n] = ["w", "s", "e", "n"].map((k) => Number(q.get(k)));
  const limit = Math.min(50, Math.max(1, Number(q.get("limit")) || 8));
  if (![w, s, e, n].every(Number.isFinite) || e <= w || n <= s) return Response.json({ error: "Give w, s, e, n in degrees" }, { status: 400 });
  const out = [];
  for (const [name, lon, lat, pop] of places()) {
    if (lon < w || lon > e || lat < s || lat > n) continue;
    out.push({ name, lon, lat, pop });
    if (out.length >= limit) break;
  }
  return Response.json({ places: out, source: "GeoNames (CC BY 4.0)" });
}
