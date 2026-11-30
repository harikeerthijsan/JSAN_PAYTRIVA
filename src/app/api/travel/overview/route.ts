import { canOpenTravel } from "@/lib/travel-access";
import { NextResponse } from "next/server";
import { jsonError, requireUser } from "@/lib/api";
import { buildOverview, parseTravelFilters, readCreatorScope } from "@/lib/travel-reports";

// Travel Overview KPIs. Creator-scoped; booking metrics count distinct bookings, expense totals use
// stored converted USD and surface a missing-conversion coverage count (never counted as zero).
export async function GET(request: Request) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  if (!canOpenTravel(access.user.permissions)) return jsonError("You do not have permission to view travel bookings.", 403);
  const parsed = parseTravelFilters(new URL(request.url));
  if ("error" in parsed) return jsonError(parsed.error, 400);
  const overview = await buildOverview(readCreatorScope(access.user.permissions, access.user.id), parsed.filters);
  return NextResponse.json({ generatedAt: new Date().toISOString(), ...overview });
}
