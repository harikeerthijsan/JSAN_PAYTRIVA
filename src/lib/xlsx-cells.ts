import * as XLSX from "xlsx";

// Reading Excel cells the same way in every import (travel bookings, payment requests).

export function cellToText(value: unknown): string {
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

export function parseDate(value: unknown): { iso: string | null; ambiguous: boolean } {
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
