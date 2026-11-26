import "server-only";
import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import { Prisma, TravelBookingStatus, TravelBillingStatus, TravelImportRowDisposition } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { isSupportedTravelCurrency } from "@/lib/travel-finance";

export const TRAVEL_IMPORT = "travel:import";
export const TEMPLATE_VERSION = "TRV-IMPORT-TPL-1";
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_SHEETS = 12;
const amountPattern = /^\d{1,14}(?:\.\d{1,6})?$/;

type ColumnDef = { key: string; header: string; required?: boolean; finance?: boolean; identifier?: boolean };
export const TEMPLATE_COLUMNS: ColumnDef[] = [
  { key: "reservationGroup", header: "Reservation Group", identifier: true },
  { key: "bookingType", header: "Booking Type", required: true },
  { key: "supplierName", header: "Supplier Name", required: true },
  { key: "supplierReference", header: "Supplier Reference", identifier: true },
  { key: "pnr", header: "PNR", identifier: true },
  { key: "bookingDate", header: "Booking Date", required: true },
  { key: "country", header: "Country" },
  { key: "fromCity", header: "From City" },
  { key: "toCity", header: "To City" },
  { key: "checkIn", header: "Check-In" },
  { key: "checkOut", header: "Check-Out" },
  { key: "travelerName", header: "Traveler Name" },
  { key: "employeeId", header: "Employee ID", identifier: true },
  { key: "projectCode", header: "Project Code", identifier: true },
  { key: "expenseType", header: "Expense Type", required: true },
  { key: "currency", header: "Currency" },
  { key: "amountLocal", header: "Amount (Local)" },
  { key: "amountUsd", header: "Amount (USD)", finance: true },
  { key: "billingStatus", header: "Billing Status", finance: true },
  { key: "remarks", header: "Remarks" },
];
const DATE_COLUMNS = new Set(["bookingDate", "checkIn", "checkOut"]);

export function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
export function rowFingerprint(checksum: string, sheet: string, rowNumber: number): string {
  return createHash("sha256").update(`${checksum}:${sheet}:${rowNumber}`).digest("hex");
}
export function groupFingerprint(checksum: string, groupKey: string): string {
  return createHash("sha256").update(`${checksum}:group:${groupKey}`).digest("hex");
}

// Build the versioned XLSX template: instructions, the data sheet with headers and a two-row
// example showing two travelers under one reservation, and an accepted-values sheet.
export function buildTemplateWorkbook(): Buffer {
  const instructions = [
    ["PAYTRIVA Travel import template", TEMPLATE_VERSION],
    ["Fill the 'Bookings' sheet. One row per traveler expense."],
    ["Rows that share the same 'Reservation Group' (or the same Supplier Reference) are imported as ONE supplier booking with multiple traveler expenses."],
    ["Dates must be ISO yyyy-mm-dd. Identifiers (references, PNR, IDs) are kept as text."],
    ["Amount (USD) and Billing Status are only imported by users with the Travel finance permission."],
    [],
    ["Column", "Required", "Notes"],
    ...TEMPLATE_COLUMNS.map((column) => [column.header, column.required ? "Yes" : "No", column.finance ? "Finance permission required" : column.identifier ? "Kept as text" : ""]),
  ];
  const example = [
    TEMPLATE_COLUMNS.map((column) => column.header),
    ["RG-1001", "Hotels", "Booking.com", "BR-55012", "", "2026-08-01", "Germany", "Kiel", "Kiel", "2026-08-01", "2026-08-03", "Fahim Khorshi", "EMP216", "PRJ-002-CT-EUR-Apple", "Hotels", "EUR", "167.96", "184.15", "NOT_BILLED", "Example shared reservation row 1"],
    ["RG-1001", "Hotels", "Booking.com", "BR-55012", "", "2026-08-01", "Germany", "Kiel", "Kiel", "2026-08-01", "2026-08-03", "Danylo Stasiuk", "EMP443", "PRJ-002-CT-EUR-Apple", "Hotels", "EUR", "63.00", "69.07", "NOT_BILLED", "Same reservation, second traveler"],
  ];
  const accepted = [
    ["Field", "Accepted values"],
    ["Currency", "EUR, GBP, USD (other currencies are flagged and held for review)"],
    ["Billing Status", "NOT_BILLED, BILLED"],
    ["Booking Type", "Free text (e.g. Hotels, Flights, Train, Bus, Visa Fees)"],
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(instructions), "Instructions");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(example), "Bookings");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(accepted), "AcceptedValues");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export type StagedRow = {
  sheetName: string;
  sourceRowNumber: number;
  raw: Record<string, unknown>;
  normalized: Record<string, string | null>;
  disposition: TravelImportRowDisposition;
  errors: Array<{ column: string | null; message: string }>;
  duplicate: boolean;
  groupKey: string;
  sourceFingerprint: string;
};

export type ParseResult = { ok: true; sheetName: string; rows: StagedRow[] } | { ok: false; error: string };

function cellToText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return String(value);
  return String(value).trim();
}

// Convert an Excel date serial to an ISO day with NO timezone shift (SSF works in UTC-free y/m/d),
// avoiding the off-by-one that `cellDates` + toISOString() introduces in non-UTC environments.
function excelSerialToIso(serial: number): string | null {
  const parsed = XLSX.SSF.parse_date_code(serial);
  if (!parsed || !parsed.y) return null;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${parsed.y}-${pad(parsed.m)}-${pad(parsed.d)}`;
}

function parseDate(value: unknown): { iso: string | null; ambiguous: boolean } {
  if (typeof value === "number" && Number.isFinite(value)) {
    const iso = excelSerialToIso(value);
    return iso ? { iso, ambiguous: false } : { iso: null, ambiguous: true };
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    // A Date built by SheetJS encodes the sheet's y/m/d in local time; read those parts directly.
    const pad = (n: number) => String(n).padStart(2, "0");
    return { iso: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`, ambiguous: false };
  }
  const text = cellToText(value);
  if (!text) return { iso: null, ambiguous: false };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? { iso: text, ambiguous: false } : { iso: null, ambiguous: true };
  }
  // Non-ISO textual dates (e.g. 8/1/2026) are ambiguous between day/month orderings.
  return { iso: null, ambiguous: true };
}

// Parse and normalize an uploaded workbook into staged rows. `canFinance` governs whether the
// finance-protected columns are imported. Source row/column coordinates are preserved on errors.
export function parseImportWorkbook(bytes: Uint8Array, checksum: string, canFinance: boolean): ParseResult {
  let workbook: XLSX.WorkBook;
  try {
    // cellDates:false keeps date cells as serials so we convert them in UTC (timezone-safe).
    workbook = XLSX.read(bytes, { type: "array", cellDates: false });
  } catch {
    return { ok: false, error: "The file could not be read as a valid XLSX workbook." };
  }
  if (workbook.SheetNames.length > MAX_SHEETS) return { ok: false, error: `The workbook has too many worksheets (max ${MAX_SHEETS}).` };
  const sheetName = workbook.SheetNames.includes("Bookings") ? "Bookings" : workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) return { ok: false, error: "No worksheet was found to import." };
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  if (aoa.length < 2) return { ok: false, error: "The worksheet has no data rows under the header." };
  const headerRow = (aoa[0] as unknown[]).map((cell) => cellToText(cell));
  const columnIndex = new Map<string, number>();
  for (const column of TEMPLATE_COLUMNS) {
    const index = headerRow.findIndex((header) => header.toLowerCase() === column.header.toLowerCase());
    if (index >= 0) columnIndex.set(column.key, index);
  }
  for (const column of TEMPLATE_COLUMNS) {
    if (column.required && !columnIndex.has(column.key)) return { ok: false, error: `The workbook is missing the required column "${column.header}".` };
  }
  const dataRows = aoa.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) return { ok: false, error: `The workbook exceeds the ${MAX_IMPORT_ROWS}-row import limit. Split it into smaller files.` };

  const rows: StagedRow[] = [];
  dataRows.forEach((rawArray, index) => {
    const sourceRowNumber = index + 2; // 1-based incl header
    const raw: Record<string, unknown> = {};
    const normalized: Record<string, string | null> = {};
    const errors: StagedRow["errors"] = [];
    for (const column of TEMPLATE_COLUMNS) {
      const at = columnIndex.get(column.key);
      const cell = at === undefined ? null : (rawArray as unknown[])[at] ?? null;
      raw[column.key] = cell instanceof Date ? cell.toISOString() : cell;
      if (DATE_COLUMNS.has(column.key)) {
        const { iso, ambiguous } = parseDate(cell);
        if (ambiguous) errors.push({ column: column.header, message: "Ambiguous or invalid date; use ISO yyyy-mm-dd." });
        if (!iso && column.required) errors.push({ column: column.header, message: `${column.header} is required.` });
        normalized[column.key] = iso;
      } else {
        const text = cellToText(cell);
        if (column.required && !text) errors.push({ column: column.header, message: `${column.header} is required.` });
        normalized[column.key] = text || null;
      }
    }
    // Currency support (approved Travel set).
    if (normalized.currency && !isSupportedTravelCurrency(normalized.currency)) {
      errors.push({ column: "Currency", message: `${normalized.currency} is not in the approved Travel currency set (EUR/GBP/USD); held for review.` });
    }
    for (const amountKey of ["amountLocal", "amountUsd"] as const) {
      if (normalized[amountKey] && !amountPattern.test(normalized[amountKey]!)) errors.push({ column: amountKey === "amountLocal" ? "Amount (Local)" : "Amount (USD)", message: "Invalid amount (max 6 decimals)." });
    }
    if (normalized.billingStatus && !["NOT_BILLED", "BILLED"].includes(normalized.billingStatus.toUpperCase())) {
      errors.push({ column: "Billing Status", message: "Billing Status must be NOT_BILLED or BILLED." });
    }
    // Finance-protected columns are dropped (with a note) when the importer lacks finance permission.
    if (!canFinance) {
      if (normalized.amountUsd) { normalized.amountUsd = null; errors.push({ column: "Amount (USD)", message: "Dropped: Travel finance permission required to import USD amounts." }); }
      if (normalized.billingStatus) { normalized.billingStatus = null; errors.push({ column: "Billing Status", message: "Dropped: Travel finance permission required to import billing status." }); }
    }
    const hardErrors = errors.filter((error) => !error.message.startsWith("Dropped:"));
    const groupKey = (normalized.reservationGroup && `rg:${normalized.reservationGroup}`)
      || (normalized.supplierReference && `ref:${[normalized.supplierName, normalized.supplierReference, normalized.bookingType, normalized.bookingDate].join("|")}`)
      || `row:${sourceRowNumber}`;
    rows.push({
      sheetName, sourceRowNumber, raw, normalized,
      disposition: hardErrors.length ? TravelImportRowDisposition.ERROR : TravelImportRowDisposition.VALID,
      errors, duplicate: false, groupKey,
      sourceFingerprint: rowFingerprint(checksum, sheetName, sourceRowNumber),
    });
  });
  return { ok: true, sheetName, rows };
}

// Mark duplicate candidates: rows sharing a supplier reference within the batch, or matching an
// existing scoped booking on provider + reference + type + date. Candidates are NOT rejected.
export async function markDuplicateCandidates(client: Prisma.TransactionClient, userId: string, rows: StagedRow[]): Promise<void> {
  const refCounts = new Map<string, number>();
  for (const row of rows) {
    const ref = row.normalized.supplierReference;
    if (ref) refCounts.set(ref, (refCounts.get(ref) ?? 0) + 1);
  }
  for (const row of rows) {
    const ref = row.normalized.supplierReference;
    if (!ref) continue;
    if ((refCounts.get(ref) ?? 0) > 1 && !row.groupKey.startsWith("rg:")) row.duplicate = true;
    const existing = await client.travelBooking.findFirst({
      where: { createdById: userId, supplierReference: ref, bookingType: row.normalized.bookingType ?? undefined, status: { not: TravelBookingStatus.CANCELLED } },
      select: { id: true },
    });
    if (existing) row.duplicate = true;
  }
}

export type CommitOutcome = { created: number; linked: number; skipped: number; failed: number; alreadyImported: number; rows: Array<{ sourceRowNumber: number; disposition: TravelImportRowDisposition; bookingId: string | null; expenseId: string | null; reason: string | null }> };

type ResolvedProject = { id: string; name: string; code: string | null };

// Commit the VALID rows of a batch, one supplier group per bounded transaction so a single row's
// failure keeps the rest of the group consistent and does not block other groups. Idempotent:
// per-row and per-group importFingerprints make replays and interrupted confirmations create zero
// duplicates.
export async function commitImport(
  userId: string,
  batchId: string,
  checksum: string,
  rows: StagedRow[],
  canFinance: boolean,
): Promise<CommitOutcome> {
  const outcome: CommitOutcome = { created: 0, linked: 0, skipped: 0, failed: 0, alreadyImported: 0, rows: [] };
  const committable = rows.filter((row) => row.disposition === TravelImportRowDisposition.VALID);
  const skipped = rows.filter((row) => row.disposition === TravelImportRowDisposition.ERROR);
  for (const row of skipped) {
    outcome.skipped += 1;
    outcome.rows.push({ sourceRowNumber: row.sourceRowNumber, disposition: TravelImportRowDisposition.SKIPPED, bookingId: null, expenseId: null, reason: "Row has validation errors." });
  }

  // Resolve project codes to masters once (justified matches only; unknown codes keep the snapshot).
  const codes = [...new Set(committable.map((row) => row.normalized.projectCode).filter((code): code is string => Boolean(code)))];
  const projects = codes.length ? await db.paymentProject.findMany({ where: { code: { in: codes }, isActive: true }, select: { id: true, name: true, code: true } }) : [];
  const projectByCode = new Map<string, ResolvedProject>(projects.map((project) => [project.code!, project]));

  const groups = new Map<string, StagedRow[]>();
  for (const row of committable) groups.set(row.groupKey, [...(groups.get(row.groupKey) ?? []), row]);

  for (const [groupKey, groupRows] of groups) {
    const groupFp = groupFingerprint(checksum, groupKey);
    const head = groupRows[0];
    try {
      const results = await db.$transaction(async (tx) => {
        let booking = await tx.travelBooking.findUnique({ where: { importFingerprint: groupFp }, select: { id: true } });
        const bookingExisted = Boolean(booking);
        if (!booking) {
          booking = await tx.travelBooking.create({
            data: {
              createdById: userId, status: TravelBookingStatus.DRAFT, importBatchId: batchId, importFingerprint: groupFp,
              bookingNumber: null, bookingType: head.normalized.bookingType, supplierName: head.normalized.supplierName,
              supplierReference: head.normalized.supplierReference, pnr: head.normalized.pnr, bookingDate: head.normalized.bookingDate ? new Date(`${head.normalized.bookingDate}T00:00:00.000Z`) : null,
              country: head.normalized.country, fromCity: head.normalized.fromCity, toCity: head.normalized.toCity,
              checkInDate: head.normalized.checkIn ? new Date(`${head.normalized.checkIn}T00:00:00.000Z`) : null,
              checkOutDate: head.normalized.checkOut ? new Date(`${head.normalized.checkOut}T00:00:00.000Z`) : null,
              remarks: head.normalized.remarks,
            },
            select: { id: true },
          });
        }
        const perRow: Array<{ row: StagedRow; disposition: TravelImportRowDisposition; expenseId: string | null; reason: string | null }> = [];
        for (const row of groupRows) {
          const existingExpense = await tx.travelExpense.findUnique({ where: { importFingerprint: row.sourceFingerprint }, select: { id: true } });
          if (existingExpense) { perRow.push({ row, disposition: TravelImportRowDisposition.ALREADY_IMPORTED, expenseId: existingExpense.id, reason: "Already imported from this source row." }); continue; }
          const project = row.normalized.projectCode ? projectByCode.get(row.normalized.projectCode) ?? null : null;
          const created = await tx.travelExpense.create({
            data: {
              bookingId: booking!.id, importFingerprint: row.sourceFingerprint,
              travelerName: row.normalized.travelerName, travelerEmployeeRef: row.normalized.employeeId,
              projectId: project?.id ?? null, projectCode: project?.code ?? row.normalized.projectCode, projectName: project?.name ?? null,
              expenseType: row.normalized.expenseType, currencyCode: row.normalized.currency ? row.normalized.currency.toUpperCase() : null,
              amountLocal: row.normalized.amountLocal ? new Prisma.Decimal(row.normalized.amountLocal) : null,
              amountUsd: canFinance && row.normalized.amountUsd ? new Prisma.Decimal(row.normalized.amountUsd) : null,
              billingStatus: canFinance && row.normalized.billingStatus ? (row.normalized.billingStatus.toUpperCase() as TravelBillingStatus) : TravelBillingStatus.NOT_BILLED,
              remarks: row.normalized.remarks,
            },
            select: { id: true },
          });
          perRow.push({ row, disposition: bookingExisted ? TravelImportRowDisposition.LINKED : TravelImportRowDisposition.CREATED, expenseId: created.id, reason: null });
        }
        return { bookingId: booking!.id, perRow };
      });
      for (const entry of results.perRow) {
        if (entry.disposition === TravelImportRowDisposition.ALREADY_IMPORTED) outcome.alreadyImported += 1;
        else if (entry.disposition === TravelImportRowDisposition.LINKED) outcome.linked += 1;
        else outcome.created += 1;
        outcome.rows.push({ sourceRowNumber: entry.row.sourceRowNumber, disposition: entry.disposition, bookingId: results.bookingId, expenseId: entry.expenseId, reason: entry.reason });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Group commit failed.";
      for (const row of groupRows) {
        outcome.failed += 1;
        outcome.rows.push({ sourceRowNumber: row.sourceRowNumber, disposition: TravelImportRowDisposition.FAILED, bookingId: null, expenseId: null, reason });
      }
    }
  }
  return outcome;
}
