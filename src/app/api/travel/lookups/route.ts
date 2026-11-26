import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { TRAVEL_READ, TRAVEL_DRAFT, lookupLimit } from "@/lib/travel";

// Bounded, scoped lookups for the reservation editor's employee and project selectors.
// Only active records are searched, and only the fields needed for selection are returned.
export async function GET(request: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!auth.user.permissions.includes(TRAVEL_READ) && !auth.user.permissions.includes(TRAVEL_DRAFT)) {
    return jsonError("You do not have permission to use Travel Management.", 403);
  }
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const query = url.searchParams.get("q")?.trim().slice(0, 80) ?? "";

  if (kind === "employee") {
    const employees = await db.user.findMany({
      where: {
        isActive: true,
        ...(query
          ? { OR: [{ fullName: { contains: query, mode: "insensitive" } }, { email: { contains: query, mode: "insensitive" } }] }
          : {}),
      },
      select: { id: true, fullName: true, email: true },
      orderBy: { fullName: "asc" },
      take: lookupLimit,
    });
    return NextResponse.json({ items: employees });
  }

  if (kind === "project") {
    const projects = await db.paymentProject.findMany({
      where: {
        isActive: true,
        ...(query
          ? { OR: [{ name: { contains: query, mode: "insensitive" } }, { code: { contains: query, mode: "insensitive" } }] }
          : {}),
      },
      select: { id: true, name: true, code: true },
      orderBy: { name: "asc" },
      take: lookupLimit,
    });
    return NextResponse.json({ items: projects });
  }

  return jsonError("Specify a valid lookup kind.", 400);
}
