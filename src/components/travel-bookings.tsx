"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, FileText, Loader2, Plus, RefreshCw, Trash2, TriangleAlert, Upload, XCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useConfirm } from "@/components/confirm-dialog";
import { ExpenseClaimCard } from "@/components/expense-claims";
// Loaded on demand: the finance panel only opens inside a booking, and the import panel is only for Travel Desk users.
const TravelFinancePanel = dynamic(() => import("@/components/travel-finance-panel").then((module) => module.TravelFinancePanel), {
  loading: () => <p className="travel-muted">Loading finance details…</p>,
});
const TravelImportPanel = dynamic(() => import("@/components/travel-import-panel").then((module) => module.TravelImportPanel));
import { BookingTypeSelect, ExpenseTypeSelect, TravelFieldSuggestions } from "@/components/travel-field-options";
import { APPROVAL_DOCUMENT_KINDS, TRAVEL_BILL_TYPES, TRAVEL_PAYMENT_SOURCES, approvalDocumentKind, calculateNights, countTravelers, evaluateFinalization, formatTravelAmountUnits, isStayType, isTicketType, splitTravelAmount, travelAmountUnits } from "@/lib/travel-rules";

type FinanceData = { expenses: Array<{ id: string; amountEur: string | null; amountUsd: string | null; fxRate: string | null; fxRateSource: string | null; fxEffectiveDate: string | null; billingStatus: string }>; transactions: Array<{ id: string; source: string; externalId: string | null; amount: string; currencyCode: string; allocatedTotal: string; available: string; allocations: Array<{ id: string; expenseId: string; amount: string; currencyCode: string }>; linkedConfirmation: { amount: string; currencyCode: string; paymentDate: string; paymentAccount: string | null } | null; reconciliationDiscrepancy: { code: string; message: string } | null }>; refunds: Array<{ id: string; expenseId: string; status: string; currencyCode: string; expectedAmount: string | null; receivedTotal: string; receipts: Array<{ id: string; amount: string; receivedDate: string | null }> }>; creditShells: Array<{ id: string; expenseId: string | null; status: string; supplierReference: string | null; amount: string; currencyCode: string; usedTotal: string; remaining: string }>; capDependencies: Array<{ rule: string; message: string }> } | null;

type ListItem = {
  id: string;
  status: string;
  supplierName: string | null;
  bookingNumber: string | null;
  bookingType: string | null;
  bookingDate: string | null;
  travelerCount: number;
  updatedAt: string;
};

type ExpenseRow = {
  id: string;
  travelerUserId: string;
  travelerName: string | null;
  projectId: string;
  projectName: string | null;
  projectCode: string | null;
  expenseType: string;
  currencyCode: string;
  amountLocal: string;
  amountUsd: string;
  remarks: string;
};

type TravelDocument = { id: string; expenseId: string | null; kind: string; filename: string; mimeType: string; sizeBytes: number };
type RuleFinding = { code: string; message: string };
type RuleDependency = { rule: string; message: string };
type Validation = { month: string | null; nights: number | null; blockers: RuleFinding[]; warnings: RuleFinding[]; ruleDependencies: RuleDependency[] };

type BookingState = {
  id: string;
  version: number;
  status: string;
  bookingNumber: string | null;
  bookingType: string;
  supplierName: string;
  supplierReference: string;
  pnr: string;
  bookingDate: string;
  country: string;
  fromCity: string;
  toCity: string;
  checkInDate: string;
  checkOutDate: string;
  ticketCount: string;
  roomCount: string;
  singleProjectEntry: boolean;
  amount: string;
  currencyCode: string;
  remarks: string;
  billType: string;
  approvedByName: string;
  paymentSource: string;
  month: string | null;
  nights: number | null;
  cancelReason: string | null;
  expenses: ExpenseRow[];
  documents: TravelDocument[];
  validation?: Validation;
};

type SaveStatus = "idle" | "saving" | "saved" | "retry" | "conflict";

// Matches MAX_TRAVEL_DOCUMENT_COUNT on the server (all files on a booking, approvals included).
const MAX_EVIDENCE_FILES = 20;
const DOCUMENT_KINDS = [
  { value: "INVOICE", label: "Invoice" },
  { value: "TICKET", label: "Ticket" },
  { value: "VOUCHER", label: "Voucher" },
];
const DOCUMENT_KIND_LABELS: Record<string, string> = {
  ...Object.fromEntries(DOCUMENT_KINDS.map((entry) => [entry.value, entry.label])),
  INTERNAL_APPROVAL: "Approval (internal bill)",
  CLIENT_APPROVAL: "Approval (external bill)",
};
const STATUS_FILTERS = [
  { value: "", label: "All statuses" },
  { value: "DRAFT", label: "Draft" },
  { value: "FINALIZED", label: "Finalized" },
  { value: "CANCELLED", label: "Cancelled" },
];

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `tmp-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

type ApiBooking = {
  id: string; version: number; status: string; bookingNumber: string | null; bookingType: string | null;
  supplierName: string | null; supplierReference: string | null; pnr: string | null; bookingDate: string | null;
  country: string | null; fromCity: string | null; toCity: string | null; checkInDate: string | null; checkOutDate: string | null;
  ticketCount: number | null; roomCount: number | null; singleProjectEntry: boolean;
  amount: string | null; currencyCode: string | null; remarks: string | null; month: string | null; nights: number | null; cancelReason: string | null;
  billType: string | null; approvedByName: string | null; paymentSource: string | null;
  expenses: Array<{ id: string; travelerUserId: string | null; travelerName: string | null; projectId: string | null; projectName: string | null; projectCode: string | null; expenseType: string | null; currencyCode: string | null; amountLocal: string | null; amountUsd: string | null; remarks: string | null }>;
  documents: TravelDocument[];
  validation?: Validation;
};

function toBookingState(data: ApiBooking): BookingState {
  return {
    id: data.id, version: data.version, status: data.status, bookingNumber: data.bookingNumber,
    bookingType: data.bookingType ?? "", supplierName: data.supplierName ?? "", supplierReference: data.supplierReference ?? "",
    pnr: data.pnr ?? "", bookingDate: data.bookingDate ?? "", country: data.country ?? "", fromCity: data.fromCity ?? "",
    toCity: data.toCity ?? "", checkInDate: data.checkInDate ?? "", checkOutDate: data.checkOutDate ?? "",
    ticketCount: data.ticketCount == null ? "" : String(data.ticketCount),
    roomCount: data.roomCount == null ? "" : String(data.roomCount),
    singleProjectEntry: data.singleProjectEntry,
    amount: data.amount ?? "", currencyCode: data.currencyCode ?? "", remarks: data.remarks ?? "",
    billType: data.billType ?? "", approvedByName: data.approvedByName ?? "", paymentSource: data.paymentSource ?? "",
    month: data.month, nights: data.nights, cancelReason: data.cancelReason,
    expenses: data.expenses.map((row) => ({
      id: row.id, travelerUserId: row.travelerUserId ?? "", travelerName: row.travelerName, projectId: row.projectId ?? "",
      projectName: row.projectName, projectCode: row.projectCode, expenseType: row.expenseType ?? "", currencyCode: row.currencyCode ?? "",
      amountLocal: row.amountLocal ?? "", amountUsd: row.amountUsd ?? "", remarks: row.remarks ?? "",
    })),
    documents: data.documents ?? [],
    validation: data.validation,
  };
}

export function TravelBookings({ canDraft, canFinance, canImport = false, initialStatus = "", initialType = "", initialSearch = "", initialOpenId = "" }: { canDraft: boolean; canFinance: boolean; canImport?: boolean; initialStatus?: string; initialType?: string; initialSearch?: string; initialOpenId?: string }) {
  const [view, setView] = useState<"list" | "editor">("list");
  const [list, setList] = useState<ListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [typeFilter, setTypeFilter] = useState(initialType);
  const [listError, setListError] = useState("");
  const [listLoading, setListLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [booking, setBooking] = useState<BookingState | null>(null);
  const pageSize = 20;

  const loadList = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (typeFilter) params.set("type", typeFilter);
      const response = await fetch(`/api/travel/bookings?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to load travel bookings.");
      setList(data.items);
      setTotal(data.total);
      setListError("");
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : "Unable to load travel bookings.");
    } finally {
      setListLoading(false);
    }
  }, [page, search, statusFilter, typeFilter]);

  useEffect(() => {
    const timer = setTimeout(() => { void loadList(); }, 250);
    return () => clearTimeout(timer);
  }, [loadList]);

  async function openBooking(id: string) {
    const response = await fetch(`/api/travel/bookings/${id}`);
    const data = await response.json();
    if (!response.ok) { setListError(data.error ?? "Unable to open this booking."); return; }
    setBooking(toBookingState(data));
    setView("editor");
  }

  // Links such as /travel/bookings?open=<id> (from alerts and Expense claims) open that booking directly.
  const openedFromLink = useRef(false);
  useEffect(() => {
    if (!initialOpenId || openedFromLink.current) return;
    openedFromLink.current = true;
    void openBooking(initialOpenId);
  }, [initialOpenId]);

  async function createBooking() {
    if (creating) return;
    setCreating(true);
    const clientRequestId = newId();
    try {
      const response = await fetch("/api/travel/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientRequestId, singleProjectEntry: true }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to create a booking.");
      setBooking(toBookingState(data));
      setView("editor");
    } catch (reason) {
      setListError(reason instanceof Error ? reason.message : "Unable to create a booking.");
    } finally {
      setCreating(false);
    }
  }

  async function copyBooking(id: string) {
    const response = await fetch(`/api/travel/bookings/${id}/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const data = await response.json();
    if (!response.ok) { setListError(data.error ?? "Unable to copy this booking."); return; }
    setBooking(toBookingState(data));
    setView("editor");
  }

  function backToList() {
    setBooking(null);
    setView("list");
    void loadList();
  }

  if (view === "editor" && booking) {
    return <BookingEditor key={booking.id} initial={booking} canDraft={canDraft} canFinance={canFinance} onBack={backToList} onOpen={openBooking} onAddAnother={createBooking} />;
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <>
    {canImport && <TravelImportPanel onImported={() => { setPage(1); void loadList(); }} />}
    <div className="panel travel-panel">
      <div className="table-heading">
        <div><h2>Supplier reservation bookings</h2><p>Resume a draft, finalize, copy, or cancel. Drafts stay editable; finalized and cancelled bookings are read-only.</p></div>
        {canDraft && <button className="button button-primary" type="button" disabled={creating} onClick={() => void createBooking()}><Plus size={15} /> {creating ? "Creating…" : "New booking"}</button>}
      </div>
      <div className="travel-list-toolbar">
        <input className="travel-search" type="search" placeholder="Search supplier, booking #, reference…" value={search} onChange={(event) => { setPage(1); setSearch(event.target.value); }} />
        <select className="travel-filter" value={statusFilter} onChange={(event) => { setPage(1); setStatusFilter(event.target.value); }}>
          {STATUS_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {typeFilter && <button type="button" className="travel-filter-chip" onClick={() => { setPage(1); setTypeFilter(""); }}>Type: {typeFilter} ✕</button>}
      </div>
      {listError && <p className="payment-alert" role="alert">{listError}</p>}
      <div className="table-responsive">
        <table className="payment-table travel-table">
          <thead><tr><th>Booking #</th><th>Supplier</th><th>Type</th><th>Booking date</th><th>Travelers</th><th>Status</th><th className="travel-actions-cell">Actions</th></tr></thead>
          <tbody>
            {listLoading ? (
              <tr><td colSpan={7} className="table-empty">Loading travel bookings…</td></tr>
            ) : list.length === 0 ? (
              <tr><td colSpan={7} className="table-empty"><strong>No travel bookings found</strong><span>{canDraft ? "Create a new booking or adjust your filters." : "You have no travel bookings."}</span></td></tr>
            ) : (
              list.map((item) => (
                <tr key={item.id}>
                  <td>{item.bookingNumber ?? "—"}</td>
                  <td>{item.supplierName ?? <span className="travel-muted">Untitled draft</span>}</td>
                  <td>{item.bookingType ?? "—"}</td>
                  <td>{item.bookingDate ?? "—"}</td>
                  <td>{item.travelerCount}</td>
                  <td><span className={`status-pill status-pill-${item.status.toLowerCase()}`}>{item.status}</span></td>
                  <td className="travel-actions-cell">
                    <div className="travel-row-actions">
                      <button className="table-action" type="button" onClick={() => void openBooking(item.id)}>{item.status === "DRAFT" ? "Resume" : "Open"}</button>
                      {canDraft && <button className="table-action" type="button" onClick={() => void copyBooking(item.id)}><Copy size={13} /> Copy</button>}
                    </div>
                  </td>
                </tr>
              ))
            )}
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
    </div>
    </>
  );
}

function newExpense(): ExpenseRow {
  return { id: newId(), travelerUserId: "", travelerName: null, projectId: "", projectName: null, projectCode: null, expenseType: "", currencyCode: "", amountLocal: "", amountUsd: "", remarks: "" };
}

function defaultExpenseType(type: string) {
  if (isStayType(type)) return "Accommodation";
  if (/^flights?$/i.test(type)) return "Airfare";
  if (isTicketType(type)) return "Rail fare";
  return type === "Car rental" ? "Ground transport" : type ? "Other" : "";
}

function allocatedExpenses(booking: BookingState): ExpenseRow[] {
  if (!booking.singleProjectEntry) return booking.expenses;
  const currencyCode = booking.currencyCode.trim().toUpperCase();
  const shares = splitTravelAmount(booking.amount, booking.expenses.length, currencyCode);
  return booking.expenses.map((expense, index) => {
    const amountLocal = shares[index];
    const sameAmount = travelAmountUnits(amountLocal) === travelAmountUnits(expense.amountLocal);
    return {
      ...expense,
      expenseType: expense.expenseType || defaultExpenseType(booking.bookingType),
      currencyCode,
      amountLocal,
      amountUsd: currencyCode === "USD" ? amountLocal : sameAmount && expense.currencyCode === currencyCode ? expense.amountUsd : "",
    };
  });
}

function BookingEditor({ initial, canDraft, canFinance, onBack, onOpen, onAddAnother }: { initial: BookingState; canDraft: boolean; canFinance: boolean; onBack: () => void; onOpen: (id: string) => void; onAddAnother: () => void }) {
  const [state, setState] = useState<BookingState>(initial);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [finance, setFinance] = useState<FinanceData>(null);
  const [confirm, confirmDialog] = useConfirm();
  const isDraft = state.status === "DRAFT";
  const readOnly = !isDraft || !canDraft || submitting;
  const isHotel = isStayType(state.bookingType);
  const hasTickets = isTicketType(state.bookingType);
  const { nights, reversed } = calculateNights(state.checkInDate, state.checkOutDate);
  const travelerCount = countTravelers(state.expenses);
  const expenses = allocatedExpenses(state);
  const project = state.expenses[0];
  const currency = state.currencyCode.trim().toUpperCase();
  const total = travelAmountUnits(state.amount);
  const remaining = total !== null && currency && expenses.every((row) => !row.amountLocal || row.currencyCode.trim().toUpperCase() === currency)
    ? expenses.reduce((balance, row) => balance - (travelAmountUnits(row.amountLocal) ?? BigInt(0)), total)
    : null;
  const approvalDocuments = state.documents.filter((document) => APPROVAL_DOCUMENT_KINDS.includes(document.kind));
  const validation = evaluateFinalization(
    { ...state, amount: state.amount, currencyCode: currency, hasApprovalDocument: approvalDocuments.length > 0 },
    expenses,
  );

  // Load finance details (separate from the editable form state) so panel refreshes do
  // not disturb in-progress form edits.
  const loadExtras = useCallback(async () => {
    const response = await fetch(`/api/travel/bookings/${initial.id}`);
    const data = await response.json();
    if (response.ok) setFinance(data.finance ?? null);
  }, [initial.id]);
  useEffect(() => {
    const timer = setTimeout(() => { void loadExtras(); }, 0);
    return () => clearTimeout(timer);
  }, [loadExtras]);

  const stateRef = useRef(state);
  const saveRef = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) clearTimeout(timerRef.current);
    while (!conflictRef.current && (dirtyRef.current || saveRef.current)) {
      if (saveRef.current) {
        if (!await saveRef.current) return false;
        continue;
      }
      dirtyRef.current = false;
      const current = stateRef.current;
      const pending = (async () => {
        setStatus("saving");
        try {
          const response = await fetch(`/api/travel/bookings/${current.id}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              expectedVersion: current.version,
              bookingNumber: current.bookingNumber ?? undefined,
              bookingType: current.bookingType,
              supplierName: current.supplierName,
              supplierReference: current.supplierReference,
              pnr: current.pnr,
              bookingDate: current.bookingDate,
              country: current.country,
              fromCity: current.fromCity,
              toCity: current.toCity,
              checkInDate: current.checkInDate,
              checkOutDate: current.checkOutDate,
              ticketCount: current.ticketCount ? Number(current.ticketCount) : null,
              roomCount: current.roomCount ? Number(current.roomCount) : null,
              singleProjectEntry: current.singleProjectEntry,
              amount: current.amount,
              currencyCode: current.currencyCode,
              remarks: current.remarks,
              billType: current.billType,
              approvedByName: current.approvedByName,
              paymentSource: current.paymentSource,
              expenses: allocatedExpenses(current),
            }),
          });
          const data = await response.json();
          if (response.status === 409) {
            conflictRef.current = true;
            setStatus("conflict");
            return false;
          }
          if (!response.ok) throw new Error(data.error ?? "Unable to save.");
          const latest = reconcile(stateRef.current, data);
          if (stateRef.current === current && current.singleProjectEntry) {
            const savedRows = new Map(toBookingState(data).expenses.map((row) => [row.id, row]));
            latest.expenses = latest.expenses.map((row) => savedRows.get(row.id) ?? row);
          }
          stateRef.current = latest;
          setState(latest);
          setError("");
          setStatus(dirtyRef.current ? "saving" : "saved");
          return true;
        } catch (reason) {
          dirtyRef.current = true;
          setError(reason instanceof Error ? reason.message : "Unable to save.");
          setStatus("retry");
          return false;
        } finally {
          saveRef.current = null;
        }
      })();
      saveRef.current = pending;
      if (!await pending) return false;
    }
    return !conflictRef.current;
  }, []);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  function editBooking(next: BookingState) {
    if (readOnly) return;
    stateRef.current = next;
    setState(next);
    dirtyRef.current = true;
    if (conflictRef.current) return;
    setStatus("saving");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { void flush(); }, 700);
  }

  function setField(field: keyof BookingState, value: string) {
    editBooking({ ...stateRef.current, [field]: value });
  }
  function setExpenses(rows: ExpenseRow[]) {
    editBooking({ ...stateRef.current, expenses: rows });
  }
  function updateRow(id: string, patch: Partial<ExpenseRow>) {
    setExpenses(stateRef.current.expenses.map((row) => row.id === id ? { ...row, ...patch } : row));
  }
  function addRow() {
    const booking = stateRef.current;
    setExpenses([...booking.expenses, { ...newExpense(), currencyCode: booking.currencyCode, expenseType: defaultExpenseType(booking.bookingType) }]);
  }
  function removeRow(id: string) {
    setExpenses(stateRef.current.expenses.filter((row) => row.id !== id));
  }
  function selectTraveler(item: LookupItem | null) {
    if (!item) return;
    const rows = stateRef.current.expenses;
    const template = rows[0];
    if (rows.some((row) => row.travelerUserId === item.id)) return;
    const traveler = { travelerUserId: item.id, travelerName: item.name ?? item.label };
    if (template && !template.travelerUserId) {
      updateRow(template.id, traveler);
      return;
    }
    if (rows.length >= 100) return;
    setExpenses([...rows, {
      ...newExpense(),
      projectId: template?.projectId ?? "",
      projectName: template?.projectName ?? null,
      projectCode: template?.projectCode ?? null,
      expenseType: template?.expenseType ?? "",
      ...traveler,
    }]);
  }
  function selectProject(item: LookupItem | null) {
    const rows = stateRef.current.expenses.length ? stateRef.current.expenses : [newExpense()];
    setExpenses(rows.map((row) => ({
      ...row, projectId: item?.id ?? "", projectName: item?.name ?? null, projectCode: item?.code ?? null,
    })));
  }
  function removeTraveler(id: string) {
    if (stateRef.current.expenses.length > 1) removeRow(id);
    else updateRow(id, { travelerUserId: "", travelerName: null });
  }
  function splitProjects() {
    editBooking({ ...stateRef.current, singleProjectEntry: false, expenses: allocatedExpenses(stateRef.current) });
  }

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/travel/bookings/${stateRef.current.id}`);
    const data = await response.json();
    if (response.ok) {
      conflictRef.current = false;
      dirtyRef.current = false;
      stateRef.current = toBookingState(data);
      setState(stateRef.current);
      setStatus("idle");
      setError("");
    } else setActionError(data.error ?? "Unable to reload.");
  }, []);

  async function finalize(addAnother = false) {
    if (submitting) return;
    setReviewed(true);
    setActionError("");
    if (validation.blockers.length) return;
    setSubmitting(true);
    try {
      if (!await flush()) return;
      const response = await fetch(`/api/travel/bookings/${stateRef.current.id}/finalize`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: stateRef.current.version }),
      });
      const data = await response.json();
      if (!response.ok) {
        setActionError(data.blockers?.map((finding: RuleFinding) => finding.message).join(" ") ?? data.error ?? "Unable to finalize.");
        return;
      }
      stateRef.current = toBookingState(data);
      setState(stateRef.current);
      // Finalizing records the payment and conversions automatically: show them in Finance.
      if (canFinance) void loadExtras();
      if (addAnother) onAddAnother();
      else if (data.warnings?.length) setActionError(data.warnings.map((finding: RuleFinding) => finding.message).join(" "));
    } catch {
      setActionError("Network error while finalizing.");
    } finally {
      setSubmitting(false);
    }
  }

  // Uploads one file; returns an error message, or null when it was saved.
  async function uploadEvidence(kind: string, expenseId: string, file: File): Promise<string | null> {
    const form = new FormData();
    form.set("kind", kind);
    if (expenseId) form.set("expenseId", expenseId);
    form.set("file", file);
    try {
      const response = await fetch(`/api/travel/bookings/${stateRef.current.id}/documents`, { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) return data.error ?? "Unable to upload evidence.";
      stateRef.current = { ...stateRef.current, documents: [...stateRef.current.documents, data] };
      setState(stateRef.current);
      return null;
    } catch {
      return "Network error while uploading.";
    }
  }

  async function uploadApproval(file: File) {
    setActionError("");
    const failure = await uploadEvidence(approvalDocumentKind(stateRef.current.billType), "", file);
    if (failure) setActionError(failure);
  }

  async function removeEvidence(documentId: string) {
    const document = stateRef.current.documents.find((entry) => entry.id === documentId);
    const confirmed = await confirm({
      title: "Remove this file?",
      message: <p><strong>{document?.filename ?? "This file"}</strong> will be deleted from the booking. This cannot be undone.</p>,
      confirmLabel: "Remove file",
      danger: true,
    });
    if (!confirmed) return;
    const response = await fetch(`/api/travel/bookings/${stateRef.current.id}/documents?documentId=${encodeURIComponent(documentId)}`, { method: "DELETE" });
    const data = await response.json();
    if (!response.ok) { setActionError(data.error ?? "Unable to remove evidence."); return; }
    stateRef.current = { ...stateRef.current, documents: stateRef.current.documents.filter((document) => document.id !== documentId) };
    setState(stateRef.current);
  }

  async function submitCancel() {
    if (isDraft && !await flush()) return;
    const response = await fetch(`/api/travel/bookings/${stateRef.current.id}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedVersion: stateRef.current.version, reason: cancelReason }) });
    const data = await response.json();
    if (!response.ok) { setActionError(data.error ?? "Unable to cancel."); return; }
    setCancelOpen(false);
    stateRef.current = toBookingState(data);
    setState(stateRef.current);
  }

  async function copyThis() {
    if (isDraft && !await flush()) return;
    const response = await fetch(`/api/travel/bookings/${stateRef.current.id}/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const data = await response.json();
    if (!response.ok) { setActionError(data.error ?? "Unable to copy."); return; }
    onOpen(data.id);
  }

  return (
    <div className="panel travel-panel travel-editor">
      {confirmDialog}
      {!readOnly && <TravelFieldSuggestions />}
      <div className="travel-editor-top">
        <button className="payment-back" type="button" disabled={submitting} onClick={async () => { if (readOnly || await flush()) onBack(); }}><ArrowLeft size={15} /> All bookings</button>
        <div className="travel-editor-meta">
          <span className={`status-pill status-pill-${state.status.toLowerCase()}`}>{state.status}</span>
          {state.bookingNumber && <span className="travel-muted">{state.bookingNumber}</span>}
          {isDraft && canDraft && <SaveIndicator status={status} />}
        </div>
      </div>

      {state.status === "CANCELLED" && <div className="travel-conflict" role="status"><XCircle size={16} /><div><strong>This booking is cancelled.</strong><span>Reason: {state.cancelReason}. Evidence is retained. No refund, credit, or payment change was made.</span></div></div>}
      {state.status !== "DRAFT" && state.billType === "EXTERNAL" && <ExpenseClaimCard bookingId={state.id} />}
      {state.status === "FINALIZED" && <div className="travel-finalized" role="status"><Check size={16} /><div><strong>This booking is finalized.</strong><span>It is read-only. You can copy it into a new draft or cancel it.</span></div></div>}
      {status === "conflict" && <div className="travel-conflict" role="alert"><TriangleAlert size={16} /><div><strong>This booking changed in another session.</strong><span>Your edits are kept here and have not been saved. Reload to replace them with the saved values.</span></div><button className="button button-secondary" type="button" onClick={() => void refresh()}><RefreshCw size={14} /> Reload latest</button></div>}
      {status === "retry" && <div className="payment-alert" role="alert">{error || "Unable to save."} <button className="table-action" type="button" onClick={() => void flush()}>Retry</button></div>}
      {actionError && <div className="payment-alert" role="alert">{actionError}</div>}

      <section className="travel-section">
          <h2>Booking details</h2>
          {!readOnly && <p className="travel-muted"><span className="travel-required">*</span> Required to finalize.</p>}
          <div className="payment-field-grid">
            <BookingTypeSelect value={state.bookingType} readOnly={readOnly} onChange={(value) => {
              const current = stateRef.current;
              editBooking({ ...current, bookingType: value, expenses: current.singleProjectEntry ? current.expenses.map((row) => ({ ...row, expenseType: "" })) : current.expenses });
            }} />
            <label className="payment-field"><span>Supplier name <span className="travel-required" aria-hidden="true">*</span></span><input required type="text" value={state.supplierName} readOnly={readOnly} onChange={(event) => setField("supplierName", event.target.value)} /></label>
            <label className="payment-field"><span>Booking date <span className="travel-required" aria-hidden="true">*</span></span><input required type="date" value={state.bookingDate} readOnly={readOnly} onChange={(event) => setField("bookingDate", event.target.value)} />{state.month && <small>Month: {state.month}</small>}</label>
            {(isHotel || state.checkInDate || state.checkOutDate) && <label className="payment-field"><span>Check-in</span><input type="date" value={state.checkInDate} readOnly={readOnly} onChange={(event) => setField("checkInDate", event.target.value)} /></label>}
            {(isHotel || state.checkInDate || state.checkOutDate) && <label className="payment-field"><span>Check-out</span><input type="date" value={state.checkOutDate} readOnly={readOnly} onChange={(event) => setField("checkOutDate", event.target.value)} />{isHotel && nights !== null && <small>{reversed ? "Check-out is before check-in" : `${nights} night(s)`}</small>}</label>}
            {isHotel && <ReservationQuantity label="Rooms" value={state.roomCount} readOnly={readOnly} onChange={(value) => setField("roomCount", value)} />}
            {hasTickets && <ReservationQuantity label="Tickets" value={state.ticketCount} readOnly={readOnly} onChange={(value) => setField("ticketCount", value)} />}
          </div>
      </section>

      <section className="travel-section">
        <h2>Travelers and cost</h2>
        <div className="payment-field-grid">
          {state.singleProjectEntry && (
            <>
              <div>
                <LookupSelect kind="employee" label={isHotel ? "Add guests" : "Add travelers"} valueId="" valueLabel={null} readOnly={readOnly} onSelect={selectTraveler} excludedIds={state.expenses.map((row) => row.travelerUserId)} />
                <ul className="travel-selected-people">
                  {state.expenses.filter((row) => row.travelerUserId).map((row) => (
                    <li key={row.id}>{row.travelerName ?? row.travelerUserId}{!readOnly && <button type="button" className="icon-button" aria-label={`Remove ${row.travelerName ?? "traveler"}`} onClick={() => removeTraveler(row.id)}><XCircle size={14} /></button>}</li>
                  ))}
                </ul>
              </div>
              <LookupSelect kind="project" label="Project" required valueId={project?.projectId ?? ""} valueLabel={project?.projectName ? [project.projectCode, project.projectName].filter(Boolean).join(" · ") : null} readOnly={readOnly} onSelect={selectProject} />
            </>
          )}
          <label className="payment-field">
            <span>Supplier booking total {state.singleProjectEntry && <span className="travel-required" aria-hidden="true">*</span>}</span>
            <input required={state.singleProjectEntry} type="text" inputMode="decimal" value={state.amount} readOnly={readOnly} aria-invalid={Boolean(state.amount && total === null)} onChange={(event) => setField("amount", event.target.value)} />
            {state.amount && total === null && <small className="travel-required">Enter a valid amount with up to 6 decimal places.</small>}
          </label>
          <label className="payment-field">
            <span>Currency {state.singleProjectEntry && <span className="travel-required" aria-hidden="true">*</span>}</span>
            <input required={state.singleProjectEntry} type="text" list={readOnly ? undefined : "travel-currency-options"} autoComplete="off" maxLength={3} value={state.currencyCode} readOnly={readOnly} onChange={(event) => setField("currencyCode", event.target.value)} placeholder="USD / EUR / GBP" />
          </label>
        </div>
        {state.singleProjectEntry ? (
          !readOnly && <button className="button button-secondary" type="button" onClick={splitProjects}>Split across projects</button>
        ) : (
          <>
            <ExpenseRows state={state} readOnly={readOnly} addRow={addRow} removeRow={removeRow} updateRow={updateRow} />
            {remaining !== null && <p className={remaining < BigInt(0) ? "travel-required" : "travel-muted"}>
              {remaining < BigInt(0) ? "Overallocated" : "Left to allocate"} {formatTravelAmountUnits(remaining < BigInt(0) ? -remaining : remaining)} {currency}
            </p>}
          </>
        )}
      </section>

      <section className="travel-section">
        <h2>Billing and approval</h2>
        <div className="payment-field-grid">
          <label className="payment-field">
            <span>Bill type <span className="travel-required" aria-hidden="true">*</span></span>
            <select required value={state.billType} disabled={readOnly} onChange={(event) => setField("billType", event.target.value)}>
              <option value="">Select internal or external</option>
              {TRAVEL_BILL_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="payment-field">
            <span>Payment source <span className="travel-required" aria-hidden="true">*</span></span>
            <select required value={state.paymentSource} disabled={readOnly} onChange={(event) => setField("paymentSource", event.target.value)}>
              <option value="">Select Pleo or third party</option>
              {TRAVEL_PAYMENT_SOURCES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="payment-field">
            <span>Approved by <span className="travel-required" aria-hidden="true">*</span></span>
            <input required type="text" maxLength={160} placeholder="Name of the person who approved" value={state.approvedByName} readOnly={readOnly} onChange={(event) => setField("approvedByName", event.target.value)} />
          </label>
        </div>
        <ApprovalUpload documents={approvalDocuments} readOnly={readOnly} onUpload={uploadApproval} onRemove={removeEvidence} />
      </section>

      <details className="travel-advanced">
        <summary>More details and optional attachments</summary>
            <div className="payment-field-grid">
            <label className="payment-field"><span>Supplier reference</span><input type="text" value={state.supplierReference} readOnly={readOnly} onChange={(event) => setField("supplierReference", event.target.value)} /></label>
            <label className="payment-field"><span>PNR</span><input type="text" value={state.pnr} readOnly={readOnly} onChange={(event) => setField("pnr", event.target.value)} /></label>
              <label className="payment-field"><span>Country</span><input type="text" list={readOnly ? undefined : "travel-country-options"} autoComplete="off" value={state.country} readOnly={readOnly} onChange={(event) => setField("country", event.target.value)} /></label>
              <label className="payment-field"><span>From city</span><input type="text" value={state.fromCity} readOnly={readOnly} onChange={(event) => setField("fromCity", event.target.value)} /></label>
              <label className="payment-field"><span>To city</span><input type="text" value={state.toCity} readOnly={readOnly} onChange={(event) => setField("toCity", event.target.value)} /></label>
              <label className="payment-field travel-field-wide"><span>Remarks</span><input type="text" value={state.remarks} readOnly={readOnly} onChange={(event) => setField("remarks", event.target.value)} /></label>
            </div>
        <EvidencePanel state={state} readOnly={readOnly} onUpload={uploadEvidence} onRemove={removeEvidence} />
      </details>

      <section className="travel-section">
        <h2>Booking summary</h2>
        <p className="travel-booking-summary">
          {state.singleProjectEntry && project?.projectName && <span>{project.projectName}</span>}
          <span>{travelerCount} {isHotel ? (travelerCount === 1 ? "guest" : "guests") : (travelerCount === 1 ? "traveler" : "travelers")}</span>
          {isHotel && state.roomCount && <span>{state.roomCount} {state.roomCount === "1" ? "room" : "rooms"}</span>}
          {isHotel && !reversed && nights !== null && <span>{nights} {nights === 1 ? "night" : "nights"}</span>}
          {hasTickets && state.ticketCount && <span>{state.ticketCount} {state.ticketCount === "1" ? "ticket" : "tickets"}</span>}
          {total !== null && currency && <strong>{currency} {formatTravelAmountUnits(total)}</strong>}
        </p>
        {isDraft && canDraft && reviewed && validation.blockers.length > 0 && (
          <div className="travel-findings travel-findings-blocker" role="alert">
            <strong>Complete these fields to finalize</strong>
            <ul>{validation.blockers.map((finding) => <li key={finding.code}>{finding.message}</li>)}</ul>
          </div>
        )}
        <div className="travel-step-actions travel-review-actions">
          {isDraft && canDraft && <>
            <button className="button button-secondary" type="button" disabled={submitting} onClick={() => void flush()}>Save draft</button>
            <button className="button button-primary" type="button" disabled={submitting} onClick={() => void finalize()}><Check size={15} /> Finalize booking</button>
            <button className="button button-secondary" type="button" disabled={submitting} onClick={() => void finalize(true)}>Finalize &amp; add another</button>
          </>}
          {canDraft && <button className="button button-secondary" type="button" disabled={submitting} onClick={() => void copyThis()}><Copy size={14} /> Duplicate</button>}
          {canDraft && state.status !== "CANCELLED" && <button className="button button-secondary travel-danger" type="button" disabled={submitting} onClick={() => setCancelOpen(true)}><XCircle size={14} /> Cancel booking</button>}
        </div>
          {cancelOpen && (
            <div className="travel-cancel-box">
              <label className="payment-field"><span>Cancellation reason <span className="travel-required" aria-hidden="true">*</span></span><textarea required rows={3} value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} /></label>
              <div className="travel-step-actions">
                <button className="button button-secondary" type="button" onClick={() => setCancelOpen(false)}>Keep booking</button>
                <button className="button button-primary travel-danger" type="button" disabled={cancelReason.trim().length < 3} onClick={() => void submitCancel()}>Confirm cancellation</button>
              </div>
            </div>
          )}
          {canFinance && (
            <TravelFinancePanel
              bookingId={state.id}
              expenses={state.expenses.map((row) => ({ id: row.id, travelerName: row.travelerName, expenseType: row.expenseType, amountLocal: row.amountLocal, currencyCode: row.currencyCode }))}
              finance={finance}
              onChanged={() => void loadExtras()}
            />
          )}
      </section>
    </div>
  );
}

function ReservationQuantity({ label, value, readOnly, onChange }: { label: string; value: string; readOnly: boolean; onChange: (value: string) => void }) {
  return (
    <label className="payment-field">
      <span>{label}</span>
      <input type="text" inputMode="numeric" value={value} readOnly={readOnly} onChange={(event) => {
        const next = event.target.value;
        if (next === "" || (/^[1-9]\d*$/.test(next) && Number(next) <= 2147483647)) onChange(next);
      }} />
    </label>
  );
}

function ExpenseRows({ state, readOnly, addRow, removeRow, updateRow }: { state: BookingState; readOnly: boolean; addRow: () => void; removeRow: (id: string) => void; updateRow: (id: string, patch: Partial<ExpenseRow>) => void }) {
  return (
    <div className="travel-subsection">
      <div className="travel-section-head"><h3>Traveler expenses</h3>{!readOnly && <button className="button button-secondary" type="button" onClick={addRow}><Plus size={14} /> Add traveler row</button>}</div>
      {state.expenses.length === 0 ? (
        <p className="travel-muted">No traveler rows yet.</p>
      ) : (
        <div className="travel-rows">
          {state.expenses.map((row, index) => (
            <div className="travel-row" key={row.id}>
              <div className="travel-row-head"><strong>Traveler {index + 1}</strong>{!readOnly && <button className="icon-button" type="button" aria-label={`Remove traveler ${index + 1}`} onClick={() => removeRow(row.id)}><Trash2 size={15} /></button>}</div>
              <div className="travel-row-grid">
                <LookupSelect kind="employee" label="Traveler (employee)" readOnly={readOnly} valueId={row.travelerUserId} valueLabel={row.travelerName} onSelect={(item) => updateRow(row.id, { travelerUserId: item?.id ?? "", travelerName: item?.label ?? null })} />
                <LookupSelect kind="project" label="Project" readOnly={readOnly} valueId={row.projectId} valueLabel={row.projectName ? (row.projectCode ? `${row.projectCode} — ${row.projectName}` : row.projectName) : null} onSelect={(item) => updateRow(row.id, { projectId: item?.id ?? "", projectName: item?.name ?? null, projectCode: item?.code ?? null })} />
                <ExpenseTypeSelect value={row.expenseType} readOnly={readOnly} onChange={(value) => updateRow(row.id, { expenseType: value })} />
                <label className="payment-field"><span>Currency <span className="travel-required" aria-hidden="true">*</span></span><input required type="text" list={readOnly ? undefined : "travel-currency-options"} autoComplete="off" maxLength={3} value={row.currencyCode} readOnly={readOnly} onChange={(event) => updateRow(row.id, { currencyCode: event.target.value })} /></label>
                <label className="payment-field"><span>Amount (local) <span className="travel-required" aria-hidden="true">*</span></span><input required type="text" inputMode="decimal" value={row.amountLocal} readOnly={readOnly} onChange={(event) => updateRow(row.id, { amountLocal: event.target.value })} /></label>
                <label className="payment-field"><span>Amount (USD)</span><input type="text" inputMode="decimal" value={row.amountUsd} readOnly={readOnly} onChange={(event) => updateRow(row.id, { amountUsd: event.target.value })} /></label>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ApprovalUpload({ documents, readOnly, onUpload, onRemove }: { documents: TravelDocument[]; readOnly: boolean; onUpload: (file: File) => Promise<void>; onRemove: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  async function onFile(file: File | null) {
    if (!file) return;
    setError("");
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setError("The approval document must be a PDF.");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setBusy(true);
    await onUpload(file);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div className="travel-subsection">
      <div className="travel-section-head"><h3>Approval document (PDF) <span className="travel-required" aria-hidden="true">*</span></h3></div>
      {documents.length > 0 ? (
        <div className="travel-file-list">
          {documents.map((document) => (
            <div className="payment-file-item" key={document.id}>
              <FileText size={17} />
              <span><strong>{document.filename}</strong><small>{DOCUMENT_KIND_LABELS[document.kind] ?? document.kind} · {(document.sizeBytes / 1024 / 1024).toFixed(2)} MB</small></span>
              <a className="table-action" href={`/api/travel/documents/${document.id}`}>Download</a>
              {!readOnly && <button className="icon-button" type="button" aria-label={`Remove ${document.filename}`} onClick={() => void onRemove(document.id)}><Trash2 size={15} /></button>}
            </div>
          ))}
        </div>
      ) : (
        <p className="travel-muted">No approval document uploaded.</p>
      )}
      {!readOnly && (
        <div className="travel-evidence-upload">
          <label className="button button-secondary"><Upload size={14} /> {busy ? "Uploading…" : documents.length ? "Upload another PDF" : "Upload approval PDF"}<input ref={inputRef} type="file" hidden accept=".pdf,application/pdf" onChange={(event) => void onFile(event.target.files?.[0] ?? null)} /></label>
        </div>
      )}
      {error && <p className="travel-required" role="alert">{error}</p>}
    </div>
  );
}

function EvidencePanel({ state, readOnly, onUpload, onRemove }: { state: BookingState; readOnly: boolean; onUpload: (kind: string, expenseId: string, file: File) => Promise<string | null>; onRemove: (id: string) => Promise<void> }) {
  const documents = state.documents.filter((document) => !APPROVAL_DOCUMENT_KINDS.includes(document.kind));
  const [kind, setKind] = useState("INVOICE");
  const [expenseId, setExpenseId] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ saved: number; failures: string[] } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const remainingSlots = Math.max(0, MAX_EVIDENCE_FILES - state.documents.length);

  // Upload the selected files one after another so each is validated and saved individually.
  async function onFiles(list: FileList | null) {
    const files = list ? Array.from(list) : [];
    if (inputRef.current) inputRef.current.value = "";
    if (!files.length) return;
    const failures: string[] = [];
    const accepted = files.slice(0, remainingSlots);
    for (const file of files.slice(remainingSlots)) failures.push(`${file.name}: this booking can hold at most ${MAX_EVIDENCE_FILES} files.`);
    let saved = 0;
    setResult(null);
    for (const [index, file] of accepted.entries()) {
      setProgress({ done: index, total: accepted.length });
      const failure = await onUpload(kind, expenseId, file);
      if (failure) failures.push(`${file.name}: ${failure}`);
      else saved += 1;
    }
    setProgress(null);
    setResult({ saved, failures });
  }

  return (
    <div className="travel-subsection">
      <div className="travel-section-head"><h3>Invoices and other evidence (optional)</h3></div>
      {!readOnly && (
        <div className="travel-evidence-upload">
          <select value={kind} onChange={(event) => setKind(event.target.value)} aria-label="Evidence type">{DOCUMENT_KINDS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          <select value={expenseId} onChange={(event) => setExpenseId(event.target.value)} aria-label="Attach to traveler">
            <option value="">Shared (whole reservation)</option>
            {state.expenses.map((row, index) => <option key={row.id} value={row.id}>Traveler {index + 1}{row.travelerName ? ` — ${row.travelerName}` : ""}</option>)}
          </select>
          <label className={`button button-secondary${progress || !remainingSlots ? " button-disabled" : ""}`} aria-disabled={Boolean(progress) || !remainingSlots}>
            <Upload size={14} /> {progress ? `Uploading ${progress.done + 1} of ${progress.total}…` : "Upload files"}
            <input ref={inputRef} type="file" hidden multiple disabled={Boolean(progress) || !remainingSlots} accept=".pdf,.xls,.xlsx,.jpg,.jpeg,.png" onChange={(event) => void onFiles(event.target.files)} />
          </label>
        </div>
      )}
      {!readOnly && <p className="travel-muted">You can select several files at once (for example, all invoices). Up to {MAX_EVIDENCE_FILES} files per booking; {remainingSlots} remaining.</p>}
      {result && (result.failures.length > 0 ? (
        <div className="payment-alert" role="alert">
          {result.saved > 0 && <p>{result.saved} file(s) uploaded.</p>}
          <p>{result.failures.length} file(s) could not be uploaded:</p>
          <ul>{result.failures.map((failure) => <li key={failure}>{failure}</li>)}</ul>
        </div>
      ) : (
        <p className="travel-muted" role="status">{result.saved} file(s) uploaded.</p>
      ))}
      {documents.length === 0 ? (
        <p className="travel-muted">No evidence attached.</p>
      ) : (
        <div className="travel-file-list">
          {documents.map((document) => (
            <div className="payment-file-item" key={document.id}>
              <FileText size={17} />
              <span><strong>{document.filename}</strong><small>{DOCUMENT_KIND_LABELS[document.kind] ?? document.kind}{document.expenseId ? " · traveler-scoped" : " · shared"} · {(document.sizeBytes / 1024 / 1024).toFixed(2)} MB</small></span>
              <a className="table-action" href={`/api/travel/documents/${document.id}`}>Download</a>
              {!readOnly && <button className="icon-button" type="button" aria-label={`Remove ${document.filename}`} onClick={() => void onRemove(document.id)}><Trash2 size={15} /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function reconcile(current: BookingState, data: { version: number; bookingNumber: string | null; month: string | null; nights: number | null; expenses: Array<{ id: string; travelerName: string | null; projectName: string | null; projectCode: string | null }> }): BookingState {
  const snapshots = new Map(data.expenses.map((row) => [row.id, row]));
  return {
    ...current,
    version: data.version,
    bookingNumber: data.bookingNumber ?? current.bookingNumber,
    month: data.month,
    nights: data.nights,
    expenses: current.expenses.map((row) => {
      const snapshot = snapshots.get(row.id);
      return snapshot ? { ...row, travelerName: snapshot.travelerName, projectName: snapshot.projectName, projectCode: snapshot.projectCode } : row;
    }),
  };
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === "saving") return <span className="travel-save travel-save-busy"><Loader2 size={14} className="travel-spin" /> Saving…</span>;
  if (status === "saved") return <span className="travel-save travel-save-ok"><Check size={14} /> Saved</span>;
  if (status === "retry") return <span className="travel-save travel-save-warn"><TriangleAlert size={14} /> Retry</span>;
  if (status === "conflict") return <span className="travel-save travel-save-warn"><TriangleAlert size={14} /> Conflict</span>;
  return <span className="travel-save travel-save-idle">All changes saved</span>;
}

type LookupItem = { id: string; label: string; name?: string; code?: string | null };

function LookupSelect({ kind, label, valueId, valueLabel, readOnly, onSelect, required = false, excludedIds = [] }: { kind: "employee" | "project"; label: string; valueId: string; valueLabel: string | null; readOnly: boolean; onSelect: (item: LookupItem | null) => void; required?: boolean; excludedIds?: string[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LookupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/travel/lookups?kind=${kind}&q=${encodeURIComponent(query)}`, { signal: controller.signal });
        const data = await response.json();
        if (response.ok && !controller.signal.aborted) {
          setResults((data.items as Array<{ id: string; fullName?: string; email?: string; name?: string; code?: string | null }>).map((item) => (
            kind === "employee"
              ? { id: item.id, label: `${item.fullName}${item.email ? ` · ${item.email}` : ""}`, name: item.fullName }
              : { id: item.id, label: item.code ? `${item.code} — ${item.name}` : (item.name ?? ""), name: item.name, code: item.code ?? null }
          )));
        }
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 300);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [kind, query, open]);

  useEffect(() => {
    function onClickAway(event: MouseEvent) { if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false); }
    document.addEventListener("mousedown", onClickAway);
    return () => document.removeEventListener("mousedown", onClickAway);
  }, []);

  const choices = results.filter((item) => !excludedIds.includes(item.id));
  function choose(item: LookupItem) {
    onSelect(item);
    setOpen(false);
    setQuery("");
    setResults([]);
  }
  return (
    <div className="payment-field travel-lookup" ref={boxRef}>
      <span>{label} {required && <span className="travel-required" aria-hidden="true">*</span>}</span>
      {valueId ? (
        <div className="travel-lookup-selected"><span>{valueLabel ?? valueId}</span>{!readOnly && <button type="button" className="icon-button" aria-label={`Clear ${label}`} onClick={() => onSelect(null)}><Trash2 size={14} /></button>}</div>
      ) : (
        <input type="text" aria-label={label} aria-required={required} readOnly={readOnly} placeholder={`Search ${kind === "employee" ? "employees" : "projects"}…`} value={query} onFocus={() => !readOnly && setOpen(true)} onChange={(event) => { setResults([]); setQuery(event.target.value); setOpen(true); }} onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
          if (event.key === "Enter" && open && !loading && choices.length === 1) {
            event.preventDefault();
            choose(choices[0]);
          }
        }} />
      )}
      {open && !valueId && !readOnly && (
        <div className="travel-lookup-menu">
          {loading ? <div className="travel-lookup-empty">Searching…</div> : choices.length === 0 ? <div className="travel-lookup-empty">No matches</div> : choices.map((item) => (
            <button type="button" key={item.id} className="travel-lookup-option" onClick={() => choose(item)}>{item.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
