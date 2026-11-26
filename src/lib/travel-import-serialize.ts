import "server-only";
import type { TravelImportBatch, TravelImportRow } from "@/generated/prisma/client";

// Shared serialization for an import batch and its staged rows. Kept scoped to the batch owner by
// the callers; rows carry their per-row disposition, errors, and (after confirm) result IDs.
export function serializeImportRow(row: TravelImportRow) {
  const normalized = (row.normalized ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    sheetName: row.sheetName,
    sourceRowNumber: row.sourceRowNumber,
    disposition: row.disposition,
    errors: (row.errors ?? []) as Array<{ column: string | null; message: string }>,
    groupKey: row.groupKey,
    resultBookingId: row.resultBookingId,
    resultExpenseId: row.resultExpenseId,
    // A compact, non-sensitive projection for the preview table.
    preview: {
      supplierName: normalized.supplierName ?? null,
      bookingType: normalized.bookingType ?? null,
      bookingDate: normalized.bookingDate ?? null,
      travelerName: normalized.travelerName ?? null,
      projectCode: normalized.projectCode ?? null,
      expenseType: normalized.expenseType ?? null,
      currency: normalized.currency ?? null,
      amountLocal: normalized.amountLocal ?? null,
      amountUsd: normalized.amountUsd ?? null,
    },
  };
}

export function serializeImportBatch(batch: TravelImportBatch & { rows: TravelImportRow[] }) {
  const groups = new Map<string, number>();
  for (const row of batch.rows) groups.set(row.groupKey ?? row.id, (groups.get(row.groupKey ?? row.id) ?? 0) + 1);
  return {
    id: batch.id,
    status: batch.status,
    filename: batch.filename,
    templateVersion: batch.templateVersion,
    previewVersion: batch.previewVersion,
    rowCount: batch.rowCount,
    validCount: batch.validCount,
    errorCount: batch.errorCount,
    duplicateCount: batch.duplicateCount,
    proposedGroups: groups.size,
    confirmedAt: batch.confirmedAt?.toISOString() ?? null,
    summary: batch.summary ?? null,
    createdAt: batch.createdAt.toISOString(),
    rows: batch.rows.map(serializeImportRow),
  };
}
