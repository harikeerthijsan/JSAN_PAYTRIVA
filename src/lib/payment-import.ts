import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import { validateSubmission, type PaymentInput } from "@/lib/payment-validation";
import { cellToText, parseDate } from "@/lib/xlsx-cells";

// Bulk upload of payment requests from an Excel workbook. This file holds the parts that need no
// database (template, reading the file, checking each row), so they can be unit tested; the route
// loads the master lists, exchange rates and duplicate checks.

export const PAYMENT_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const PAYMENT_IMPORT_MAX_ROWS = 200;
export const PAYMENT_IMPORT_SHEET = "Payment requests";
/** Sample rows in the template carry this invoice number prefix; a row still holding it is refused. */
export const SAMPLE_INVOICE_PREFIX = "SAMPLE-";
const TEMPLATE_ROWS = PAYMENT_IMPORT_MAX_ROWS + 1; // heading + rows with dropdowns and formats

type Column = { key: ColumnKey; header: string; required: boolean; hint: string; width: number; aliases?: string[] };
export type ColumnKey =
  | "vendorName" | "description" | "billTo" | "billFrom" | "invoiceNumber" | "invoiceDate"
  | "serviceStartDate" | "serviceEndDate" | "currencyCode" | "invoiceAmount" | "taxAmount"
  | "dueDate" | "costCenter" | "project" | "invoiceFile";

// Same order and names as the New request form.
export const PAYMENT_IMPORT_COLUMNS: Column[] = [
  { key: "vendorName", header: "Vendor / merchant / driver name", required: true, width: 30, hint: "Who is paid.", aliases: ["Vendor name"] },
  { key: "invoiceNumber", header: "Invoice number", required: true, width: 18, hint: "As printed on the invoice." },
  { key: "description", header: "Payment description", required: true, width: 36, hint: "What the payment is for.", aliases: ["Description"] },
  { key: "billTo", header: "Bill To entity", required: true, width: 28, hint: "Pick from the list." },
  { key: "billFrom", header: "Bill From", required: true, width: 26, hint: "Who issued the invoice." },
  { key: "invoiceDate", header: "Invoice date", required: true, width: 15, hint: "A date, not in the future." },
  { key: "serviceStartDate", header: "Service start date", required: false, width: 17, hint: "Optional.", aliases: ["Service period start"] },
  { key: "serviceEndDate", header: "Service end date", required: false, width: 17, hint: "Optional.", aliases: ["Service period end"] },
  { key: "currencyCode", header: "Invoice currency", required: true, width: 16, hint: "Pick from the list.", aliases: ["Currency"] },
  { key: "invoiceAmount", header: "Invoice value", required: true, width: 15, hint: "Amount on the invoice, for example 1250.50.", aliases: ["Invoice amount"] },
  { key: "taxAmount", header: "Tax amount", required: false, width: 13, hint: "Optional." },
  { key: "dueDate", header: "Due date", required: true, width: 15, hint: "On or after the invoice date." },
  { key: "costCenter", header: "Cost center", required: true, width: 28, hint: "Pick from the list." },
  { key: "project", header: "Project name", required: true, width: 30, hint: "Pick from the list.", aliases: ["Project"] },
  { key: "invoiceFile", header: "Invoice file name", required: false, width: 26, hint: "Optional. The invoice file's name, for example INV-0042.pdf. Select the files when you upload this sheet: rows with their invoice are submitted for review, the others are saved as drafts." },
];

const DATE_KEYS = new Set<ColumnKey>(["invoiceDate", "serviceStartDate", "serviceEndDate", "dueDate"]);
const AMOUNT_KEYS = new Set<ColumnKey>(["invoiceAmount", "taxAmount"]);
/** Column heading by column key, for error messages. */
export const HEADER = Object.fromEntries(PAYMENT_IMPORT_COLUMNS.map((column) => [column.key, column.header])) as Record<ColumnKey, string>;
// Form field names (as the submission rules report them) to column headings.
const HEADER_BY_FIELD: Record<string, string> = {
  vendorName: HEADER.vendorName, description: HEADER.description, billToEntityId: HEADER.billTo, billFrom: HEADER.billFrom,
  invoiceNumber: HEADER.invoiceNumber, invoiceDate: HEADER.invoiceDate, serviceStartDate: HEADER.serviceStartDate,
  serviceEndDate: HEADER.serviceEndDate, currencyCode: HEADER.currencyCode, invoiceAmount: HEADER.invoiceAmount,
  taxAmount: HEADER.taxAmount, dueDate: HEADER.dueDate, costCenterId: HEADER.costCenter, projectId: HEADER.project,
};

export type MasterLists = {
  entities: Array<{ id: string; name: string; code: string | null }>;
  costCenters: Array<{ id: string; name: string; code: string }>;
  projects: Array<{ id: string; name: string; code: string | null }>;
  currencies: Array<{ code: string; name: string; decimalPlaces: number }>;
};

export type RawImportRow = { rowNumber: number; values: Record<ColumnKey, string>; errors: Record<string, string> };

/** The text shown in the dropdowns, which the checker also accepts. */
export function masterLabel(item: { name: string; code: string | null }): string {
  return item.code ? `${item.code} – ${item.name}` : item.name;
}

type RangeValidations = { add(range: string, validation: ExcelJS.DataValidation): void };
const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E79" } };
const OPTIONAL_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B7A99" } };

function columnLetter(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * The template: a "Payment requests" sheet to fill in (no example data, dropdowns for the lists,
 * date and number formats), a "How to fill in" sheet, and the "Lists" the dropdowns use.
 */
export async function buildPaymentImportTemplate(lists: MasterLists): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "PAYTRIVA";
  const sheet = book.addWorksheet(PAYMENT_IMPORT_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const guide = book.addWorksheet("How to fill in");
  const listSheet = book.addWorksheet("Lists");

  // Lists for the dropdowns, one column each.
  const listColumns: Array<{ title: string; values: string[] }> = [
    { title: "Bill To entity", values: lists.entities.map((item) => item.name) },
    { title: "Invoice currency", values: lists.currencies.map((item) => item.code) },
    { title: "Cost center", values: lists.costCenters.map(masterLabel) },
    { title: "Project name", values: lists.projects.map(masterLabel) },
  ];
  listColumns.forEach((column, index) => {
    listSheet.getColumn(index + 1).width = 36;
    const head = listSheet.getCell(1, index + 1);
    head.value = column.title;
    head.font = { bold: true, color: { argb: "FFFFFFFF" } };
    head.fill = HEADER_FILL;
    column.values.forEach((value, row) => { listSheet.getCell(row + 2, index + 1).value = value; });
  });
  const listRange = (title: string) => {
    const at = listColumns.findIndex((column) => column.title === title);
    const count = Math.max(1, listColumns[at].values.length);
    const letter = columnLetter(at);
    return `'Lists'!$${letter}$2:$${letter}$${count + 1}`;
  };

  // The sheet to fill in.
  sheet.columns = PAYMENT_IMPORT_COLUMNS.map((column) => ({ header: column.required ? `${column.header} *` : column.header, key: column.key, width: column.width }));
  const heading = sheet.getRow(1);
  heading.height = 32;
  PAYMENT_IMPORT_COLUMNS.forEach((column, index) => {
    const cell = heading.getCell(index + 1);
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = column.required ? HEADER_FILL : OPTIONAL_FILL;
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.note = column.hint;
  });
  const validations = (sheet as unknown as { dataValidations: RangeValidations }).dataValidations;
  PAYMENT_IMPORT_COLUMNS.forEach((column, index) => {
    const letter = columnLetter(index);
    const range = `${letter}2:${letter}${TEMPLATE_ROWS}`;
    const list = { billTo: "Bill To entity", currencyCode: "Invoice currency", costCenter: "Cost center", project: "Project name" }[column.key as string];
    if (list) {
      validations.add(range, { type: "list", allowBlank: true, formulae: [listRange(list)], showErrorMessage: true, errorStyle: "error", errorTitle: column.header, error: "Pick a value from the list." });
    } else if (DATE_KEYS.has(column.key)) {
      sheet.getColumn(index + 1).numFmt = "dd-mmm-yyyy";
      validations.add(range, { type: "date", operator: "greaterThan", allowBlank: true, formulae: [new Date(Date.UTC(2000, 0, 1))], showErrorMessage: true, errorTitle: column.header, error: "Enter a date, for example 20-Dec-2026." });
    } else if (AMOUNT_KEYS.has(column.key)) {
      sheet.getColumn(index + 1).numFmt = "#,##0.00";
      validations.add(range, { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: column.header, error: "Enter an amount, for example 1250.50." });
    } else {
      sheet.getColumn(index + 1).numFmt = "@"; // text, so invoice numbers such as 00042 keep their zeros
    }
  });

  // Two sample rows, with real list values, for the user to overwrite.
  const pick = <T,>(items: T[], at: number) => items[Math.min(at, items.length - 1)];
  const currency = (at: number) => pick(lists.currencies, at)?.code ?? "";
  const samples: Array<Partial<Record<ColumnKey, ExcelJS.CellValue>>> = [
    {
      vendorName: "Example Supplier Ltd", invoiceNumber: `${SAMPLE_INVOICE_PREFIX}001`, description: "Office supplies for December",
      billTo: pick(lists.entities, 0)?.name ?? "", billFrom: "Example Supplier Ltd",
      invoiceDate: new Date(Date.UTC(2026, 11, 1)), serviceStartDate: new Date(Date.UTC(2026, 11, 1)), serviceEndDate: new Date(Date.UTC(2026, 11, 31)),
      currencyCode: currency(0), invoiceAmount: 1250.5, taxAmount: 0, dueDate: new Date(Date.UTC(2026, 11, 31)),
      costCenter: lists.costCenters[0] ? masterLabel(lists.costCenters[0]) : "", project: lists.projects[0] ? masterLabel(lists.projects[0]) : "",
      invoiceFile: `${SAMPLE_INVOICE_PREFIX}001.pdf`,
    },
    {
      vendorName: "Example Travels", invoiceNumber: `${SAMPLE_INVOICE_PREFIX}002`, description: "Taxi to client site",
      billTo: pick(lists.entities, 1)?.name ?? "", billFrom: "Example Travels",
      invoiceDate: new Date(Date.UTC(2026, 11, 5)), currencyCode: currency(1), invoiceAmount: 80, dueDate: new Date(Date.UTC(2027, 0, 4)),
      costCenter: lists.costCenters.length ? masterLabel(pick(lists.costCenters, 1)) : "", project: lists.projects.length ? masterLabel(pick(lists.projects, 1)) : "",
    },
  ];
  samples.forEach((sample, index) => {
    PAYMENT_IMPORT_COLUMNS.forEach((column, at) => {
      const cell = sheet.getCell(index + 2, at + 1);
      const value = sample[column.key];
      if (value !== undefined && value !== "") cell.value = value;
      cell.font = { color: { argb: "FF7A7A7A" }, italic: true };
    });
  });

  // How to fill in.
  guide.getColumn(1).width = 34;
  guide.getColumn(2).width = 12;
  guide.getColumn(3).width = 90;
  const lines: Array<string[]> = [
    ["Payment requests: bulk upload"],
    [],
    ["1. Fill in the \"Payment requests\" sheet, one row per invoice. Rows 2 and 3 are samples (grey): type over them with your invoices, or delete them."],
    ["2. Columns marked * are required. Bill To entity, currency, cost center and project: pick from the dropdown."],
    [`3. At most ${PAYMENT_IMPORT_MAX_ROWS} rows per file.`],
    ["4. In PAYTRIVA: Payment requests → Bulk upload. Choose this file and, if you have them, the invoice files."],
    ["5. Check the preview. Rows with problems are shown in red with the reason; fix them here and upload again."],
    ["6. Confirm. Rows with their invoice file are submitted for review; the others are saved as drafts to finish later."],
    [],
    ["Column", "Required", "What to enter"],
    ...PAYMENT_IMPORT_COLUMNS.map((column): [string, string, string] => [column.header, column.required ? "Yes" : "No", column.hint]),
  ];
  lines.forEach((line, index) => {
    const row = guide.getRow(index + 1);
    line.forEach((value, column) => { if (value !== undefined) row.getCell(column + 1).value = value; });
  });
  guide.getCell("A1").font = { bold: true, size: 14 };
  const tableHead = guide.getRow(10);
  [1, 2, 3].forEach((column) => { const cell = tableHead.getCell(column); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.fill = HEADER_FILL; });
  for (let row = 11; row <= lines.length; row += 1) guide.getCell(row, 3).alignment = { wrapText: true, vertical: "top" };

  return Buffer.from(await book.xlsx.writeBuffer());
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
  // "Requests" was the sheet's name in the first template; keep accepting it.
  const sheetName = [PAYMENT_IMPORT_SHEET, "Requests"].find((name) => workbook.SheetNames.includes(name)) ?? workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) return { ok: false, error: "The workbook has no worksheet." };
  const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  if (table.length < 2) return { ok: false, error: "The \"Payment requests\" sheet has no rows under the headings. Fill in at least one row." };
  const headings = (table[0] as unknown[]).map((cell) => headingText(cellToText(cell)));
  const index = new Map<ColumnKey, number>();
  for (const column of PAYMENT_IMPORT_COLUMNS) {
    const at = headings.findIndex((text) => [column.header, ...(column.aliases ?? [])].some((name) => headingText(name) === text));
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
        if (ambiguous) errors[column.header] = "Enter a real date, for example 20-Dec-2026.";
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
  if (!rows.length) return { ok: false, error: "The \"Payment requests\" sheet has no filled-in rows." };
  return { ok: true, rows };
}

/** A heading without the required mark and case, so "Invoice date *" matches "Invoice date". */
function headingText(text: string): string {
  return text.replace(/\*/g, "").replace(/\(optional\)/i, "").trim().toLowerCase();
}

/** Accepts the dropdown text ("CODE – Name"), the code, or the name. */
function findByNameOrCode<T extends { name: string; code: string | null }>(items: T[], text: string): T | undefined {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return undefined;
  return items.find((item) => masterLabel(item).toLowerCase() === wanted)
    ?? items.find((item) => item.code?.toLowerCase() === wanted)
    ?? items.find((item) => item.name.toLowerCase() === wanted);
}

/**
 * Turn one row into the same input the payment request form sends, and check it with the same
 * submission rules (the invoice file and exchange rate are checked separately).
 */
export function checkImportRow(row: RawImportRow, lists: MasterLists, now: Date): { input: PaymentInput; errors: Record<string, string> } {
  const { values } = row;
  const errors: Record<string, string> = { ...row.errors };
  if (values.invoiceNumber.trim().toUpperCase().startsWith(SAMPLE_INVOICE_PREFIX)) {
    errors[HEADER.invoiceNumber] = "This is a sample row from the template. Type over it with a real invoice or delete it.";
  }
  const entity = findByNameOrCode(lists.entities, values.billTo);
  const center = findByNameOrCode(lists.costCenters, values.costCenter);
  const project = findByNameOrCode(lists.projects, values.project);
  const currency = lists.currencies.find((item) => item.code === values.currencyCode.trim().slice(0, 3).toUpperCase());
  if (values.billTo && !entity) errors[HEADER.billTo] = `"${values.billTo}" is not an active entity. Pick one from the dropdown.`;
  if (values.costCenter && !center) errors[HEADER.costCenter] = `"${values.costCenter}" is not an active cost center. Pick one from the dropdown.`;
  if (values.project && !project) errors[HEADER.project] = `"${values.project}" is not an active project. Pick one from the dropdown.`;
  if (values.currencyCode && !currency) errors[HEADER.currencyCode] = `"${values.currencyCode}" is not an accepted currency.`;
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
    invoiceAmount: errors[HEADER.invoiceAmount] ? undefined : values.invoiceAmount || undefined,
    taxAmount: errors[HEADER.taxAmount] ? undefined : values.taxAmount || undefined,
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
