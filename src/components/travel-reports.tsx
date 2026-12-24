"use client";

import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { LoadingState, useToastState } from "@/components/toast";

type ReportColumn = { key: string; label: string };
type ReportResult = {
  title: string;
  dateBasis: string;
  currency: string;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
  totals: Record<string, string>;
  coverage: { total: number; converted: number; missingConversion: number; missingDate: number };
};

const REPORT_TYPES = [
  { value: "monthly", label: "Monthly expenses", finance: false },
  { value: "daily", label: "Daily expense breakdown", finance: false },
  { value: "project", label: "Project-wise expenses", finance: false },
  { value: "expense-type", label: "Expense type", finance: false },
  { value: "employee", label: "Employee-wise expenses", finance: false },
  { value: "billing", label: "Billing (status by project)", finance: true },
  { value: "payments", label: "Payments", finance: true },
  { value: "refunds", label: "Refunds", finance: true },
] as const;

type Filters = { from: string; to: string; projectId: string; employeeId: string; expenseType: string; status: string; billing: string; currency: string };
const EMPTY: Filters = { from: "", to: "", projectId: "", employeeId: "", expenseType: "", status: "", billing: "", currency: "" };

function toQuery(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.employeeId) params.set("employeeId", filters.employeeId);
  if (filters.expenseType) params.set("expenseType", filters.expenseType);
  if (filters.status) params.set("status", filters.status);
  if (filters.billing) params.set("billing", filters.billing);
  if (filters.currency) params.set("currency", filters.currency);
  return params.toString();
}

export function TravelReports({ canFinance }: { canFinance: boolean }) {
  const [type, setType] = useState<string>("monthly");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useToastState("error");

  const load = useCallback(async (reportType: string, query: string) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/travel/reports/${reportType}${query ? `?${query}` : ""}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Unable to load the report.");
      setResult(body);
    } catch (reason) {
      setResult(null);
      setError(reason instanceof Error ? reason.message : "Unable to load the report.");
    } finally {
      setLoading(false);
    }
  }, [setError]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(type, toQuery(applied)); }, 0);
    return () => clearTimeout(timer);
  }, [type, applied, load]);

  function applyFilters() { setApplied(filters); }

  function exportXlsx() {
    const query = toQuery(applied);
    // Trigger a file download (an attachment response), not a client-side navigation.
    const anchor = document.createElement("a");
    anchor.href = `/api/travel/reports/${type}?format=xlsx${query ? `&${query}` : ""}`;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  return (
    <div className="travel-reports">
      <div className="travel-report-nav">
        {REPORT_TYPES.map((report) => (
          <button key={report.value} type="button" className={`travel-report-tab${type === report.value ? " travel-report-tab-active" : ""}`} onClick={() => setType(report.value)}>
            {report.label}{report.finance && !canFinance ? " 🔒" : ""}
          </button>
        ))}
      </div>

      <div className="panel travel-report-filters">
        <label className="payment-field"><span>From (booking date)</span><input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
        <label className="payment-field"><span>To (booking date)</span><input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
        <label className="payment-field"><span>Expense type</span><input type="text" value={filters.expenseType} onChange={(event) => setFilters({ ...filters, expenseType: event.target.value })} /></label>
        <label className="payment-field"><span>Booking status</span>
          <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
            <option value="">All</option><option value="DRAFT">Draft</option><option value="FINALIZED">Finalized</option><option value="CANCELLED">Cancelled</option>
          </select>
        </label>
        <label className="payment-field"><span>Billing status</span>
          <select value={filters.billing} onChange={(event) => setFilters({ ...filters, billing: event.target.value })}>
            <option value="">All</option><option value="NOT_BILLED">Not billed</option><option value="BILLED">Billed</option>
          </select>
        </label>
        <label className="payment-field"><span>Currency</span><input type="text" maxLength={3} value={filters.currency} onChange={(event) => setFilters({ ...filters, currency: event.target.value })} /></label>
        <div className="travel-report-filter-actions">
          <button className="button button-secondary" type="button" onClick={() => { setFilters(EMPTY); setApplied(EMPTY); }}>Clear</button>
          <button className="button button-primary" type="button" onClick={applyFilters}>Apply filters</button>
        </div>
      </div>

      <div className="panel travel-panel">
        <div className="table-heading">
          <div><h2>{result?.title ?? REPORT_TYPES.find((report) => report.value === type)?.label}</h2><p>{result ? `Date basis: ${result.dateBasis} · Currency: ${result.currency}` : " "}</p></div>
          <button className="button button-secondary" type="button" onClick={exportXlsx} disabled={loading || !result}><Download size={15} /> Export XLSX</button>
        </div>
        {loading ? <div className="table-empty"><LoadingState label="Loading report…" /></div> : error ? <div className="payment-alert" role="alert">{error}</div> : result ? (
          <>
            <div className="table-responsive">
              <table className="data-table travel-table">
                <thead><tr>{result.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
                <tbody>
                  {result.rows.length === 0 ? <tr><td colSpan={result.columns.length} className="table-empty">No rows for the selected filters.</td></tr> : result.rows.map((row, index) => (
                    <tr key={index}>{result.columns.map((column) => <td key={column.key}>{row[column.key] ?? "—"}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-footer">
              <span>{Object.entries(result.totals).map(([key, value]) => `${key}: ${value}`).join(" · ")}</span>
              <span>Coverage: {result.coverage.converted}/{result.coverage.total} converted{result.coverage.missingConversion > 0 ? ` · ${result.coverage.missingConversion} missing conversion` : ""}{result.coverage.missingDate > 0 ? ` · ${result.coverage.missingDate} missing date` : ""}</span>
            </div>
          </>
        ) : <div className="table-empty">No data.</div>}
      </div>
    </div>
  );
}
