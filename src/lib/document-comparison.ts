export const DOCUMENT_FIELDS = [
  ["vendorName", "Vendor"], ["billFrom", "Bill from"], ["billTo", "Bill to"], ["invoiceNumber", "Invoice number"], ["invoiceDate", "Invoice date"],
  ["dueDate", "Due date"], ["currencyCode", "Currency"], ["invoiceAmount", "Invoice value before tax"],
  ["taxAmount", "Tax"], ["totalPayable", "Total payable"],
] as const;
export type DocumentField = (typeof DOCUMENT_FIELDS)[number][0];
export type DetectedValue = { value: string; evidence: string };
export type DocumentAnalysis = {
  version: 1; status: "read" | "partial" | "unreadable" | "unsupported" | "failed";
  engine: "local"; analyzedAt: string; note: string; fields: Partial<Record<DocumentField, DetectedValue>>;
};
export type ComparedValue = { field: DocumentField; label: string; detected: string; entered: string; evidence: string; matches: boolean };

function canonicalAmount(value: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return value.trim();
  const [rawWhole, rawFraction = ""] = value.split(".");
  return `${rawWhole.replace(/^0+(?=\d)/, "")}.${rawFraction.replace(/0+$/, "")}`;
}
export function compareDocumentFields(analysis: DocumentAnalysis, entered: Partial<Record<DocumentField, string | null | undefined>>): ComparedValue[] {
  return DOCUMENT_FIELDS.flatMap(([field, label]) => {
    const detection = analysis.fields[field];
    if (!detection?.value) return [];
    const value = String(entered[field] ?? "").trim();
    const normalize = (v: string) => ["invoiceAmount", "taxAmount", "totalPayable"].includes(field)
      ? canonicalAmount(v) : v.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
    return [{ field, label, detected: detection.value, entered: value, evidence: detection.evidence, matches: value !== "" && normalize(value) === normalize(detection.value) }];
  });
}

export function isDocumentAnalysis(value: unknown): value is DocumentAnalysis {
  if (!value || typeof value !== "object") return false;
  const object = value as Record<string, unknown>;
  return object.version === 1 && object.engine === "local" && typeof object.status === "string" && !!object.fields && typeof object.fields === "object";
}
