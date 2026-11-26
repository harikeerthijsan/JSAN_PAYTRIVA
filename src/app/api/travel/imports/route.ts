import { NextResponse } from "next/server";
import { Prisma, TravelImportRowDisposition } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAudit } from "@/lib/audit";
import { TRAVEL_FINANCE } from "@/lib/travel-finance";
import { TRAVEL_IMPORT, TEMPLATE_VERSION, MAX_IMPORT_BYTES, checksumOf, parseImportWorkbook, markDuplicateCandidates } from "@/lib/travel-import";
import { serializeImportBatch } from "@/lib/travel-import-serialize";

// Upload a workbook and stage a PREVIEW batch (normalize, validate, group, flag duplicates). No
// records are committed here. Scoped to the uploader; finance-protected columns are only parsed for
// users with the Travel finance permission.
export async function POST(request: Request) {
  const access = await requirePermission(TRAVEL_IMPORT);
  if ("response" in access) return access.response;
  const canFinance = access.user.permissions.includes(TRAVEL_FINANCE);
  let form: FormData;
  try { form = await request.formData(); } catch { return jsonError("The uploaded form data could not be read.", 400); }
  const file = form.get("file");
  if (!(file instanceof File)) return jsonError("Choose an XLSX workbook to import.", 400);
  if (file.size < 1 || file.size > MAX_IMPORT_BYTES) return jsonError(`The file must be between 1 byte and ${Math.floor(MAX_IMPORT_BYTES / 1024 / 1024)} MB.`, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const checksum = checksumOf(bytes);
  const parsed = parseImportWorkbook(bytes, checksum, canFinance);
  if (!parsed.ok) return jsonError(parsed.error, 400);

  await markDuplicateCandidates(db, access.user.id, parsed.rows);
  const validCount = parsed.rows.filter((row) => row.disposition === TravelImportRowDisposition.VALID).length;
  const errorCount = parsed.rows.filter((row) => row.disposition === TravelImportRowDisposition.ERROR).length;
  const duplicateCount = parsed.rows.filter((row) => row.duplicate).length;

  const { ip, userAgent } = auditContext(request);
  const batch = await db.$transaction(async (tx) => {
    const created = await tx.travelImportBatch.create({
      data: {
        status: "PREVIEW", filename: file.name.slice(0, 200), fileChecksum: checksum, templateVersion: TEMPLATE_VERSION,
        rowCount: parsed.rows.length, validCount, errorCount, duplicateCount, createdById: access.user.id,
      },
    });
    await tx.travelImportRow.createMany({
      data: parsed.rows.map((row) => ({
        batchId: created.id, sheetName: row.sheetName, sourceRowNumber: row.sourceRowNumber,
        rawValues: row.raw as Prisma.InputJsonValue,
        normalized: row.normalized as Prisma.InputJsonValue,
        disposition: row.duplicate && row.disposition === TravelImportRowDisposition.VALID ? TravelImportRowDisposition.DUPLICATE_CANDIDATE : row.disposition,
        errors: row.errors as Prisma.InputJsonValue,
        groupKey: row.groupKey, sourceFingerprint: row.sourceFingerprint,
      })),
    });
    await recordAudit(tx, {
      actorId: access.user.id, actorName: access.user.fullName, action: "TRAVEL_IMPORT_PREVIEWED",
      entityType: "TRAVEL_IMPORT_BATCH", entityId: created.id,
      newValue: { filename: created.filename, rows: parsed.rows.length, valid: validCount, errors: errorCount, duplicates: duplicateCount },
      ip, userAgent,
    });
    return created;
  });
  const full = await db.travelImportBatch.findUniqueOrThrow({ where: { id: batch.id }, include: { rows: { orderBy: { sourceRowNumber: "asc" } } } });
  return NextResponse.json(serializeImportBatch(full), { status: 201 });
}
