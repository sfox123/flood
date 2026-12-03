import { NextResponse } from "next/server";
import { loadAll } from "@/lib/data/load";

export const runtime = "nodejs";
export const revalidate = 3600;

// GET /api/events?from=1900&to=2025&sample=auto|on|off
export async function GET(req: Request) {
  const u = new URL(req.url);
  const from = Number(u.searchParams.get("from") ?? "") || undefined;
  const to = Number(u.searchParams.get("to") ?? "") || undefined;
  const sample = (u.searchParams.get("sample") as "auto" | "on" | "off" | null) ?? undefined;
  const data = await loadAll({ yearMin: from, yearMax: to, sample });
  return NextResponse.json(data, { headers: { "Cache-Control": "s-maxage=3600, stale-while-revalidate=86400" } });
}
