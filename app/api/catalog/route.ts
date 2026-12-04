import { checkInventory } from "@/lib/data/inventory";

export const runtime = "nodejs";

/** Data inventory for the Sources tab: what the app needs and what is on disk now. */
export async function GET() {
  return Response.json(await checkInventory());
}
