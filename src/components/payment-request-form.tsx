"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FileText, Plus, Save, Send, Sparkles, Trash2, UploadCloud } from "lucide-react";
import { addDecimalValues, formatDecimal, multiplyToFixed } from "@/lib/payment-decimal";
import { useConfirm } from "@/components/confirm-dialog";
import { normalizeVendorName } from "@/lib/vendor-names";
import { LoadingState, toast, useToastState } from "@/components/toast";
import { PaymentDocumentReviewTabs, type ReviewDocument } from "@/components/payment-document-review-tabs";
import { isDocumentAnalysis, type DocumentAnalysis, type DocumentField } from "@/lib/document-comparison";
import { DOCUMENT_LANGUAGES, isDocumentLanguage, type DocumentLanguage } from "@/lib/document-languages";

type VendorOption = { key: string; name: string; uses: number };

const READABLE_FIELDS = [
  ["vendorName", "vendor"], ["billFrom", "bill from"], ["invoiceNumber", "invoice number"], ["invoiceDate", "invoice date"], ["dueDate", "due date"],
  ["serviceStartDate", "service start"], ["serviceEndDate", "service end"], ["currencyCode", "currency"],
  ["invoiceAmount", "invoice amount"], ["taxAmount", "tax"], ["description", "description"],
] as const;

type MasterData = {
  entities: { id: string; name: string }[];
  currencies: { code: string; name: string; symbol: string; decimalPlaces: number }[];
  costCenters: { id: string; name: string; code: string }[];
  projects: { id: string; name: string; code: string | null }[];
  rates: { currencyCode: string; usdPerUnit: string; source: string; effectiveAt: string }[];
};
type FormValues = {
  vendorName: string; description: string; billToEntityId: string; billFrom: string;
  invoiceNumber: string; invoiceDate: string; serviceStartDate: string; serviceEndDate: string;
  currencyCode: string; invoiceAmount: string; taxAmount: string; dueDate: string;
  costCenterId: string; projectId: string;
};
type DocumentInfo = { id: string; kind: "INVOICE" | "ATTACHMENT"; filename: string; mimeType: string; sizeBytes: number; analysis?: unknown };
type FieldErrors = Record<string, string>;

const emptyValues: FormValues = {
  vendorName: "", description: "", billToEntityId: "", billFrom: "", invoiceNumber: "",
  invoiceDate: "", serviceStartDate: "", serviceEndDate: "", currencyCode: "",
  invoiceAmount: "", taxAmount: "", dueDate: "", costCenterId: "", projectId: "",
};

export function PaymentRequestForm({ requestId }: { requestId?: string }) {
  const router = useRouter();
  const [values, setValues] = useState<FormValues>(emptyValues);
  const [masters, setMasters] = useState<MasterData>({ entities: [], currencies: [], costCenters: [], projects: [], rates: [] });
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const [documentLanguage, setDocumentLanguage] = useState<DocumentLanguage>("auto");
  const [draftId, setDraftId] = useState(requestId ?? "");
  const [previewAnalyses, setPreviewAnalyses] = useState<Record<string, DocumentAnalysis>>({});
  const [previewStatus, setPreviewStatus] = useState<Record<string, "queued" | "reading" | "failed" | "done">>({});
  const invoiceReadVersion = useRef(0);
  const selectedAttachmentKeys = useRef(new Set<string>());
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useToastState("error");
  const [savingAs, setSavingAs] = useState<"draft" | "submit" | "">("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savedValues, setSavedValues] = useState<FormValues>(emptyValues);
  const leavingRef = useRef(false);
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [readerEnabled, setReaderEnabled] = useState(false);
  const [reading, setReading] = useState(false);
  const [readerMessage, setReaderMessage] = useState("");
  const [confirm, confirmDialog] = useConfirm();
  const [liveRate, setLiveRate] = useState<{ key: string; ok: boolean; rate: { usdPerUnit: string; source: string; effectiveAt: string } | null } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [masterResponse, requestResponse] = await Promise.all([
          fetch("/api/payment-masters"),
          requestId ? fetch(`/api/payment-requests/${requestId}`) : Promise.resolve(null),
        ]);
        if (!masterResponse.ok) throw new Error("Unable to load payment dropdowns. Ask an administrator to configure them.");
        const masterData = await masterResponse.json();
        if (active) setMasters(masterData);
        if (requestResponse) {
          const item = await requestResponse.json();
          if (!requestResponse.ok) throw new Error(item.error ?? "Unable to load this draft.");
          if (item.status !== "DRAFT" && item.status !== "NEEDS_INFORMATION") {
            throw new Error("Only draft requests or requests awaiting clarification can be edited.");
          }
          if (active) {
            const loaded: FormValues = {
              vendorName: item.vendorName ?? "", description: item.description ?? "", billToEntityId: item.billToEntityId ?? "",
              billFrom: item.billFrom ?? "", invoiceNumber: item.invoiceNumber ?? "", invoiceDate: item.invoiceDate ?? "",
              serviceStartDate: item.serviceStartDate ?? "", serviceEndDate: item.serviceEndDate ?? "",
              currencyCode: item.currencyCode ?? "", invoiceAmount: item.invoiceAmount ?? "", taxAmount: item.taxAmount ?? "",
              dueDate: item.dueDate ?? "", costCenterId: item.costCenterId ?? "", projectId: item.projectId ?? "",
            };
            setValues(loaded);
            setSavedValues(loaded);
            setDocuments(item.documents);
          }
        }
      } catch (reason) {
        if (active) setMessage(reason instanceof Error ? reason.message : "Unable to load payment request.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [requestId, setMessage]);

  // Ask the server for the rate on the invoice date (it fetches the Frankfurter rate when none is saved yet).
  const rateDateValid = !values.invoiceDate || /^\d{4}-\d{2}-\d{2}$/.test(values.invoiceDate);
  const rateKey = values.currencyCode && values.currencyCode !== "USD" && rateDateValid ? `${values.currencyCode}|${values.invoiceDate}` : "";
  useEffect(() => {
    if (!rateKey) return;
    const [currency, date] = rateKey.split("|");
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/exchange-rates?currency=${encodeURIComponent(currency)}${date ? `&date=${date}` : ""}`);
        const data = await response.json();
        if (active) setLiveRate({ key: rateKey, ok: response.ok, rate: response.ok ? data.rate : null });
      } catch {
        // Fall back to the saved rates loaded with the form.
        if (active) setLiveRate({ key: rateKey, ok: false, rate: null });
      }
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [rateKey]);
  const rateLoading = Boolean(rateKey) && liveRate?.key !== rateKey;

  const selectedCurrency = masters.currencies.find((currency) => currency.code === values.currencyCode);
  const dateLimit = values.invoiceDate ? new Date(`${values.invoiceDate}T23:59:59.999Z`).getTime() : Number.POSITIVE_INFINITY;
  const savedRate = masters.rates.find((item) => item.currencyCode === values.currencyCode && new Date(item.effectiveAt).getTime() <= dateLimit);
  const selectedRate = liveRate?.key === rateKey && liveRate.ok ? liveRate.rate ?? undefined : savedRate;
  const rate = values.currencyCode === "USD" ? "1" : selectedRate?.usdPerUnit ?? "";
  const usdInvoice = values.invoiceAmount && rate ? multiplyToFixed(values.invoiceAmount, rate) : "—";
  const totalLocal = formatDecimal(addDecimalValues(values.invoiceAmount || "0", values.taxAmount || "0"), selectedCurrency?.decimalPlaces ?? 2);
  const usdFinal = rate ? multiplyToFixed(totalLocal, rate) : "—";
  const invoiceDocument = documents.find((document) => document.kind === "INVOICE");
  const attachmentDocuments = documents.filter((document) => document.kind === "ATTACHMENT");

  function setField<K extends keyof FormValues>(field: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: "" }));
  }

  function canApplyDocumentValue(field: DocumentField, value: string) {
    if (field === "totalPayable") return false; // This value is calculated from invoice and tax.
    if (field === "billTo") return masters.entities.filter((entity) => entity.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase()).length === 1;
    if (field === "currencyCode") return masters.currencies.some((currency) => currency.code === value);
    return true;
  }

  function applyDocumentValue(field: DocumentField, value: string) {
    if (!canApplyDocumentValue(field, value)) return;
    if (field === "billTo") {
      const entity = masters.entities.find((item) => item.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase());
      if (entity) setField("billToEntityId", entity.id);
    } else if (field !== "totalPayable") setField(field, value);
  }

  function editDocumentValue(field: DocumentField, value: string) {
    if (field !== "billTo" && field !== "currencyCode" && field !== "totalPayable") setField(field, value);
  }

  async function uploadFile(id: string, file: File, kind: "INVOICE" | "ATTACHMENT", replaceExisting = false): Promise<DocumentInfo> {
    const formData = new FormData();
    formData.set("file", file);
    formData.set("kind", kind);
    formData.set("language", documentLanguage);
    const response = await fetch(`/api/payment-requests/${id}/documents${replaceExisting ? "?replace=1" : ""}`, { method: "POST", body: formData });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `Unable to upload ${file.name}.`);
    return data;
  }

  // Unsaved changes: edited fields, or files chosen but not yet uploaded.
  // Vendor suggestions from earlier requests keep the same vendor spelled the same way.
  useEffect(() => {
    let active = true;
    fetch("/api/vendors")
      .then((response) => (response.ok ? response.json() : { vendors: [] }))
      .then((result: { vendors?: VendorOption[] }) => { if (active) setVendors(result.vendors ?? []); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  // Automatic invoice reading is offered only when the server has it switched on.
  useEffect(() => {
    let active = true;
    fetch("/api/invoice-reader")
      .then((response) => (response.ok ? response.json() : { enabled: false }))
      .then((result: { enabled?: boolean }) => { if (active) setReaderEnabled(Boolean(result.enabled)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;
  async function fillFromInvoice(file: File, isInvoice = true) {
    if (!isInvoice && !selectedAttachmentKeys.current.has(fileKey(file))) return;
    const version = isInvoice ? ++invoiceReadVersion.current : 0;
    setPreviewStatus((current) => ({ ...current, [fileKey(file)]: "reading" }));
    setReading(true);
    setReaderMessage("");
    try {
      const body = new FormData(); body.append("file", file); body.append("language", documentLanguage);
      const response = await fetch("/api/invoice-reader", { method: "POST", body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The document could not be read.");
      if (!isDocumentAnalysis(result.analysis)) throw new Error("The extraction result could not be read.");
      if ((isInvoice && version !== invoiceReadVersion.current) || (!isInvoice && !selectedAttachmentKeys.current.has(fileKey(file)))) return;
      const analysis = result.analysis;
      setPreviewAnalyses((current) => ({ ...current, [fileKey(file)]: analysis }));
      setPreviewStatus((current) => ({ ...current, [fileKey(file)]: analysis.status === "failed" ? "failed" : "done" }));
      {
        setValues((current) => {
          const next = { ...current };
          for (const [key] of READABLE_FIELDS) {
            const detected = analysis.fields[key as keyof typeof analysis.fields]?.value;
            if (detected && !next[key].trim() && (key !== "currencyCode" || masters.currencies.some((currency) => currency.code === detected))) next[key] = detected;
          }
          const billTo = analysis.fields.billTo?.value;
          if (billTo && !next.billToEntityId) {
            const matches = masters.entities.filter((entity) => entity.name.trim().toLocaleLowerCase() === billTo.trim().toLocaleLowerCase());
            if (matches.length === 1) next.billToEntityId = matches[0].id;
          }
          return next;
        });
      }
      setReaderMessage(`${file.name}: ${analysis.note}`);
    } catch (reason) {
      setPreviewStatus((current) => ({ ...current, [fileKey(file)]: "failed" }));
      if (!isInvoice || version === invoiceReadVersion.current) setReaderMessage(reason instanceof Error ? reason.message : "The document could not be read.");
    } finally { setReading(false); }
  }

  const typedVendorKey = values.vendorName.trim() ? normalizeVendorName(values.vendorName) : "";
  const analysisBusy = [invoiceFile, ...attachmentFiles].some((file) => file && ["reading", "queued"].includes(previewStatus[fileKey(file)] ?? ""));
  const knownVendor = typedVendorKey ? vendors.find((vendor) => vendor.key === typedVendorKey) : undefined;
  const vendorSuggestion = knownVendor && knownVendor.name !== values.vendorName.trim() ? knownVendor : undefined;

  const dirty = !loading && (JSON.stringify(values) !== JSON.stringify(savedValues) || Boolean(invoiceFile) || attachmentFiles.length > 0);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function leaveForm(event: { preventDefault(): void }, href: string) {
    if (!dirty) return;
    event.preventDefault();
    const confirmed = await confirm({
      title: "Leave without saving?",
      message: <p>Your changes to this payment request have not been saved. Use <strong>Save draft</strong> to keep them.</p>,
      confirmLabel: "Leave without saving",
      cancelLabel: "Keep editing",
      danger: true,
    });
    if (!confirmed) return;
    leavingRef.current = true;
    router.push(href);
  }

  async function removeDocument(document: DocumentInfo) {
    if (!draftId || busy) return;
    const confirmed = await confirm({
      title: "Remove this document?",
      message: <p><strong>{document.filename}</strong> will be deleted from this request. This cannot be undone.</p>,
      confirmLabel: "Remove document",
      danger: true,
    });
    if (!confirmed) return;
    const response = await fetch(`/api/payment-requests/${draftId}/documents?documentId=${encodeURIComponent(document.id)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) { setMessage(data.error ?? "Unable to remove the document."); return; }
    setDocuments((current) => current.filter((entry) => entry.id !== document.id));
  }

  async function save(event: { preventDefault(): void }, action: "draft" | "submit") {
    event.preventDefault();
    if (busy || analysisBusy) return;
    setBusy(true);
    setSavingAs(action);
    setMessage("");
    setErrors({});
    try {
      let id = draftId;
      if (!id) {
        const createdResponse = await fetch("/api/payment-requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...values, action: "draft" }),
        });
        const created = await createdResponse.json();
        if (!createdResponse.ok) throw Object.assign(new Error(created.error ?? "Unable to save draft."), { fields: created.fields });
        if (typeof created.id !== "string") throw new Error("Unable to create the payment draft.");
        id = created.id;
        setDraftId(id);
      }
      const currentInvoice = documents.find((document) => document.kind === "INVOICE");
      let invoiceId = currentInvoice?.id;
      if (invoiceFile) {
        const uploaded = await uploadFile(id, invoiceFile, "INVOICE", Boolean(currentInvoice));
        if (currentInvoice) {
          const removeResponse = await fetch(`/api/payment-requests/${id}/documents?documentId=${encodeURIComponent(currentInvoice.id)}`, { method: "DELETE" });
          if (!removeResponse.ok) throw new Error("The new invoice was uploaded, but the previous invoice could not be removed.");
        }
        invoiceId = uploaded.id;
        setDocuments((current) => [...current.filter((doc) => doc.kind !== "INVOICE"), uploaded]);
        setInvoiceFile(null);
      }
      const attachments = documents.filter((document) => document.kind === "ATTACHMENT");
      for (const file of attachmentFiles) {
        const uploaded = await uploadFile(id, file, "ATTACHMENT");
        attachments.push(uploaded);
        setDocuments((current) => [...current, uploaded]);
        setAttachmentFiles((current) => current.filter((candidate) => candidate !== file));
        selectedAttachmentKeys.current.delete(fileKey(file));
      }
      setDocuments((current) => [...current.filter((document) => document.kind !== "ATTACHMENT"), ...attachments]);
      setAttachmentFiles([]);

      const sendUpdate = (documentReviewToken?: string) => fetch(`/api/payment-requests/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, action, invoiceDocumentId: invoiceId, attachmentIds: attachments.map((document) => document.id), documentReviewToken }),
      });
      let updateResponse = await sendUpdate();
      let updated = await updateResponse.json();
      if (updated.code === "DOCUMENT_REVIEW_REQUIRED" && Array.isArray(updated.differences) && typeof updated.reviewToken === "string") {
        const differences = updated.differences as { filename: string; label: string; detected: string; entered: string }[];
        const confirmed = await confirm({ title: "Review document differences", message: <><p>The entered information differs from the detected values. Check the documents before continuing.</p><ul>{differences.slice(0, 12).map((difference, index) => <li key={index}>{difference.filename}: {difference.label} — document: {difference.detected}; entered: {difference.entered || "not entered"}</li>)}</ul>{differences.length > 12 && <p>And {differences.length - 12} more differences.</p>}<p>Proceeding records that you acknowledged these differences.</p></>, confirmLabel: "Acknowledge and submit", cancelLabel: "Review request" });
        if (!confirmed) { setMessage("Review the document differences before submitting."); return; }
        updateResponse = await sendUpdate(updated.reviewToken);
        updated = await updateResponse.json();
      }
      if (!updateResponse.ok) {
        if (updated.fields) setErrors(updated.fields);
        throw new Error(updated.error ?? "Unable to save payment request.");
      }
      leavingRef.current = true;
      setSavedValues(values);
      toast.success(action === "draft" ? "Draft saved." : "Payment request submitted.");
      router.push(`/payment-requests/${id}`);
      router.refresh();
    } catch (reason) {
      const failure = reason as Error & { fields?: FieldErrors };
      if (failure.fields) setErrors(failure.fields);
      setMessage(failure.message || "Unable to save payment request.");
    } finally {
      setBusy(false);
    }
  }

  function field<K extends keyof FormValues>(name: K, label: string, type = "text", required = false, hint?: string) {
    return (
      <label className="payment-field" key={name}>
        <span>{label}{required && <b> *</b>}</span>
        <input type={type} value={values[name]} onChange={(event) => setField(name, event.target.value)} />
        {hint && <small>{hint}</small>}
        {errors[name] && <small className="field-error" role="alert">{errors[name]}</small>}
      </label>
    );
  }

  function selectField<K extends "billToEntityId" | "currencyCode" | "costCenterId" | "projectId">(
    name: K, label: string, entries: { value: string; label: string }[], required = false,
  ) {
    return (
      <label className="payment-field" key={name}>
        <span>{label}{required && <b> *</b>}</span>
        <select value={values[name]} onChange={(event) => setField(name, event.target.value)}>
          <option value="">Select {label.toLowerCase()}</option>
          {entries.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
        {errors[name] && <small className="field-error" role="alert">{errors[name]}</small>}
      </label>
    );
  }

  if (loading) return <div className="payment-page"><LoadingState label="Loading payment request…" /></div>;
  return (
    <div className="payment-page">
      {confirmDialog}
      <Link href="/payment-requests" className="payment-back" onClick={(event) => void leaveForm(event, "/payment-requests")}><ArrowLeft size={15} /> Payment requests</Link>
      {dirty && <p className="payment-unsaved" role="status">You have unsaved changes.</p>}
      <div className="page-heading payment-heading"><div><span className="eyebrow">{requestId ? "REQUEST UPDATE" : "NEW REQUEST"}</span><h1>{requestId ? "Edit payment request" : "Create payment request"}</h1><p>{requestId ? "Update the requested information and resubmit to AP for review." : "Enter invoice and project details. Drafts remain private until submitted."}</p></div></div>
      {message && <div className="payment-alert" role="alert">{message}</div>}
      <form className="payment-form" onSubmit={(event) => void save(event, "submit")}>
        <section className="panel payment-form-section">
          <div className="payment-section-title"><span>01</span><div><h2>Vendor &amp; invoice information</h2><p>Provide the details as shown on the invoice.</p></div></div>
          <div className="payment-field-grid">
            <label className="payment-field" key="vendorName">
              <span>Vendor / merchant / driver name<b> *</b></span>
              <input type="text" list="vendor-suggestions" autoComplete="off" value={values.vendorName} onChange={(event) => setField("vendorName", event.target.value)} />
              <datalist id="vendor-suggestions">{vendors.map((vendor) => <option key={vendor.key} value={vendor.name} />)}</datalist>
              {vendorSuggestion && (
                <small className="vendor-hint">
                  Already used as <strong>{vendorSuggestion.name}</strong>.{" "}
                  <button type="button" className="text-link" onClick={() => setField("vendorName", vendorSuggestion.name)}>Use this spelling</button>
                </small>
              )}
              {errors.vendorName && <small className="field-error" role="alert">{errors.vendorName}</small>}
            </label>
            {field("invoiceNumber", "Invoice number", "text", true)}
            {field("description", "Payment description", "text", true)}
            {selectField("billToEntityId", "Bill To entity", masters.entities.map((item) => ({ value: item.id, label: item.name })), true)}
            {field("billFrom", "Bill From", "text", true)}
            {field("invoiceDate", "Invoice date", "date", true)}
            {field("serviceStartDate", "Service start date", "date")}
            {field("serviceEndDate", "Service end date", "date")}
          </div>
        </section>
        <section className="panel payment-form-section">
          <div className="payment-section-title"><span>02</span><div><h2>Financial information</h2><p>Exchange rates are filled in automatically from Frankfurter for the invoice date.</p></div></div>
          <div className="payment-field-grid">
            {selectField("currencyCode", "Invoice currency", masters.currencies.map((item) => ({ value: item.code, label: `${item.code} — ${item.name} (${item.symbol})` })), true)}
            {field("invoiceAmount", `Invoice value (${values.currencyCode || "local currency"})`, "number", true, selectedCurrency ? `Enter up to ${selectedCurrency.decimalPlaces} decimal places.` : undefined)}
            {field("taxAmount", "Tax amount (optional)", "number")}
            <div className="payment-calculation"><span>Total payable</span><strong>{selectedCurrency?.symbol ?? ""} {totalLocal} {values.currencyCode}</strong><small>Invoice value plus tax</small></div>
            <div className="payment-calculation"><span>Invoice value (USD)</span><strong>{usdInvoice === "—" ? "—" : `$${usdInvoice}`}</strong><small>{rateLoading && values.currencyCode !== "USD" ? "Fetching the exchange rate…" : rate ? `Rate: ${rate} USD per unit · ${selectedRate ? `${selectedRate.source} · ${new Date(selectedRate.effectiveAt).toLocaleDateString(undefined, { timeZone: "UTC" })}` : "USD base currency"}` : values.currencyCode ? "No exchange rate available for this date" : "Select a currency"}</small></div>
            <div className="payment-calculation payment-calculation-highlight"><span>Final value (USD)</span><strong>{usdFinal === "—" ? "—" : `$${usdFinal}`}</strong><small>{rate ? "Calculated with the available rate" : "Exchange rate required for submission"}</small></div>
          </div>
          {errors.currencyCode && <small className="field-error">{errors.currencyCode}</small>}
        </section>
        <section className="panel payment-form-section">
          <div className="payment-section-title"><span>03</span><div><h2>Payment &amp; project information</h2><p>Assign a due date and the appropriate financial project.</p></div></div>
          <div className="payment-field-grid">
            {field("dueDate", "Due date", "date", true)}
            {selectField("costCenterId", "Cost center", masters.costCenters.map((item) => ({ value: item.id, label: `${item.code} — ${item.name}` })), true)}
            {selectField("projectId", "Project name", masters.projects.map((item) => ({ value: item.id, label: item.code ? `${item.code} — ${item.name}` : item.name })), true)}
          </div>
        </section>
        <section className="panel payment-form-section">
          <div className="payment-section-title"><span>04</span><div><h2>Invoice &amp; attachments</h2><p>PDF, XLS, XLSX, and JPG/JPEG · up to 20 MB per file and 50 MB total.</p></div></div>
          <label>Document language <select value={documentLanguage} disabled={Boolean(invoiceFile) || attachmentFiles.length > 0 || busy} onChange={(event) => { if (isDocumentLanguage(event.target.value)) setDocumentLanguage(event.target.value); }}>{DOCUMENT_LANGUAGES.map((language) => <option key={language.code} value={language.code}>{language.label}</option>)}</select></label>
          <p>Automatic reading supports English, French, German and Spanish. Select Italian, Portuguese or Dutch before choosing files in those languages; clear selected files to change it. Other languages require manual review.</p>
          {readerEnabled && invoiceFile && /\.(pdf|jpe?g)$/i.test(invoiceFile.name) && (
            <div className="invoice-reader-bar">
              <span><Sparkles size={15} /> Fill the empty fields above from <strong>{invoiceFile.name}</strong>?</span>
              <button className="button button-secondary" type="button" disabled={reading || busy} onClick={() => void fillFromInvoice(invoiceFile)} aria-busy={reading}>{reading ? "Reading invoice…" : "Fill from invoice"}</button>
            </div>
          )}
          {readerMessage && <p className="invoice-reader-message" role="status">{readerMessage}</p>}
          <div className="payment-upload-grid">
            <label className="payment-upload">
              <UploadCloud size={22} /><strong>Invoice document *</strong><small>Upload a PDF, spreadsheet, or JPG image</small>
              <input type="file" disabled={busy} accept=".pdf,.xls,.xlsx,.jpg,.jpeg,application/pdf,image/jpeg" onChange={(event) => { const file = event.target.files?.[0] ?? null; setInvoiceFile(file); invoiceReadVersion.current += 1; if (file && readerEnabled && /\.(pdf|jpe?g)$/i.test(file.name)) void fillFromInvoice(file); }} />
            </label>
            <label className="payment-upload">
              <Plus size={22} /><strong>Additional attachments</strong><small>Optional supporting documents</small>
              <input type="file" multiple disabled={busy} accept=".pdf,.xls,.xlsx,.jpg,.jpeg,application/pdf,image/jpeg" onChange={(event) => { const files = Array.from(event.target.files ?? []); for (const file of files) selectedAttachmentKeys.current.add(fileKey(file)); setAttachmentFiles((current) => [...current, ...files]); setPreviewStatus((current) => { const next = { ...current }; for (const file of files) if (readerEnabled && /\.(pdf|jpe?g)$/i.test(file.name)) next[fileKey(file)] = "queued"; return next; }); event.target.value = ""; void (async () => { for (const file of files) if (readerEnabled && /\.(pdf|jpe?g)$/i.test(file.name)) await fillFromInvoice(file, false); })(); }} />
            </label>
          </div>
          <p>Review each suggestion. Use the document value or enter the actual value in the form. Any remaining differences will be shown to reviewers. Total payable is calculated from invoice value and tax.</p>
          <PaymentDocumentReviewTabs documents={[
            ...(invoiceFile ? [{ key: `invoice:${fileKey(invoiceFile)}`, filename: invoiceFile.name, kind: "Invoice" as const, file: invoiceFile, analysis: previewAnalyses[fileKey(invoiceFile)] ?? null, status: previewStatus[fileKey(invoiceFile)] === "done" ? undefined : previewStatus[fileKey(invoiceFile)] }] : invoiceDocument ? [{ key: invoiceDocument.id, filename: invoiceDocument.filename, kind: "Invoice" as const, document: invoiceDocument, analysis: isDocumentAnalysis(invoiceDocument.analysis) ? invoiceDocument.analysis : null }] : []),
            ...attachmentDocuments.map((document) => ({ key: document.id, filename: document.filename, kind: "Attachment" as const, document, analysis: isDocumentAnalysis(document.analysis) ? document.analysis : null })),
            ...attachmentFiles.map((file, index) => ({ key: `attachment:${fileKey(file)}:${index}`, filename: file.name, kind: "Attachment" as const, file, analysis: previewAnalyses[fileKey(file)] ?? null, status: previewStatus[fileKey(file)] === "done" ? undefined : previewStatus[fileKey(file)] })),
          ]} values={{ ...values, billTo: masters.entities.find((entity) => entity.id === values.billToEntityId)?.name, totalPayable: totalLocal }} canApply={canApplyDocumentValue} onApply={applyDocumentValue} onEdit={editDocumentValue} busy={busy} onRetry={(document: ReviewDocument) => { if (document.file) void fillFromInvoice(document.file, document.kind === "Invoice"); }} />
          {errors.invoiceDocumentId && <small className="field-error">{errors.invoiceDocumentId}</small>}
          <div className="payment-file-list">
            {invoiceDocument && <div className="payment-file-item"><FileText size={17} /><span><strong>{invoiceFile ? `${invoiceDocument.filename} (uploaded)` : invoiceDocument.filename}</strong><small>Invoice · {(invoiceDocument.sizeBytes / 1024 / 1024).toFixed(2)} MB</small></span><button type="button" className="icon-button" aria-label="Remove invoice" onClick={() => void removeDocument(invoiceDocument)}><Trash2 size={16} /></button></div>}
            {invoiceFile && <div className="payment-file-item"><FileText size={17} /><span><strong>{invoiceFile.name}</strong><small>Selected invoice · {(invoiceFile.size / 1024 / 1024).toFixed(2)} MB</small></span><button type="button" className="icon-button" aria-label="Clear selected invoice" onClick={() => { invoiceReadVersion.current += 1; setInvoiceFile(null); }}><Trash2 size={16} /></button></div>}
            {attachmentDocuments.map((document) => <div className="payment-file-item" key={document.id}><FileText size={17} /><span><strong>{document.filename}</strong><small>Attachment · {(document.sizeBytes / 1024 / 1024).toFixed(2)} MB</small></span><button type="button" className="icon-button" aria-label={`Remove ${document.filename}`} onClick={() => void removeDocument(document)}><Trash2 size={16} /></button></div>)}
            {attachmentFiles.map((file, index) => <div className="payment-file-item" key={`${file.name}-${index}`}><FileText size={17} /><span><strong>{file.name}</strong><small>Selected attachment · {(file.size / 1024 / 1024).toFixed(2)} MB</small></span><button type="button" className="icon-button" aria-label={`Remove ${file.name}`} onClick={() => { selectedAttachmentKeys.current.delete(fileKey(file)); setAttachmentFiles((current) => current.filter((_, currentIndex) => currentIndex !== index)); }}><Trash2 size={16} /></button></div>)}
          </div>
        </section>
        {analysisBusy && <p role="status">Documents are being read. Please wait before saving or submitting.</p>}
        <div className="payment-form-actions"><Link className="button button-secondary" href="/payment-requests" onClick={(event) => void leaveForm(event, "/payment-requests")}>Cancel</Link><button className="button button-secondary" type="button" disabled={busy || analysisBusy} aria-busy={busy && savingAs === "draft"} onClick={() => void save({ preventDefault() {} }, "draft")}><Save size={16} /> Save draft</button><button className="button button-primary" type="submit" disabled={busy || analysisBusy} aria-busy={busy && savingAs === "submit"}><Send size={15} /> {busy && savingAs === "submit" ? "Submitting…" : "Submit request"}</button></div>
      </form>
    </div>
  );
}
