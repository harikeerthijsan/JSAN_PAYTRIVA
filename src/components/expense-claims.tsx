"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { EXPENSE_CLAIM_LABELS, EXPENSE_CLAIM_STATUSES, normalizeAmount, type ExpenseClaimStatusKey } from "@/lib/expense-claim-rules";
import { LoadingState, useToastState } from "@/components/toast";

type Claim = {
  id: string;
  expenseNumber: string;
  status: ExpenseClaimStatusKey;
  approvedAmount: string | null;
  approvedCurrency: string | null;
  comment: string | null;
  updatedByName: string | null;
  createdAt: string;
  updatedAt: string;
};

type ClaimEvent = {
  id: string;
  actorName: string;
  fromStatus: ExpenseClaimStatusKey | null;
  toStatus: ExpenseClaimStatusKey;
  expenseNumber: string;
  approvedAmount: string | null;
  approvedCurrency: string | null;
  comment: string | null;
  createdAt: string;
};

type ClaimRow = {
  bookingId: string;
  bookingNumber: string | null;
  supplierName: string | null;
  bookingType: string | null;
  bookingDate: string | null;
  route: string | null;
  bookedAmount: string | null;
  bookedCurrency: string | null;
  bookingStatus: string;
  finalizedAt: string | null;
  createdByName: string;
  clientApprover: string | null;
  claim: Claim | null;
};

type ClaimDetail = { claimable: boolean; bookingStatus: string; canManage: boolean; claim: Claim | null; events: ClaimEvent[] };

const FILTERS: Array<{ value: string; label: string }> = [
  { value: "", label: "All" },
  { value: "NEW", label: "Awaiting expense number" },
  ...EXPENSE_CLAIM_STATUSES.map((status) => ({ value: status, label: EXPENSE_CLAIM_LABELS[status] })),
];

function money(amount: string | null, currency: string | null) {
  if (!amount) return "—";
  const value = Number(amount);
  return `${currency ?? ""} ${Number.isFinite(value) ? value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 }) : amount}`.trim();
}

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function ClaimStatusPill({ claim }: { claim: Pick<Claim, "status"> | null }) {
  if (!claim) return <span className="status-pill claim-pill-new">Awaiting expense number</span>;
  return <span className={`status-pill claim-pill-${claim.status.toLowerCase()}`}>{EXPENSE_CLAIM_LABELS[claim.status]}</span>;
}

export function ExpenseClaims({ canManage, initialStatus = "" }: { canManage: boolean; initialStatus?: string }) {
  const [rows, setRows] = useState<ClaimRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState(FILTERS.some((filter) => filter.value === initialStatus) ? initialStatus : "");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useToastState("error");
  const [selected, setSelected] = useState<ClaimRow | null>(null);
  const pageSize = 25;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (status) params.set("status", status);
      if (search.trim()) params.set("search", search.trim());
      const response = await fetch(`/api/travel/expense-claims?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to load expense claims.");
      setRows(data.items);
      setTotal(data.total);
      setCounts(data.counts ?? {});
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load expense claims.");
    } finally {
      setLoading(false);
    }
  }, [page, status, search, setError]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 250);
    return () => clearTimeout(timer);
  }, [load]);

  const exportParams = new URLSearchParams({ format: "xlsx" });
  if (status) exportParams.set("status", status);
  if (search.trim()) exportParams.set("search", search.trim());
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const allCount = Object.values(counts).reduce((sum, value) => sum + value, 0);

  return (
    <div className="panel travel-panel">
      <div className="table-heading">
        <div><h2>External bookings</h2><p>{canManage ? "Open a booking to add its expense number, the client's decision and comments." : "Read-only view of the Expense Team's claims."}</p></div>
        <a className="button button-secondary" href={`/api/travel/expense-claims?${exportParams.toString()}`}><Download size={14} /> Export Excel</a>
      </div>
      <div className="claim-filters" role="tablist" aria-label="Claim status">
        {FILTERS.map((filter) => {
          const count = filter.value ? counts[filter.value] ?? 0 : allCount;
          return (
            <button key={filter.value || "all"} type="button" role="tab" aria-selected={status === filter.value} className={`claim-filter${status === filter.value ? " claim-filter-active" : ""}`} onClick={() => { setPage(1); setStatus(filter.value); }}>
              {filter.label} <span>{count}</span>
            </button>
          );
        })}
      </div>
      <div className="travel-list-toolbar">
        <input className="travel-search" type="search" placeholder="Search booking #, supplier, PNR, expense #…" value={search} onChange={(event) => { setPage(1); setSearch(event.target.value); }} />
      </div>
      {error && <p className="payment-alert" role="alert">{error}</p>}
      <div className="table-responsive">
        <table className="payment-table travel-table">
          <thead><tr><th>Booking #</th><th>Supplier</th><th>Booking date</th><th>Travel Desk</th><th>Booked</th><th>Expense #</th><th>Claim status</th><th>Approved</th><th className="travel-actions-cell">Actions</th></tr></thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="table-empty"><LoadingState label="Loading expense claims…" /></td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={9} className="table-empty"><strong>No external bookings found</strong><span>Finalized bookings marked as an external bill appear here.</span></td></tr>
            ) : rows.map((row) => (
              <tr key={row.bookingId}>
                <td>{row.bookingNumber ?? "—"}{row.bookingStatus === "CANCELLED" && <small className="claim-cancelled">Booking cancelled</small>}</td>
                <td>{row.supplierName ?? "—"}{row.route && <small className="travel-muted claim-sub">{row.route}</small>}</td>
                <td>{row.bookingDate ?? "—"}</td>
                <td>{row.createdByName}</td>
                <td>{money(row.bookedAmount, row.bookedCurrency)}</td>
                <td>{row.claim?.expenseNumber ?? <span className="travel-muted">—</span>}</td>
                <td><ClaimStatusPill claim={row.claim} /></td>
                <td>{row.claim?.status === "APPROVED" ? money(row.claim.approvedAmount, row.claim.approvedCurrency) : "—"}</td>
                <td className="travel-actions-cell">
                  <div className="travel-row-actions">
                    <button className="table-action" type="button" onClick={() => setSelected(row)}>{canManage && row.bookingStatus !== "CANCELLED" ? (row.claim ? "Update" : "Add expense #") : "View"}</button>
                    <Link className="table-action" href={`/travel/bookings?open=${row.bookingId}`}>Booking</Link>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-footer">
        <span><strong>{total}</strong> booking{total === 1 ? "" : "s"}</span>
        <span className="travel-pager">
          <button className="table-action" type="button" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button className="table-action" type="button" disabled={page >= pages} onClick={() => setPage((value) => Math.min(pages, value + 1))}>Next</button>
        </span>
      </div>
      {selected && <ClaimDrawer row={selected} onClose={() => setSelected(null)} onSaved={() => { void load(); }} />}
    </div>
  );
}

function ClaimDrawer({ row, onClose, onSaved }: { row: ClaimRow; onClose: () => void; onSaved: () => void }) {
  const [detail, setDetail] = useState<ClaimDetail | null>(null);
  const [loadError, setLoadError] = useToastState("error");

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    fetch(`/api/travel/bookings/${row.bookingId}/expense-claim`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load this claim.");
        if (active) { setDetail(data); setLoadError(""); }
      })
      .catch((reason: unknown) => { if (active) setLoadError(reason instanceof Error ? reason.message : "Unable to load this claim."); });
    return () => { active = false; };
  }, [row.bookingId, reloadKey, setLoadError]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop claim-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="claim-drawer" role="dialog" aria-modal="true" aria-labelledby="claim-drawer-title">
        <div className="claim-drawer-head">
          <div>
            <span className="eyebrow">EXPENSE CLAIM</span>
            <h2 id="claim-drawer-title">{row.bookingNumber ?? "Travel booking"}</h2>
            <p>{[row.supplierName, row.route, row.bookingDate].filter(Boolean).join(" · ")}</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>
        <dl className="claim-facts">
          <div><dt>Booked amount</dt><dd>{money(row.bookedAmount, row.bookedCurrency)}</dd></div>
          <div><dt>Travel Desk</dt><dd>{row.createdByName}</dd></div>
          <div><dt>Approved by (client)</dt><dd>{row.clientApprover ?? "—"}</dd></div>
          <div><dt>Status</dt><dd><ClaimStatusPill claim={detail?.claim ?? row.claim} /></dd></div>
        </dl>
        {loadError && <p className="payment-alert" role="alert">{loadError}</p>}
        {!detail && !loadError && <LoadingState label="Loading…" />}
        {detail && (
          <>
            {detail.canManage && (
              <ClaimForm
                bookingId={row.bookingId}
                claim={detail.claim}
                defaultCurrency={row.bookedCurrency}
                bookedAmount={row.bookedAmount}
                onSaved={async () => { load(); onSaved(); }}
              />
            )}
            {!detail.canManage && detail.bookingStatus === "CANCELLED" && <p className="payment-info">This booking was cancelled, so its claim is closed.</p>}
            <ClaimHistory events={detail.events} />
          </>
        )}
      </aside>
    </div>
  );
}

function ClaimForm({ bookingId, claim, defaultCurrency, bookedAmount, onSaved }: { bookingId: string; claim: Claim | null; defaultCurrency: string | null; bookedAmount: string | null; onSaved: () => Promise<void> }) {
  const [expenseNumber, setExpenseNumber] = useState(claim?.expenseNumber ?? "");
  const [status, setStatus] = useState<ExpenseClaimStatusKey>(claim?.status ?? "SUBMITTED");
  const [approvedAmount, setApprovedAmount] = useState(claim?.approvedAmount ? normalizeAmount(claim.approvedAmount) : "");
  const [approvedCurrency, setApprovedCurrency] = useState(claim?.approvedCurrency ?? defaultCurrency ?? "");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useToastState("error");
  const [success, setSuccess] = useToastState("success");
  const [fields, setFields] = useState<Record<string, string | string[]>>({});
  const [confirm, confirmDialog] = useConfirm();

  const fieldError = (key: string) => {
    const value = fields[key];
    return value ? <small className="field-error">{Array.isArray(value) ? value[0] : value}</small> : null;
  };

  async function save() {
    if (saving) return;
    const changingApproved = claim?.status === "APPROVED" && (
      status !== "APPROVED" || normalizeAmount(approvedAmount) !== normalizeAmount(claim.approvedAmount ?? "") || approvedCurrency.toUpperCase() !== claim.approvedCurrency
    );
    if (changingApproved && !await confirm({
      title: "Change an approved claim?",
      message: <>This claim was approved for <strong>{money(claim.approvedAmount, claim.approvedCurrency)}</strong>. The change and your reason will be kept in the history.</>,
      confirmLabel: "Change claim",
    })) return;
    setSaving(true);
    setError("");
    setSuccess("");
    setFields({});
    try {
      const response = await fetch(`/api/travel/bookings/${bookingId}/expense-claim`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expenseNumber,
          status,
          approvedAmount: status === "APPROVED" ? approvedAmount : "",
          approvedCurrency: status === "APPROVED" ? approvedCurrency : "",
          comment,
          expectedUpdatedAt: claim?.updatedAt ?? "",
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFields(data.fields ?? {});
        // Someone else changed the claim: show their version. What this user typed stays in the form.
        if (response.status === 409 && !data.fields) await onSaved();
        throw new Error(data.error ?? "The claim could not be saved.");
      }
      setComment("");
      setSuccess(claim ? "Claim updated." : "Expense number saved.");
      await onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The claim could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const needsReason = status === "ON_HOLD" || status === "REJECTED" || (claim?.status === "APPROVED");
  const difference = status === "APPROVED" && bookedAmount && approvedAmount && approvedCurrency.toUpperCase() === (defaultCurrency ?? "").toUpperCase()
    ? Number(bookedAmount) - Number(approvedAmount) : null;

  return (
    <form className="claim-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {confirmDialog}
      <div className="payment-field-grid">
        <label className="payment-field"><span>Expense number <span className="travel-required" aria-hidden="true">*</span></span><input required type="text" maxLength={60} value={expenseNumber} onChange={(event) => setExpenseNumber(event.target.value)} />{fieldError("expenseNumber")}</label>
        <label className="payment-field"><span>Claim status</span>
          <select value={status} onChange={(event) => setStatus(event.target.value as ExpenseClaimStatusKey)}>
            {EXPENSE_CLAIM_STATUSES.map((value) => <option key={value} value={value}>{EXPENSE_CLAIM_LABELS[value]}</option>)}
          </select>
          {fieldError("status")}
        </label>
        {status === "APPROVED" && (
          <>
            <label className="payment-field"><span>Approved amount <span className="travel-required" aria-hidden="true">*</span></span><input required inputMode="decimal" value={approvedAmount} onChange={(event) => setApprovedAmount(event.target.value)} />{fieldError("approvedAmount")}{difference !== null && Number.isFinite(difference) && difference !== 0 && <small>{difference > 0 ? `${difference.toFixed(2)} less than booked` : `${Math.abs(difference).toFixed(2)} more than booked`}</small>}</label>
            <label className="payment-field"><span>Currency <span className="travel-required" aria-hidden="true">*</span></span><input required maxLength={3} value={approvedCurrency} onChange={(event) => setApprovedCurrency(event.target.value.toUpperCase())} />{fieldError("approvedCurrency")}</label>
          </>
        )}
      </div>
      <label className="payment-field"><span>Comment {needsReason && <span className="travel-required" aria-hidden="true">*</span>}</span>
        <textarea rows={3} maxLength={2000} value={comment} placeholder={status === "REJECTED" ? "Why did the client reject the claim?" : status === "ON_HOLD" ? "What is the claim waiting for?" : "Client reply, follow-up or notes"} onChange={(event) => setComment(event.target.value)} />
        {fieldError("comment")}
      </label>
      {error && <p className="payment-alert" role="alert">{error}</p>}
      {success && <p className="payment-success" role="status">{success}</p>}
      <div className="claim-form-actions">
        <button className="button button-primary" type="submit" disabled={saving} aria-busy={saving}>{saving ? "Saving…" : claim ? "Save update" : "Save expense number"}</button>
      </div>
    </form>
  );
}

function ClaimHistory({ events }: { events: ClaimEvent[] }) {
  return (
    <section className="claim-history">
      <h3>History</h3>
      {events.length === 0 ? <p className="travel-muted">No updates yet.</p> : (
        <ol>
          {events.map((event) => (
            <li key={event.id}>
              <div className="claim-history-head">
                <strong>{event.fromStatus === null ? `Expense number ${event.expenseNumber} added` : event.fromStatus === event.toStatus ? "Comment" : `${EXPENSE_CLAIM_LABELS[event.fromStatus]} → ${EXPENSE_CLAIM_LABELS[event.toStatus]}`}</strong>
                <span>{event.actorName} · {when(event.createdAt)}</span>
              </div>
              {event.toStatus === "APPROVED" && <p>Approved amount: {money(event.approvedAmount, event.approvedCurrency)}</p>}
              {event.comment && <p className="claim-comment">{event.comment}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Read-only claim summary shown on a finalized external booking. */
export function ExpenseClaimCard({ bookingId }: { bookingId: string }) {
  const [detail, setDetail] = useState<ClaimDetail | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/travel/bookings/${bookingId}/expense-claim`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: ClaimDetail | null) => { if (active) setDetail(data); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [bookingId]);

  if (!detail || (!detail.claimable && !detail.claim)) return null;
  const claim = detail.claim;
  return (
    <section className="travel-section claim-card">
      <div className="travel-section-head"><h3>Expense claim</h3><ClaimStatusPill claim={claim} /></div>
      {!claim ? (
        <p className="travel-muted">Sent to the Expense Team. They will add the expense number and the client&apos;s decision here.</p>
      ) : (
        <>
          <dl className="claim-facts">
            <div><dt>Expense number</dt><dd>{claim.expenseNumber}</dd></div>
            <div><dt>Approved amount</dt><dd>{claim.status === "APPROVED" ? money(claim.approvedAmount, claim.approvedCurrency) : "—"}</dd></div>
            <div><dt>Last updated</dt><dd>{when(claim.updatedAt)}{claim.updatedByName ? ` by ${claim.updatedByName}` : ""}</dd></div>
          </dl>
          {claim.comment && <p className="claim-comment">{claim.comment}</p>}
          {detail.canManage && <Link className="text-link" href="/travel/expense-claims">Update in Expense claims</Link>}
          <ClaimHistory events={detail.events} />
        </>
      )}
    </section>
  );
}
