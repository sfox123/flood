import { NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const runtime = "nodejs";

// Returns a real GloFAS hydrograph for an event when one was fetched with
// scripts/fetch_glofas.py, otherwise { source: "synthetic" } so the client
// uses its built-in unit hydrograph (and labels it as simulated).
// File format: { "source": "glofas", "station": "...", "days": [0,1,...], "discharge": [m3/s...], "level": [m above normal...] }
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const safe = id.replace(/[^a-z0-9-_]/gi, "");
  const p = join(process.cwd(), "data", "hydrographs", `${safe}.json`);
  if (!existsSync(p)) return NextResponse.json({ source: "synthetic" });
  return NextResponse.json(JSON.parse(readFileSync(p, "utf8")));
}
