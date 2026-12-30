"use client";

import { useState } from "react";
import { DocumentComparison } from "@/components/document-comparison";
import { LocalPaymentDocumentViewer, PaymentDocumentViewer } from "@/components/payment-document-viewer";
import { type DocumentAnalysis, type DocumentField } from "@/lib/document-comparison";

export type ReviewDocument = {
  key: string; filename: string; kind: "Invoice" | "Attachment";
  analysis: DocumentAnalysis | null; file?: File;
  document?: { id: string; filename: string; mimeType: string };
  status?: "queued" | "reading" | "failed" | "done";
};

type Props = {
  documents: ReviewDocument[];
  values: Partial<Record<DocumentField, string | null | undefined>>;
  canApply: (field: DocumentField, value: string) => boolean;
  onApply: (field: DocumentField, value: string) => void;
  onEdit: (field: DocumentField, value: string) => void;
  onRetry: (document: ReviewDocument) => void;
  busy: boolean;
};

export function PaymentDocumentReviewTabs({ documents, values, canApply, onApply, onEdit, onRetry, busy }: Props) {
  const [selectedKey, setSelectedKey] = useState("");
  const active = documents.find((document) => document.key === selectedKey) ?? documents[0];
  if (!active) return null;
  return <div className="payment-document-tabs">
    <div role="tablist" aria-label="Documents to review" className="payment-document-tab-list">
      {documents.map((document, index) => <button key={document.key} type="button" role="tab" id={`document-tab-${index}`} aria-controls={`document-panel-${index}`} aria-selected={document.key === active.key} tabIndex={document.key === active.key ? 0 : -1} onClick={() => setSelectedKey(document.key)} onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const next = (index + (event.key === "ArrowRight" ? 1 : -1) + documents.length) % documents.length;
        setSelectedKey(documents[next].key);
        globalThis.document.getElementById(`document-tab-${next}`)?.focus();
      }}>{document.kind}: {document.filename}{document.status === "reading" || document.status === "queued" ? " · Reading" : ""}</button>)}
    </div>
    <section role="tabpanel" id={`document-panel-${documents.indexOf(active)}`} aria-labelledby={`document-tab-${documents.indexOf(active)}`}>
      {active.file ? <LocalPaymentDocumentViewer key={active.key} file={active.file} /> : active.document ? <PaymentDocumentViewer key={active.key} document={active.document} /> : null}
      {(active.status === "queued" || active.status === "reading") && <p role="status">{active.status === "queued" ? "Waiting to read this document…" : "Reading this document locally…"}</p>}
      {active.status === "failed" && <p role="status">This document could not be read. Review it manually or try again.</p>}
      {active.file && /\.(pdf|jpe?g)$/i.test(active.file.name) && <button type="button" className="button button-secondary" disabled={busy || active.status === "reading" || active.status === "queued"} onClick={() => onRetry(active)}>Read this document again</button>}
      <DocumentComparison filename={active.filename} analysis={active.analysis} values={values} canApply={canApply} onApply={onApply} onEdit={onEdit} />
    </section>
  </div>;
}
