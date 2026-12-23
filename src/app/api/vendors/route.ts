import { NextResponse } from "next/server";
import { PaymentStatus } from "@/generated/prisma/client";
import { requireUser } from "@/lib/api";
import { db } from "@/lib/db";
import { normalizeVendorName } from "@/lib/payment-calculations";

/**
 * Vendor names already used on submitted payment requests, one entry per vendor: spelling
 * variants ("Acme Ltd", "ACME Limited") are merged and the most-used spelling is returned. The
 * payment form offers these as suggestions so the same vendor is written the same way.
 */
export async function GET() {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;

  const groups = await db.paymentRequest.groupBy({
    by: ["vendorName"],
    where: { vendorName: { not: null }, status: { notIn: [PaymentStatus.DRAFT] } },
    _count: { _all: true },
    _max: { createdAt: true },
    orderBy: { _count: { vendorName: "desc" } },
    take: 2000,
  });

  const vendors = new Map<string, { name: string; uses: number; best: number; lastUsedAt: Date | null }>();
  for (const group of groups) {
    const name = group.vendorName?.trim();
    if (!name) continue;
    const key = normalizeVendorName(name);
    if (!key) continue;
    const uses = group._count._all;
    const current = vendors.get(key);
    if (!current) {
      vendors.set(key, { name, uses, best: uses, lastUsedAt: group._max.createdAt });
      continue;
    }
    current.uses += uses;
    if (uses > current.best) { current.name = name; current.best = uses; }
    if (group._max.createdAt && (!current.lastUsedAt || group._max.createdAt > current.lastUsedAt)) current.lastUsedAt = group._max.createdAt;
  }

  const items = [...vendors.entries()]
    .map(([key, vendor]) => ({ key, name: vendor.name, uses: vendor.uses }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
    .slice(0, 1000);
  return NextResponse.json({ vendors: items }, { headers: { "Cache-Control": "private, max-age=300" } });
}
