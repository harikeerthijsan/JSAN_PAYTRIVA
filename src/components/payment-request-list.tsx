"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowDownUp, ArrowRight, Download, Plus, Search, FileSpreadsheet } from "lucide-react";
import { LoadingState, useToastState } from "@/components/toast";
import { useConfirm } from "@/components/confirm-dialog";

type Item = {
  id: string;
  transactionId: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceAmount: string | null;
  invoiceAmountUsd: string | null;
  currency: { code: string; symbol: string; decimalPlaces: number } | null;
  project: { id: string; name: string } | null;
  dueDate: string | null;
  submittedAt: string | null;
  createdAt: string;
  requestor: { fullName: string };
  statusLabel: string;
  canApprove: boolean;
  canRejectAsAp: boolean;
  remittancePending: boolean;
};

type Options = { projects: { id: string; name: string }[] };

export function PaymentRequestList({ canCreate, canReadAll, canExport = false, canReview = false, canApprove = false, initialSearch = "" }: { canCreate: boolean; canReadAll: boolean; canExport?: boolean; canReview?: boolean; canApprove?: boolean; initialSearch?: string }) {
  const [items, setItems] = useState<Item[]>([]);
  const [options, setOptions] = useState<Options>({ projects: [] });
  const [search, setSearch] = useState(initialSearch);
  const [status, setStatus] = useState("");
  const [projectId, setProjectId] = useState("");
  const [vendor, setVendor] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sort, setSort] = useState("createdAt");
  const [direction, setDirection] = useState("desc");
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useToastState("error");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const [columns, setColumns] = useState({ transactionId: "", requestor: "", invoiceAmount: "", invoiceAmountUsd: "", dueOn: "", submittedOn: "" });
  const setColumn = (name: keyof typeof columns, value: string) => { setColumns((current) => ({ ...current, [name]: value })); setPage(1); setSelected([]); };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ page: String(page), pageSize: "20", sort, direction });
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (projectId) params.set("projectId", projectId);
    if (vendor) params.set("vendor", vendor);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    for (const [key, value] of Object.entries(columns)) if (value) params.set(key, value);
    try {
      const [response, masterResponse] = await Promise.all([
        fetch(`/api/payment-requests?${params}`),
        fetch("/api/payment-masters"),
      ]);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to load payment requests.");
      setItems(data.items);
      setSelected([]);
      setPages(Math.max(1, data.pages));
      if (masterResponse.ok) {
        const masterData = await masterResponse.json();
        setOptions({ projects: masterData.projects });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load payment requests.");
    } finally {
      setLoading(false);
    }
  }, [page, search, status, projectId, vendor, dateFrom, dateTo, sort, direction, columns, setError]);
  // The download uses exactly the filters and sort currently applied on screen.
  const exportParams = new URLSearchParams({ sort, direction });
  if (search) exportParams.set("search", search);
  if (status) exportParams.set("status", status);
  if (projectId) exportParams.set("projectId", projectId);
  if (vendor) exportParams.set("vendor", vendor);
  if (dateFrom) exportParams.set("dateFrom", dateFrom);
  if (dateTo) exportParams.set("dateTo", dateTo);
  for (const [key, value] of Object.entries(columns)) if (value) exportParams.set(key, value);

  const actionable = items.filter((item) => item.canApprove || item.canRejectAsAp);
  const chosen = items.filter((item) => selected.includes(item.id));
  async function decide(action: "approve" | "reject") {
    if (!chosen.length || busy) return;
    if (action === "approve" && chosen.some((item) => !item.canApprove)) { setError("Select only requests assigned to you for approval."); return; }
    if (action === "reject" && !reason.trim()) { setError("Enter a rejection reason."); return; }
    const accepted = await confirm({ title: `${action === "approve" ? "Approve" : "Reject"} ${chosen.length} payment requests?`, message: <p>Each request is processed individually. Review the selected requests before continuing.{action === "reject" ? " The reason will be recorded on each request." : ""}</p>, confirmLabel: action === "approve" ? "Approve selected" : "Reject selected", danger: action === "reject" });
    if (!accepted) return;
    setBusy(true); setError(""); setNotice("");
    const succeeded: string[] = [];
    const failed: string[] = [];
    for (const item of chosen) {
      try {
        const workflowAction = action === "approve" ? "approve" : item.canApprove ? "reject" : "ap_reject";
        const response = await fetch(`/api/payment-requests/${item.id}/workflow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: workflowAction, comment: reason.trim() }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not update request.");
        succeeded.push(item.transactionId);
      } catch (error) { failed.push(`${item.transactionId}: ${error instanceof Error ? error.message : "Could not update request."}`); }
    }
    await load();
    setNotice(`${succeeded.length} request(s) ${action === "approve" ? "approved" : "rejected"}.${failed.length ? ` ${failed.length} failed: ${failed.join("; ")}` : ""}`);
    setBusy(false);
  }
  function displayAmount(value: string | null, currency: string | null, decimals = 2) {
    if (!value) return "—";
    const [whole, fraction = ""] = value.split(".");
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(fraction + "0".repeat(decimals)).slice(0, decimals)}${currency ? ` ${currency}` : ""}`;
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  return (
    <div className="payment-page">
      {confirmDialog}
      <div className="page-heading payment-heading">
        <div><span className="eyebrow">{canReadAll ? "PAYABLES" : "YOUR FINANCE"}</span><h1>Payment requests</h1><p>Create requests, manage drafts, and track submitted invoices.</p></div>
        <div className="payment-heading-actions">
          {canExport && <a className="button button-secondary" href={`/api/payment-requests/export?${exportParams.toString()}`} download><Download size={16} /> Download Excel</a>}
          {canCreate && <Link className="button button-secondary" href="/payment-requests/import"><FileSpreadsheet size={16} /> Bulk upload</Link>}
          {canCreate && <Link className="button button-primary" href="/payment-requests/new"><Plus size={16} /> New request</Link>}
        </div>
      </div>
      <section className="payment-filters panel">
        <label className="payment-search"><Search size={16} /><input placeholder="Search ID, vendor, invoice or project" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label>
        <label><span>Status</span><select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All statuses</option>{["DRAFT", "PENDING_REVIEW", "UNDER_REVIEW", "PENDING_APPROVAL", "NEEDS_INFORMATION", "APPROVED", "REJECTED", "PAID", "CANCELLED"].map((item) => <option value={item} key={item}>{item.replaceAll("_", " ")}</option>)}</select></label>
        <label><span>Project</span><select value={projectId} onChange={(event) => { setProjectId(event.target.value); setPage(1); }}><option value="">All projects</option>{options.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <label><span>Vendor</span><input value={vendor} onChange={(event) => { setVendor(event.target.value); setPage(1); }} placeholder="Filter vendor" /></label>
        <label><span>From</span><input type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} /></label>
        <label><span>To</span><input type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} /></label>
        <label><span>Sort by</span><select value={`${sort}:${direction}`} onChange={(event) => { const [nextSort, nextDirection] = event.target.value.split(":"); setSort(nextSort); setDirection(nextDirection); }}><option value="createdAt:desc">Newest first</option><option value="createdAt:asc">Oldest first</option><option value="dueDate:asc">Due date</option><option value="vendorName:asc">Vendor A–Z</option><option value="status:asc">Status</option></select></label>
      </section>
      {error && <div className="payment-alert" role="alert">{error}</div>}
      {notice && <div className="payment-info" role="status">{notice}</div>}
      {(canReview || canApprove) && <section className="panel payment-bulk-actions" aria-label="Bulk payment actions">
        <strong>{selected.length} selected on this page</strong>
        <label>Rejection reason <input aria-label="Rejection reason" maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Required when rejecting" /></label>
        {canApprove && <button className="button button-primary" disabled={!selected.length || busy} onClick={() => void decide("approve")}>Approve selected</button>}
        <button className="button button-danger" disabled={!selected.length || busy} onClick={() => void decide("reject")}>Reject selected</button>
      </section>}
      <section className="panel payment-table-panel">
        <div className="table-heading"><div><h2>Requests</h2><p>{loading ? <LoadingState inline label="Loading…" /> : `${items.length} shown · page ${page} of ${pages}`}</p></div><button className="icon-button" aria-label="Refresh requests" onClick={() => void load()}><ArrowDownUp size={17} /></button></div>
        <div className="payment-table-wrap">
          <table className="payment-table"><thead>
            <tr>{(canReview || canApprove) && <th><input type="checkbox" aria-label="Select all eligible requests on this page" disabled={!actionable.length || busy} checked={actionable.length > 0 && actionable.every((item) => selected.includes(item.id))} onChange={(event) => setSelected(event.target.checked ? actionable.map((item) => item.id) : [])} /></th>}<th>Transaction ID</th><th>Vendor / Invoice</th><th>Project</th><th>Invoice amount</th><th>USD equivalent</th><th>Due date</th><th>Submitted</th><th>Requestor</th><th>Status</th><th /></tr>
            <tr className="payment-column-filters">{(canReview || canApprove) && <th />}
              <th><input aria-label="Filter transaction ID" placeholder="Filter ID" value={columns.transactionId} onChange={(event) => setColumn("transactionId", event.target.value)} /></th>
              <th><input aria-label="Filter vendor" placeholder="Filter vendor" value={vendor} onChange={(event) => { setVendor(event.target.value); setPage(1); }} /></th>
              <th><select aria-label="Filter project in table" value={projectId} onChange={(event) => { setProjectId(event.target.value); setPage(1); }}><option value="">All projects</option>{options.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></th>
              <th><input aria-label="Filter invoice amount" inputMode="decimal" placeholder="Exact amount" value={columns.invoiceAmount} onChange={(event) => setColumn("invoiceAmount", event.target.value)} /></th>
              <th><input aria-label="Filter USD amount" inputMode="decimal" placeholder="Exact amount" value={columns.invoiceAmountUsd} onChange={(event) => setColumn("invoiceAmountUsd", event.target.value)} /></th>
              <th><input aria-label="Filter due date" type="date" value={columns.dueOn} onChange={(event) => setColumn("dueOn", event.target.value)} /></th>
              <th><input aria-label="Filter submission date" type="date" value={columns.submittedOn} onChange={(event) => setColumn("submittedOn", event.target.value)} /></th>
              <th><input aria-label="Filter requestor" placeholder="Filter requestor" value={columns.requestor} onChange={(event) => setColumn("requestor", event.target.value)} /></th>
              <th><select aria-label="Filter status in table" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All statuses</option>{["PENDING_REVIEW", "UNDER_REVIEW", "PENDING_APPROVAL", "NEEDS_INFORMATION", "APPROVED", "REJECTED", "PAID", "CANCELLED"].map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}</select></th><th />
            </tr></thead>
            <tbody>{items.map((item) => <tr key={item.id}>
              {(canReview || canApprove) && <td><input type="checkbox" aria-label={`Select ${item.transactionId}`} disabled={busy || !(item.canApprove || item.canRejectAsAp)} checked={selected.includes(item.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /></td>}
              <td><Link className="transaction-link" href={`/payment-requests/${item.id}`}>{item.transactionId}</Link></td>
              <td><strong>{item.vendorName || "—"}</strong><small>Invoice {item.invoiceNumber || "—"}</small></td>
              <td>{item.project?.name ?? "—"}</td>
              <td>{item.invoiceAmount && item.currency ? `${item.currency.symbol} ${displayAmount(item.invoiceAmount, item.currency.code, item.currency.decimalPlaces)}` : "—"}</td>
              <td>{item.invoiceAmountUsd ? displayAmount(item.invoiceAmountUsd, "USD") : "—"}</td>
              <td>{item.dueDate ?? "—"}</td><td>{item.submittedAt ? new Date(item.submittedAt).toLocaleDateString() : "—"}</td><td>{item.requestor.fullName}</td>
              <td><span className={`status-pill status-${item.statusLabel.toLowerCase().replaceAll(" ", "-")}`}>{item.statusLabel}</span>{item.remittancePending && <small>Remittance pending</small>}</td>
              <td>{canCreate && item.statusLabel === "Draft" ? <Link className="table-action" href={`/payment-requests/${item.id}/edit`}>Edit</Link> : <Link className="table-action" href={`/payment-requests/${item.id}`} aria-label="View request"><ArrowRight size={16} /></Link>}</td>
            </tr>)}
              {!loading && !items.length && <tr><td className="table-empty" colSpan={(canReview || canApprove) ? 11 : 10}>No payment requests match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="payment-pagination"><span>Page {page} of {pages}</span><div><button className="button button-secondary" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><button className="button button-secondary" disabled={page >= pages || loading} onClick={() => setPage((value) => Math.min(pages, value + 1))}>Next</button></div></div>
      </section>
    </div>
  );
}
