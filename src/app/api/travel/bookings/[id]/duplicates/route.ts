import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { TRAVEL_READ, TRAVEL_DRAFT, findDuplicateCandidates } from "@/lib/travel";

type RouteContext = { params: Promise<{ id: string }> };

// Return possible duplicate supplier bookings and traveler expenses for review. Candidates are
// restricted to the caller's own scope, so no inaccessible booking or traveler detail is exposed.
export async function GET(_request: Request, context: RouteContext) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!auth.user.permissions.includes(TRAVEL_READ) && !auth.user.permissions.includes(TRAVEL_DRAFT)) {
    return jsonError("You do not have permission to view travel bookings.", 403);
  }
  const { id } = await context.params;
  const booking = await db.travelBooking.findUnique({ where: { id }, include: { expenses: true } });
  if (!booking || booking.createdById !== auth.user.id) return jsonError("Travel booking not found.", 404);
  const candidates = await findDuplicateCandidates(db, auth.user.id, booking);
  return NextResponse.json(candidates);
}
