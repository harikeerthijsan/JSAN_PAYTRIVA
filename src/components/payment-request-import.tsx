"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, FileText, TriangleAlert, Upload, XCircle } from "lucide-react";
import { toast, useToastState } from "@/components/toast";

type PreviewRow = {
  rowNumber: number;
  vendorName: string;
  invoiceNumber: string;
  invoiceAmount: string;
  currencyCode: string;
  dueDate: string;
  project: string;
  invoiceFile: string;
  errors: Array<{ column: string; message: string }>;
  input: Record<string, unknown>;
};
type Preview = { rows: PreviewRow[]; ready: number; total: number };
type Outcome = { rowNumber: number; label: string; result: "submitted" | "draft" | "failed"; message: string; id?: string };

function baseName(name: string) {
  return name.trim().toLowerCase();
}
function withoutExtension(name: string) {
  return baseName(name).replace(/\.[a-z0-9]+$/, "");
}

/** The invoice file for a row: by the file name in the sheet, else a file named after the invoice number. */
function matchInvoice(row: PreviewRow, files: File[]): File | undefined {
  if (row.invoiceFile) {
    const wanted = baseName(row.invoiceFile);
    return files.find((file) => baseName(file.name) === wanted) ?? files.find((file) => withoutExtension(file.name) === withoutExtension(wanted));
  }
  if (!row.invoiceNumber) return undefined;
  const number = row.invoiceNumber.trim().toLowerCase();
  return files.find((file) => withoutExtension(file.name) === number);
}

async function readJson(response: Response) {
  try { return await response.json(); } catch { return {}; }
}

function failureText(data: { error?: string; fields?: Record<string, string[] | string> }, fallback: string) {
  const field = data.fields ? Object.values(data.fields).flat()[0] : undefined;
  return [data.error ?? fallback, field].filter(Boolean).join(" ");
}

function downloadTemplate() {
  const anchor = document.createElement("a");
  anchor.href = "/api/payment-requests/import";
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function PaymentRequestImport() {
  const [excel, setExcel] = useState<File | null>(null);
  const [invoices, setInvoices] = useState<File[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [checking, setChecking] = useState(false);
  const [draftsOnly, setDraftsOnly] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [error, setError] = useToastState("error");
  const excelRef = useRef<HTMLInputElement | null>(null);

  const plan = useMemo(() => {
    if (!preview) return [];
    return preview.rows.map((row) => {
      const invoice = row.errors.length ? undefined : matchInvoice(row, invoices);
      const action: "skip" | "submit" | "draft" = row.errors.length ? "skip" : invoice && !draftsOnly ? "submit" : "draft";
      return { row, invoice, action };
    });
  }, [preview, invoices, draftsOnly]);
  const counts = {
    submit: plan.filter((item) => item.action === "submit").length,
    draft: plan.filter((item) => item.action === "draft").length,
    skip: plan.filter((item) => item.action === "skip").length,
  };

  async function check() {
    if (!excel) { setError("Choose the Excel file first."); return; }
    setChecking(true);
    setError("");
    setPreview(null);
    setOutcomes(null);
    try {
      const form = new FormData();
      form.set("file", excel);
      const response = await fetch("/api/payment-requests/import", { method: "POST", body: form });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error ?? "The file could not be checked.");
      setPreview(data);
      if (data.ready === data.total) toast.success(`All ${data.total} rows are ready.`);
      else toast.info(`${data.ready} of ${data.total} rows are ready. Rows with problems are shown in red and will be skipped.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The file could not be checked.");
    } finally {
      setChecking(false);
    }
  }

  // Each row goes through the normal payment request API: create the draft, attach the invoice,
  // then submit it. Every rule of the form (duplicates, exchange rates, approvals) still applies.
  async function createRequests() {
    const work = plan.filter((item) => item.action !== "skip");
    if (!work.length) return;
    const results: Outcome[] = [];
    setOutcomes(null);
    for (const [index, { row, invoice, action }] of work.entries()) {
      setProgress({ done: index, total: work.length });
      const label = [row.vendorName, row.invoiceNumber].filter(Boolean).join(" · ") || `Row ${row.rowNumber}`;
      let id: string | undefined;
      try {
        const created = await fetch("/api/payment-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...row.input, action: "draft" }) });
        const createdData = await readJson(created);
        if (!created.ok) throw new Error(failureText(createdData, "The draft could not be created."));
        id = createdData.id as string;
        let invoiceDocumentId = "";
        if (invoice) {
          const upload = new FormData();
          upload.set("file", invoice);
          upload.set("kind", "INVOICE");
          const uploaded = await fetch(`/api/payment-requests/${id}/documents`, { method: "POST", body: upload });
          const uploadedData = await readJson(uploaded);
          if (!uploaded.ok) throw new Error(`Saved as a draft, but the invoice could not be attached: ${uploadedData.error ?? "upload failed"}.`);
          invoiceDocumentId = uploadedData.id;
        }
        if (action === "submit") {
          const submitted = await fetch(`/api/payment-requests/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...row.input, action: "submit", invoiceDocumentId, attachmentIds: [] }),
          });
          const submittedData = await readJson(submitted);
          if (!submitted.ok) throw new Error(`Saved as a draft, but not submitted: ${failureText(submittedData, "submission failed")}`);
          results.push({ rowNumber: row.rowNumber, label, result: "submitted", message: "Submitted for review.", id });
        } else {
          results.push({ rowNumber: row.rowNumber, label, result: "draft", message: invoice ? "Saved as a draft with its invoice." : "Saved as a draft. Attach the invoice and submit it.", id });
        }
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "Something went wrong.";
        results.push({ rowNumber: row.rowNumber, label, result: id && message.startsWith("Saved as a draft") ? "draft" : "failed", message, id });
      }
    }
    setProgress(null);
    setOutcomes(results);
    setPreview(null);
    setExcel(null);
    setInvoices([]);
    if (excelRef.current) excelRef.current.value = "";
    const failed = results.filter((item) => item.result === "failed").length;
    const done = results.length - failed;
    if (failed) toast.error(`${done} request${done === 1 ? "" : "s"} created, ${failed} failed. See the list below.`);
    else toast.success(`${done} request${done === 1 ? "" : "s"} created.`);
  }

  const busy = checking || Boolean(progress);
  return (
    <div className="payment-page">
      <Link href="/payment-requests" className="payment-back"><ArrowLeft size={15} /> Payment requests</Link>
      <div className="page-heading">
        <div><span className="eyebrow">PAYMENT REQUESTS</span><h1>Bulk upload</h1><p>Create many payment requests at once from an Excel file.</p></div>
      </div>

      <section className="panel bulk-step">
        <div className="bulk-step-number">1</div>
        <div className="bulk-step-body">
          <h2>Download the template</h2>
          <p>One row per invoice, with the same fields as the New request form. The first two rows are samples: type over them. Bill To entity, currency, cost center and project are dropdowns, so you pick instead of typing.</p>
          {/* A file download, not a page: the browser saves the template. */}
          <button className="button button-secondary" type="button" onClick={downloadTemplate}><Download size={15} /> Download template</button>
        </div>
      </section>

      <section className="panel bulk-step">
        <div className="bulk-step-number">2</div>
        <div className="bulk-step-body">
          <h2>Upload the filled-in file</h2>
          <p>Optionally add the invoice files too. Each row is matched to the file named in its <strong>Invoice file name</strong> column (or a file named after its invoice number). Rows with their invoice are submitted for review; the others are saved as drafts.</p>
          <div className="bulk-pickers">
            <label className="payment-field">
              <span>Excel file (.xlsx) <b>*</b></span>
              <input ref={excelRef} type="file" accept=".xlsx" disabled={busy} aria-invalid={error === "Choose the Excel file first." || undefined} onChange={(event) => { setExcel(event.target.files?.[0] ?? null); setPreview(null); setOutcomes(null); }} />
            </label>
            <label className="payment-field">
              <span>Invoice files (optional)</span>
              <input type="file" multiple accept=".pdf,.jpg,.jpeg,.xls,.xlsx" disabled={busy} onChange={(event) => setInvoices(Array.from(event.target.files ?? []))} />
              {invoices.length > 0 && <small>{invoices.length} file{invoices.length === 1 ? "" : "s"} selected</small>}
            </label>
          </div>
          <button className="button button-primary" type="button" disabled={busy} aria-busy={checking} onClick={() => void check()}>
            <FileSpreadsheet size={15} /> {checking ? "Checking the file…" : "Check file"}
          </button>
        </div>
      </section>

      {preview && (
        <section className="panel bulk-step">
          <div className="bulk-step-number">3</div>
          <div className="bulk-step-body">
            <h2>Check and confirm</h2>
            <div className="bulk-summary">
              <span className="bulk-chip bulk-chip-submit"><CheckCircle2 size={14} /> {counts.submit} will be submitted</span>
              <span className="bulk-chip bulk-chip-draft"><FileText size={14} /> {counts.draft} will be saved as drafts</span>
              {counts.skip > 0 && <span className="bulk-chip bulk-chip-skip"><TriangleAlert size={14} /> {counts.skip} have problems and will be skipped</span>}
            </div>
            <div className="payment-table-wrap">
              <table className="payment-table bulk-table">
                <thead><tr><th>Row</th><th>Vendor / invoice</th><th>Amount</th><th>Due date</th><th>Project</th><th>Invoice file</th><th>Result</th></tr></thead>
                <tbody>
                  {plan.map(({ row, invoice, action }) => (
                    <tr key={row.rowNumber} className={action === "skip" ? "bulk-row-error" : undefined}>
                      <td>{row.rowNumber}</td>
                      <td><strong>{row.vendorName || "—"}</strong><small>{row.invoiceNumber || "—"}</small></td>
                      <td>{row.invoiceAmount ? `${row.invoiceAmount} ${row.currencyCode}` : "—"}</td>
                      <td>{row.dueDate || "—"}</td>
                      <td>{row.project || "—"}</td>
                      <td>{invoice ? <span className="bulk-ok">{invoice.name}</span> : row.invoiceFile ? <span className="bulk-warn">{row.invoiceFile} (not selected)</span> : "—"}</td>
                      <td>
                        {action === "skip" ? (
                          <ul className="bulk-errors">{row.errors.map((item) => <li key={item.column}><strong>{item.column}:</strong> {item.message}</li>)}</ul>
                        ) : action === "submit" ? "Submit for review" : "Save as draft"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {counts.skip > 0 && <p className="travel-muted">Fix the rows in red in your Excel file and upload it again, or continue: those rows are skipped.</p>}
            <label className="bulk-option"><input type="checkbox" checked={draftsOnly} disabled={busy} onChange={(event) => setDraftsOnly(event.target.checked)} /> Save everything as drafts (do not submit yet)</label>
            <div className="payment-form-actions">
              <button className="button button-secondary" type="button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
              <button className="button button-primary" type="button" disabled={busy || counts.submit + counts.draft === 0} aria-busy={Boolean(progress)} onClick={() => void createRequests()}>
                <Upload size={15} /> {progress ? `Creating ${progress.done + 1} of ${progress.total}…` : `Create ${counts.submit + counts.draft} request${counts.submit + counts.draft === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </section>
      )}

      {outcomes && (
        <section className="panel bulk-step">
          <div className="bulk-step-number"><CheckCircle2 size={16} /></div>
          <div className="bulk-step-body">
            <h2>Done</h2>
            <div className="payment-table-wrap">
              <table className="payment-table bulk-table">
                <thead><tr><th>Row</th><th>Vendor / invoice</th><th>Result</th><th /></tr></thead>
                <tbody>
                  {outcomes.map((item) => (
                    <tr key={item.rowNumber} className={item.result === "failed" ? "bulk-row-error" : undefined}>
                      <td>{item.rowNumber}</td>
                      <td>{item.label}</td>
                      <td>
                        {item.result === "submitted" && <span className="bulk-ok"><CheckCircle2 size={14} /> {item.message}</span>}
                        {item.result === "draft" && <span className="bulk-warn"><FileText size={14} /> {item.message}</span>}
                        {item.result === "failed" && <span className="field-error"><XCircle size={14} /> {item.message}</span>}
                      </td>
                      <td>{item.id && <Link className="table-action" href={`/payment-requests/${item.id}`}>Open</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Link className="button button-secondary" href="/payment-requests">Go to payment requests</Link>
          </div>
        </section>
      )}
    </div>
  );
}
