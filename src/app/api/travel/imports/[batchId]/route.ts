import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { TRAVEL_IMPORT } from "@/lib/travel-import";
import { serializeImportBatch } from "@/lib/travel-import-serialize";

type RouteContext = { params: Promise<{ batchId: string }> };

// Read a staged/committed import batch and every row's disposition. Scoped to the batch owner.
export async function GET(_request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_IMPORT);
  if ("response" in access) return access.response;
  const { batchId } = await context.params;
  const batch = await db.travelImportBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { sourceRowNumber: "asc" } } } });
  if (!batch || batch.createdById !== access.user.id) return jsonError("Import batch not found.", 404);
  return NextResponse.json(serializeImportBatch(batch));
}
