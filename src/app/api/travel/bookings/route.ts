import { NextResponse } from "next/server";
import { Prisma, TravelBookingStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission, requireUser } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_READ, TRAVEL_DRAFT, TRAVEL_READ_ALL, createBookingSchema, newBookingNumber, serializeBooking, serializeListItem } from "@/lib/travel";

const PAGE_SIZE_LIMIT = 50;
const bookingInclude = { expenses: { orderBy: { createdAt: "asc" as const } } };

// List the current user's readable travel drafts. Creator-scoped by least privilege: a user sees
// only bookings they created. Cross-user visibility is a Phase 0 unresolved decision (DR-A3).
export async function GET(request: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!auth.user.permissions.includes(TRAVEL_READ) && !auth.user.permissions.includes(TRAVEL_DRAFT)) {
    return jsonError("You do not have permission to view travel bookings.", 403);
  }
  const url = new URL(request.url);
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const pageSize = Math.min(PAGE_SIZE_LIMIT, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") ?? "20", 10) || 20));
  const search = url.searchParams.get("search")?.trim().slice(0, 100);
  const typeFilter = url.searchParams.get("type")?.trim().slice(0, 60);
  const statusValue = url.searchParams.get("status");
  const status = (Object.values(TravelBookingStatus) as string[]).includes(statusValue ?? "") ? (statusValue as TravelBookingStatus) : undefined;
  const sortParam = url.searchParams.get("sort");
  const direction = url.searchParams.get("direction") === "asc" ? "asc" : "desc";
  const sortField = sortParam === "bookingDate" || sortParam === "createdAt" ? sortParam : "updatedAt";
  // Org-wide readers (travel:read_all) list every employee's bookings; others are creator-scoped.
  const where: Prisma.TravelBookingWhereInput = {
    ...(auth.user.permissions.includes(TRAVEL_READ_ALL) ? {} : { createdById: auth.user.id }),
    ...(status ? { status } : {}),
    ...(typeFilter ? { bookingType: { contains: typeFilter, mode: "insensitive" } } : {}),
    ...(search
      ? {
          OR: [
            { supplierName: { contains: search, mode: "insensitive" } },
            { bookingNumber: { contains: search, mode: "insensitive" } },
            { supplierReference: { contains: search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const [total, bookings] = await Promise.all([
    db.travelBooking.count({ where }),
    db.travelBooking.findMany({
      where,
      // Stable ordering: chosen field first, tie-broken by id so pagination is deterministic.
      orderBy: [{ [sortField]: direction }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { _count: { select: { expenses: true } }, expenses: { select: { travelerUserId: true } } },
    }),
  ]);
  return NextResponse.json({
    items: bookings.map(serializeListItem),
    total,
    page,
    pageSize,
    pages: Math.ceil(total / pageSize),
  });
}

// Create a travel draft. Idempotent on (actor, clientRequestId): a replayed create returns the
// existing draft instead of creating a duplicate.
export async function POST(request: Request) {
  const access = await requirePermission(TRAVEL_DRAFT);
  if ("response" in access) return access.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = createBookingSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;

  const existing = await db.travelBooking.findFirst({
    where: { createdById: access.user.id, clientRequestId: input.clientRequestId },
    include: bookingInclude,
  });
  if (existing) return NextResponse.json(serializeBooking(existing), { status: 200 });

  const { ip, userAgent } = auditContext(request);
  try {
    const created = await db.$transaction(async (tx) => {
      const booking = await tx.travelBooking.create({
        data: {
          clientRequestId: input.clientRequestId,
          createdById: access.user.id,
          bookingNumber: input.bookingNumber?.trim() || newBookingNumber(),
          bookingType: input.bookingType?.trim() || null,
          supplierName: input.supplierName?.trim() || null,
          singleProjectEntry: input.singleProjectEntry ?? false,
        },
        include: bookingInclude,
      });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: "TRAVEL_BOOKING_CREATED",
        entityType: "TRAVEL_BOOKING",
        entityId: booking.id,
        summary: "Created a travel booking draft.",
        newValue: { status: booking.status },
        ip,
        userAgent,
      });
      return booking;
    });
    return NextResponse.json(serializeBooking(created), { status: 201 });
  } catch (error) {
    // A concurrent replay with the same key loses the unique race; return the winning draft.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await db.travelBooking.findFirst({
        where: { createdById: access.user.id, clientRequestId: input.clientRequestId },
        include: bookingInclude,
      });
      if (winner) return NextResponse.json(serializeBooking(winner), { status: 200 });
    }
    console.error("Travel booking creation failed.", error);
    return jsonError("The travel booking could not be created. Please try again.", 500);
  }
}
