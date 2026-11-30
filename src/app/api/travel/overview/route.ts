import { NextResponse } from "next/server";
import { jsonError, requirePermission } from "@/lib/api";
import { TRAVEL_READ, buildOverview, parseTravelFilters, readCreatorScope } from "@/lib/travel-reports";

// Travel Overview KPIs. Creator-scoped; booking metrics count distinct bookings, expense totals use
// stored converted USD and surface a missing-conversion coverage count (never counted as zero).
export async function GET(request: Request) {
  const access = await requirePermission(TRAVEL_READ);
  if ("response" in access) return access.response;
  const parsed = parseTravelFilters(new URL(request.url));
  if ("error" in parsed) return jsonError(parsed.error, 400);
  const overview = await buildOverview(readCreatorScope(access.user.permissions, access.user.id), parsed.filters);
  return NextResponse.json({ generatedAt: new Date().toISOString(), ...overview });
}
