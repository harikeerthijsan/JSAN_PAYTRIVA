"use client";

import { compareDocumentFields, type DocumentAnalysis, type DocumentField } from "@/lib/document-comparison";

type Props = { filename: string; analysis: DocumentAnalysis | null; values: Partial<Record<DocumentField, string | null | undefined>>; canApply?: (field: DocumentField, value: string) => boolean; onApply?: (field: DocumentField, value: string) => void; onEdit?: (field: DocumentField, value: string) => void };
export function DocumentComparison({ filename, analysis, values, canApply, onApply, onEdit }: Props) {
  const comparisons = analysis ? compareDocumentFields(analysis, values) : [];
  const differences = comparisons.filter((row) => !row.matches).length;
  return <section className="document-comparison" aria-label={`Document comparison for ${filename}`}>
    <h3>{filename}</h3>
    {!analysis ? <p>Not analyzed. Review this document manually.</p> : <>
      <p>{analysis.note}</p>
      {comparisons.length > 0 && <><p><strong>{differences ? `${differences} difference(s) to review` : "Detected fields match the entered values"}</strong> · Only extracted fields are compared.</p>
        <div className="table-responsive"><table className="document-comparison-table"><thead><tr><th>Field</th><th>Found in document</th><th>Entered in request</th><th>Review</th></tr></thead><tbody>
          {comparisons.map((row) => <tr key={row.field} className={row.matches ? "" : "document-comparison-difference"}><td>{row.label}</td><td>{row.detected}<small>Source: {row.evidence}</small></td><td>{onEdit && !["billTo", "currencyCode", "totalPayable"].includes(row.field) ? <input aria-label={`Request ${row.label}`} type={["invoiceDate", "dueDate"].includes(row.field) ? "date" : ["invoiceAmount", "taxAmount"].includes(row.field) ? "number" : "text"} step={["invoiceAmount", "taxAmount"].includes(row.field) ? "0.01" : undefined} value={row.entered} onChange={(event) => onEdit(row.field, event.target.value)} /> : row.entered || "Not entered"}</td><td>{row.matches ? "Match" : <>Different — review {onApply && canApply?.(row.field, row.detected) && <button type="button" className="button button-secondary" onClick={() => onApply(row.field, row.detected)} aria-label={`Use document value for ${row.label}`}>Use document value</button>}</>}</td></tr>)}
        </tbody></table></div></>}
      {!comparisons.length && <p>No values could be compared. This does not confirm the request is correct.</p>}
    </>}
  </section>;
}
