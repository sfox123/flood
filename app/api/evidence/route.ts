import type { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolveDataPath } from "@/lib/data/adapters/util";
import { ensureAll } from "@/lib/data/remote";

export const runtime = "nodejs";

// Evidence for one flood, from data/derived/evidence/<record>.json (scripts/fetch_evidence.py):
// ReliefWeb (UN OCHA) reports, the Wikipedia article and news articles (GDELT). Only titles,
// publishers, dates and links: the app links out to the reports and articles themselves.
// A merged flood has several source records (EM-DAT, DFO…), so the client sends all of them.
type Rw = { disaster: { matchedBy: string }; total: number };
type Ev = { id: string; reliefweb?: Rw; wikipedia?: unknown; news?: { total: number } };

const ID = /^(emdat|dfo)-[A-Za-z0-9-]{1,24}$/;

/** GET /api/evidence?ids=emdat-2018-0295-IND,dfo-4676 : the best evidence found for any of the records. */
export async function GET(req: NextRequest) {
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter((s) => ID.test(s)).slice(0, 12);
  if (!ids.length) return Response.json({ error: "Give ids: the flood's source records, e.g. emdat-2018-0295-IND" }, { status: 400 });
  await ensureAll(ids.map((id) => `evidence/${id}.json`));
  const found: Ev[] = [];
  for (const id of ids) {
    const p = resolveDataPath(`data/derived/evidence/${id}.json`);
    if (p) found.push(JSON.parse(readFileSync(p, "utf8")));
  }
  // a GLIDE match beats a date match; then the disaster with the most reports
  const rw = found.filter((f) => f.reliefweb).map((f) => f.reliefweb!)
    .sort((a, b) => Number(b.disaster.matchedBy === "glide") - Number(a.disaster.matchedBy === "glide") || b.total - a.total)[0];
  const news = found.filter((f) => f.news).sort((a, b) => b.news!.total - a.news!.total)[0]?.news;
  const body = { ids: found.map((f) => f.id), reliefweb: rw ?? null, wikipedia: found.find((f) => f.wikipedia)?.wikipedia ?? null, news: news ?? null };
  return Response.json(body, {
    headers: { "cache-control": "private, max-age=3600", "x-credit": "ReliefWeb (UN OCHA); Wikipedia (CC BY-SA); GDELT Project" },
  });
}
