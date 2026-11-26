import { NextResponse } from "next/server";
import { z } from "zod";
import { TravelImportRowDisposition } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE } from "@/lib/travel-finance";
import { TRAVEL_IMPORT, commitImport, type StagedRow } from "@/lib/travel-import";
import { serializeImportBatch } from "@/lib/travel-import-serialize";

type RouteContext = { params: Promise<{ batchId: string }> };
const confirmSchema = z.object({ previewVersion: z.number().int().min(1) });

// Confirm a previewed batch. Rechecks permission, preview version (stale -> 409), and commits in
// bounded per-group transactions. Idempotent: replays and interrupted confirmations create zero
// duplicate records because committed bookings/expenses carry unique import fingerprints.
export async function POST(request: Request, context: RouteContext) {
  const access = await requirePermission(TRAVEL_IMPORT);
  if ("response" in access) return access.response;
  if (!access.user.permissions.includes("travel:draft")) return jsonError("Travel draft (write) permission is required to confirm an import.", 403);
  const canFinance = access.user.permissions.includes(TRAVEL_FINANCE);
  let body: unknown;
  try { body = await request.json(); } catch { return jsonError("Request body must be valid JSON.", 400); }
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) return jsonError("Provide the preview version to confirm.", 400);
  const { batchId } = await context.params;

  const batch = await db.travelImportBatch.findUnique({ where: { id: batchId }, include: { rows: { orderBy: { sourceRowNumber: "asc" } } } });
  if (!batch || batch.createdById !== access.user.id) return jsonError("Import batch not found.", 404);
  if (parsed.data.previewVersion !== batch.previewVersion) return jsonError("This preview is out of date. Re-upload and review the file before confirming.", 409);

  // Reconstruct staged rows for commit. Duplicate candidates are committable (not rejected). Rows
  // with validation errors are never committed — including on a re-confirm/resume, where an earlier
  // confirm has already rewritten an ERROR row's disposition to SKIPPED. Rows already committed
  // (CREATED/LINKED/ALREADY_IMPORTED) and transiently FAILED rows are re-attempted; the unique
  // import fingerprints make the re-attempt a safe no-op for anything already committed.
  const nonCommittable = new Set<TravelImportRowDisposition>([TravelImportRowDisposition.ERROR, TravelImportRowDisposition.SKIPPED]);
  const stagedRows: StagedRow[] = batch.rows.map((row) => ({
    sheetName: row.sheetName,
    sourceRowNumber: row.sourceRowNumber,
    raw: {},
    normalized: (row.normalized ?? {}) as Record<string, string | null>,
    disposition: nonCommittable.has(row.disposition) ? TravelImportRowDisposition.ERROR : TravelImportRowDisposition.VALID,
    errors: [],
    duplicate: row.disposition === TravelImportRowDisposition.DUPLICATE_CANDIDATE,
    groupKey: row.groupKey ?? `row:${row.sourceRowNumber}`,
    sourceFingerprint: row.sourceFingerprint,
  }));

  const outcome = await commitImport(access.user.id, batchId, batch.fileChecksum, stagedRows, canFinance);

  // Persist each row's resulting disposition and lineage.
  for (const result of outcome.rows) {
    await db.travelImportRow.updateMany({
      where: { batchId, sourceRowNumber: result.sourceRowNumber },
      data: { disposition: result.disposition, resultBookingId: result.bookingId, resultExpenseId: result.expenseId },
    });
  }
  const status = outcome.failed > 0 && outcome.created + outcome.linked + outcome.alreadyImported > 0 ? "PARTIALLY_CONFIRMED" : outcome.failed > 0 && outcome.created + outcome.linked === 0 ? "FAILED" : "CONFIRMED";
  const { ip, userAgent } = auditContext(request);
  await db.$transaction(async (tx) => {
    await tx.travelImportBatch.update({ where: { id: batchId }, data: { status, confirmedAt: new Date(), summary: outcome as unknown as object } });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_IMPORT_CONFIRMED",
      entityType: "TRAVEL_IMPORT_BATCH", entityId: batchId,
      newValue: { status, created: outcome.created, linked: outcome.linked, skipped: outcome.skipped, failed: outcome.failed, alreadyImported: outcome.alreadyImported },
      ip, userAgent,
    });
  });

  const full = await db.travelImportBatch.findUniqueOrThrow({ where: { id: batchId }, include: { rows: { orderBy: { sourceRowNumber: "asc" } } } });
  return NextResponse.json({ outcome, batch: serializeImportBatch(full) });
}
