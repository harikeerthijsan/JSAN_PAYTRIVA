"use client";

import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { toast, useToastState } from "@/components/toast";

type ImportRow = {
  sourceRowNumber: number;
  disposition: string;
  errors: Array<{ column: string | null; message: string }>;
  resultBookingId: string | null;
  preview: { supplierName: string | null; bookingType: string | null; bookingDate: string | null; travelerName: string | null; projectCode: string | null; expenseType: string | null; amountLocal: string | null };
};
type Batch = {
  id: string; status: string; filename: string; templateVersion: string; previewVersion: number;
  rowCount: number; validCount: number; errorCount: number; duplicateCount: number; proposedGroups: number;
  summary: { created: number; linked: number; skipped: number; failed: number; alreadyImported: number } | null;
  rows: ImportRow[];
};

export function TravelImportPanel({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useToastState("error");
  const inputRef = useRef<HTMLInputElement | null>(null);

  function downloadTemplate() {
    const anchor = document.createElement("a");
    anchor.href = "/api/travel/imports/template";
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function upload(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/travel/imports", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to preview the import.");
      setBatch(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to preview the import.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function confirm() {
    if (!batch) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/travel/imports/${batch.id}/confirm`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ previewVersion: batch.previewVersion }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to confirm the import.");
      setBatch(data.batch);
      toast.success("Import complete. The bookings were created.");
      onImported();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to confirm the import.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel travel-import">
      <button type="button" className="travel-import-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Upload size={15} /> Import from Excel {open ? "▾" : "▸"}
      </button>
      {open && (
        <div className="travel-import-body">
          <div className="travel-import-actions">
            <button className="button button-secondary" type="button" onClick={downloadTemplate}><Download size={14} /> Download template</button>
            <label className="button button-secondary" aria-busy={busy}><Upload size={14} /> {busy ? "Checking the file…" : "Upload workbook"}<input ref={inputRef} type="file" hidden accept=".xlsx" onChange={(event) => void upload(event.target.files?.[0] ?? null)} /></label>
          </div>
          {error && <div className="payment-alert" role="alert">{error}</div>}
          {batch && (
            <div className="travel-import-preview">
              <div className="travel-import-stats">
                <span><strong>{batch.rowCount}</strong> rows</span>
                <span><strong>{batch.validCount}</strong> valid</span>
                <span><strong>{batch.errorCount}</strong> errors</span>
                <span><strong>{batch.duplicateCount}</strong> duplicate candidates</span>
                <span><strong>{batch.proposedGroups}</strong> proposed bookings</span>
                <span className={`status-pill status-pill-${batch.status === "PREVIEW" ? "draft" : batch.status === "CONFIRMED" ? "finalized" : "cancelled"}`}>{batch.status}</span>
              </div>
              {batch.summary && (
                <p className="travel-findings travel-findings-ok">Outcome: {batch.summary.created} created · {batch.summary.linked} linked · {batch.summary.alreadyImported} already imported · {batch.summary.skipped} skipped · {batch.summary.failed} failed</p>
              )}
              <div className="table-responsive">
                <table className="data-table travel-table">
                  <thead><tr><th>Row</th><th>Supplier</th><th>Traveler</th><th>Project</th><th>Expense</th><th>Amount</th><th>Disposition</th><th>Notes</th></tr></thead>
                  <tbody>
                    {batch.rows.map((row) => (
                      <tr key={row.sourceRowNumber}>
                        <td>{row.sourceRowNumber}</td>
                        <td>{row.preview.supplierName ?? "—"}</td>
                        <td>{row.preview.travelerName ?? "—"}</td>
                        <td>{row.preview.projectCode ?? "—"}</td>
                        <td>{row.preview.expenseType ?? "—"}</td>
                        <td>{row.preview.amountLocal ?? "—"}</td>
                        <td><span className="status-pill">{row.disposition}</span></td>
                        <td className="travel-import-notes">{row.errors.map((error, index) => <small key={index}>{error.column ? `${error.column}: ` : ""}{error.message}</small>)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {batch.status === "PREVIEW" && (
                <div className="travel-step-actions">
                  <a className="table-action" href={`/api/travel/imports/${batch.id}`} target="_blank" rel="noopener noreferrer">View raw batch</a>
                  <button className="button button-primary" type="button" disabled={busy || batch.validCount + batch.duplicateCount === 0} aria-busy={busy} onClick={() => void confirm()}>Confirm import ({batch.validCount + batch.duplicateCount} rows)</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
