import { NextResponse } from "next/server";
import { loadAll } from "@/lib/data/load";

export const runtime = "nodejs";

export async function GET() {
  const { sources, generatedAt } = await loadAll();
  return NextResponse.json({ sources, generatedAt });
}
