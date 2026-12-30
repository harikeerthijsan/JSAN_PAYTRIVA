import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PaymentDocumentReviewTabs, type ReviewDocument } from "../../src/components/payment-document-review-tabs";
import { type DocumentAnalysis } from "../../src/lib/document-comparison";

const canvas = document.createElement("canvas");
canvas.width = 10; canvas.height = 10;
const jpegBytes = Uint8Array.from(atob(canvas.toDataURL("image/jpeg").split(",")[1]), (character) => character.charCodeAt(0));
const contents = "BT /F1 18 Tf 50 700 Td (Synthetic invoice) Tj ET";
const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`];
let pdfText = "%PDF-1.4\n"; const offsets = [0];
objects.forEach((object, index) => { offsets.push(pdfText.length); pdfText += `${index + 1} 0 obj\n${object}\nendobj\n`; });
const xref = pdfText.length; pdfText += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
for (const offset of offsets.slice(1)) pdfText += `${String(offset).padStart(10, "0")} 00000 n \n`;
pdfText += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const pdf = new File([pdfText], "invoice.pdf", { type: "application/pdf" });
const jpeg = new File([jpegBytes], "reference.jpg", { type: "image/jpeg" });
const analysis: DocumentAnalysis = { version: 1, status: "read", engine: "local", analyzedAt: "2026-12-30", note: "Synthetic data", fields: { invoiceNumber: { value: "DOC-123", evidence: "Invoice: DOC-123" } } };
const documents: ReviewDocument[] = [
  { key: "a", filename: pdf.name, kind: "Invoice", file: pdf, analysis },
  { key: "b", filename: jpeg.name, kind: "Attachment", file: jpeg, analysis },
];
function App() {
  const [value, setValue] = useState("USER-1");
  return <PaymentDocumentReviewTabs documents={documents} values={{ invoiceNumber: value }} canApply={() => true} onApply={(_, next) => setValue(next)} onEdit={(_, next) => setValue(next)} onRetry={() => undefined} busy={false} />;
}
createRoot(document.getElementById("root")!).render(<App />);
