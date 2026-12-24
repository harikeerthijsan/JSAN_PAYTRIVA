import * as XLSX from "xlsx";
import { validateSubmission, type PaymentInput } from "@/lib/payment-validation";
import { cellToText, parseDate } from "@/lib/xlsx-cells";

// Bulk upload of payment requests from an Excel workbook. This file holds the parts that need no
// database (template, reading the file, checking each row), so they can be unit tested; the route
// loads the master lists, exchange rates and duplicate checks.

export const PAYMENT_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const PAYMENT_IMPORT_MAX_ROWS = 200;
export const PAYMENT_IMPORT_SHEET = "Requests";

type Column = { key: ColumnKey; header: string; required: boolean; hint: string; example: string };
export type ColumnKey =
  | "vendorName" | "description" | "billTo" | "billFrom" | "invoiceNumber" | "invoiceDate"
  | "serviceStartDate" | "serviceEndDate" | "currencyCode" | "invoiceAmount" | "taxAmount"
  | "dueDate" | "costCenter" | "project" | "invoiceFile";

export const PAYMENT_IMPORT_COLUMNS: Column[] = [
  { key: "vendorName", header: "Vendor name", required: true, hint: "Who is paid.", example: "Acme Supplies GmbH" },
  { key: "description", header: "Description", required: true, hint: "What the payment is for.", example: "Office supplies for December" },
  { key: "billTo", header: "Bill To entity", required: true, hint: "Name or code from the Lists sheet.", example: "" },
  { key: "billFrom", header: "Bill From", required: true, hint: "Who issued the invoice.", example: "Acme Supplies GmbH" },
  { key: "invoiceNumber", header: "Invoice number", required: true, hint: "As printed on the invoice.", example: "INV-2026-0042" },
  { key: "invoiceDate", header: "Invoice date", required: true, hint: "yyyy-mm-dd, not in the future.", example: "2026-12-20" },
  { key: "serviceStartDate", header: "Service period start", required: false, hint: "yyyy-mm-dd (optional).", example: "2026-12-01" },
  { key: "serviceEndDate", header: "Service period end", required: false, hint: "yyyy-mm-dd (optional).", example: "2026-12-31" },
  { key: "currencyCode", header: "Currency", required: true, hint: "Code from the Lists sheet, for example USD or EUR.", example: "EUR" },
  { key: "invoiceAmount", header: "Invoice amount", required: true, hint: "Number only, for example 1250.50.", example: "1250.50" },
  { key: "taxAmount", header: "Tax amount", required: false, hint: "Number only (optional).", example: "0" },
  { key: "dueDate", header: "Due date", required: true, hint: "yyyy-mm-dd, on or after the invoice date.", example: "2027-01-19" },
  { key: "costCenter", header: "Cost center", required: true, hint: "Code or name from the Lists sheet.", example: "" },
  { key: "project", header: "Project", required: true, hint: "Code or name from the Lists sheet.", example: "" },
  { key: "invoiceFile", header: "Invoice file name", required: false, hint: "The invoice file's name, for example INV-2026-0042.pdf. Pick the files when uploading; rows with their invoice are submitted, others are saved as drafts.", example: "INV-2026-0042.pdf" },
];

const DATE_KEYS = new Set<ColumnKey>(["invoiceDate", "serviceStartDate", "serviceEndDate", "dueDate"]);
const AMOUNT_KEYS = new Set<ColumnKey>(["invoiceAmount", "taxAmount"]);
const HEADER_BY_FIELD: Record<string, string> = {
  vendorName: "Vendor name", description: "Description", billToEntityId: "Bill To entity", billFrom: "Bill From",
  invoiceNumber: "Invoice number", invoiceDate: "Invoice date", serviceStartDate: "Service period start",
  serviceEndDate: "Service period end", currencyCode: "Currency", invoiceAmount: "Invoice amount", taxAmount: "Tax amount",
  dueDate: "Due date", costCenterId: "Cost center", projectId: "Project",
};

export type MasterLists = {
  entities: Array<{ id: string; name: string; code: string | null }>;
  costCenters: Array<{ id: string; name: string; code: string }>;
  projects: Array<{ id: string; name: string; code: string | null }>;
  currencies: Array<{ code: string; name: string; decimalPlaces: number }>;
};

export type RawImportRow = { rowNumber: number; values: Record<ColumnKey, string>; errors: Record<string, string> };

/** The template: instructions, the Requests sheet with one example row, and the accepted values. */
export function buildPaymentImportTemplate(lists: MasterLists): Buffer {
  const example = Object.fromEntries(PAYMENT_IMPORT_COLUMNS.map((column) => [column.key, column.example])) as Record<ColumnKey, string>;
  example.billTo = lists.entities[0]?.code ?? lists.entities[0]?.name ?? "";
  example.costCenter = lists.costCenters[0]?.code ?? "";
  example.project = lists.projects[0]?.code ?? lists.projects[0]?.name ?? "";
  const instructions = [
    ["PAYTRIVA payment requests: bulk upload"],
    [],
    ["1. Fill in the Requests sheet: one row per invoice. Delete the example row first."],
    ["2. Use the exact names or codes from the Lists sheet for Bill To entity, Cost center, Project and Currency."],
    ["3. Dates as yyyy-mm-dd (for example 2026-12-20). Amounts as numbers (for example 1250.50)."],
    ["4. Upload the file in PAYTRIVA, optionally with the invoice files. Check the preview, then confirm."],
    ["   Rows with their invoice file are submitted for review; rows without one are saved as drafts."],
    [`5. At most ${PAYMENT_IMPORT_MAX_ROWS} rows per file.`],
    [],
    ["Column", "Required", "What to enter"],
    ...PAYMENT_IMPORT_COLUMNS.map((column) => [column.header, column.required ? "Yes" : "No", column.hint]),
  ];
  const requests = [PAYMENT_IMPORT_COLUMNS.map((column) => column.header), PAYMENT_IMPORT_COLUMNS.map((column) => example[column.key])];
  const longest = Math.max(lists.entities.length, lists.costCenters.length, lists.projects.length, lists.currencies.length);
  const listRows: string[][] = [["Bill To entity", "Entity code", "", "Cost center code", "Cost center name", "", "Project code", "Project name", "", "Currency", "Currency name"]];
  for (let index = 0; index < longest; index += 1) {
    const entity = lists.entities[index];
    const center = lists.costCenters[index];
    const project = lists.projects[index];
    const currency = lists.currencies[index];
    listRows.push([
      entity?.name ?? "", entity?.code ?? "", "",
      center?.code ?? "", center?.name ?? "", "",
      project?.code ?? "", project?.name ?? "", "",
      currency?.code ?? "", currency?.name ?? "",
    ]);
  }
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(requests);
  sheet["!cols"] = PAYMENT_IMPORT_COLUMNS.map((column) => ({ wch: Math.max(14, column.header.length + 2) }));
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(instructions), "Instructions");
  XLSX.utils.book_append_sheet(workbook, sheet, PAYMENT_IMPORT_SHEET);
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(listRows), "Lists");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

function amountText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Up to 6 decimals, without floating-point noise such as 0.30000000000000004.
    return Number(value.toFixed(6)).toString();
  }
  return cellToText(value).replace(/[,\s]/g, "");
}

/** Read the Requests sheet (or the first sheet) into rows of text values. */
export function parsePaymentWorkbook(bytes: Uint8Array): { ok: true; rows: RawImportRow[] } | { ok: false; error: string } {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, { type: "array", cellDates: false });
  } catch {
    return { ok: false, error: "The file could not be read. Upload the Excel (.xlsx) template." };
  }
  const sheetName = workbook.SheetNames.includes(PAYMENT_IMPORT_SHEET) ? PAYMENT_IMPORT_SHEET : workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) return { ok: false, error: "The workbook has no worksheet." };
  const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  if (table.length < 2) return { ok: false, error: "The Requests sheet has no rows under the headings." };
  const headings = (table[0] as unknown[]).map((cell) => cellToText(cell).toLowerCase());
  const index = new Map<ColumnKey, number>();
  for (const column of PAYMENT_IMPORT_COLUMNS) {
    const at = headings.indexOf(column.header.toLowerCase());
    if (at >= 0) index.set(column.key, at);
    else if (column.required) return { ok: false, error: `The column "${column.header}" is missing. Download the template and use its headings.` };
  }
  const dataRows = table.slice(1);
  if (dataRows.length > PAYMENT_IMPORT_MAX_ROWS) return { ok: false, error: `The file has ${dataRows.length} rows. Upload at most ${PAYMENT_IMPORT_MAX_ROWS} at a time.` };

  const rows: RawImportRow[] = [];
  dataRows.forEach((cells, position) => {
    const values = {} as Record<ColumnKey, string>;
    const errors: Record<string, string> = {};
    for (const column of PAYMENT_IMPORT_COLUMNS) {
      const at = index.get(column.key);
      const cell = at === undefined ? null : (cells as unknown[])[at] ?? null;
      if (DATE_KEYS.has(column.key)) {
        const { iso, ambiguous } = parseDate(cell);
        if (ambiguous) errors[column.header] = "Use a date like 2026-12-20 (yyyy-mm-dd).";
        values[column.key] = iso ?? "";
      } else if (AMOUNT_KEYS.has(column.key)) {
        values[column.key] = amountText(cell);
      } else {
        values[column.key] = cellToText(cell);
      }
    }
    if (Object.values(values).every((value) => !value) && !Object.keys(errors).length) return; // an empty row
    rows.push({ rowNumber: position + 2, values, errors });
  });
  if (!rows.length) return { ok: false, error: "The Requests sheet has no filled-in rows." };
  return { ok: true, rows };
}

function findByNameOrCode<T extends { name: string; code: string | null }>(items: T[], text: string): T | undefined {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return undefined;
  return items.find((item) => item.code?.toLowerCase() === wanted) ?? items.find((item) => item.name.toLowerCase() === wanted);
}

/**
 * Turn one row into the same input the payment request form sends, and check it with the same
 * submission rules (the invoice file and exchange rate are checked separately).
 */
export function checkImportRow(row: RawImportRow, lists: MasterLists, now: Date): { input: PaymentInput; errors: Record<string, string> } {
  const { values } = row;
  const errors: Record<string, string> = { ...row.errors };
  const entity = findByNameOrCode(lists.entities, values.billTo);
  const center = findByNameOrCode(lists.costCenters, values.costCenter);
  const project = findByNameOrCode(lists.projects, values.project);
  const currency = lists.currencies.find((item) => item.code === values.currencyCode.trim().toUpperCase());
  if (values.billTo && !entity) errors["Bill To entity"] = `"${values.billTo}" is not an active entity. Use a name or code from the Lists sheet.`;
  if (values.costCenter && !center) errors["Cost center"] = `"${values.costCenter}" is not an active cost center.`;
  if (values.project && !project) errors.Project = `"${values.project}" is not an active project.`;
  if (values.currencyCode && !currency) errors.Currency = `"${values.currencyCode}" is not an accepted currency.`;
  for (const key of AMOUNT_KEYS) {
    const header = PAYMENT_IMPORT_COLUMNS.find((column) => column.key === key)!.header;
    if (values[key] && !/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/.test(values[key])) errors[header] = "Enter a number such as 1250.50.";
  }
  for (const column of PAYMENT_IMPORT_COLUMNS) {
    const value = values[column.key];
    const limit = column.key === "description" ? 2000 : column.key === "invoiceNumber" ? 100 : 200;
    if (value.length > limit) errors[column.header] = `Too long (at most ${limit} characters).`;
  }
  const input: PaymentInput = {
    action: "submit",
    vendorName: values.vendorName || undefined,
    description: values.description || undefined,
    billToEntityId: entity?.id ?? "",
    billFrom: values.billFrom || undefined,
    invoiceNumber: values.invoiceNumber || undefined,
    invoiceDate: values.invoiceDate || undefined,
    serviceStartDate: values.serviceStartDate || undefined,
    serviceEndDate: values.serviceEndDate || undefined,
    currencyCode: (currency?.code ?? "") as PaymentInput["currencyCode"],
    invoiceAmount: errors["Invoice amount"] ? undefined : values.invoiceAmount || undefined,
    taxAmount: errors["Tax amount"] ? undefined : values.taxAmount || undefined,
    dueDate: values.dueDate || undefined,
    costCenterId: center?.id ?? "",
    projectId: project?.id ?? "",
    invoiceDocumentId: "",
    attachmentIds: [],
  };
  const ruleErrors = validateSubmission(input, { currencyDecimals: currency?.decimalPlaces ?? 6, now, hasInvoiceDocument: true, hasExchangeRate: true });
  for (const [field, message] of Object.entries(ruleErrors)) {
    const header = HEADER_BY_FIELD[field] ?? field;
    // Keep the more specific message when the value was present but not recognised.
    if (!errors[header]) errors[header] = message;
  }
  return { input, errors };
}
