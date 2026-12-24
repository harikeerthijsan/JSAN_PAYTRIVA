"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LoadingState, useToastState } from "@/components/toast";

type Card = { label: string; kind: "count" | "amount"; value: string | number; currency?: string };
type Overview = {
  dateBasis: string;
  cards: Record<string, Card>;
  coverage: { total: number; converted: number; missingConversion: number; missingDate: number };
  projectTotals: Array<{ key: string; label: string; count: number; totalUsd: string; missingConversion: number }>;
  recentBookings: Array<{ id: string; bookingNumber: string | null; supplierName: string | null; bookingType: string | null; bookingDate: string | null; status: string; travelerCount: number }>;
};

// Each card links to the matching filtered All Bookings view.
const DRILLDOWN: Record<string, string> = {
  totalBookings: "/travel/bookings",
  flightBookings: "/travel/bookings?type=Flight",
  hotelBookings: "/travel/bookings?type=Hotel",
  pendingBookings: "/travel/bookings?status=DRAFT",
  cancelledBookings: "/travel/bookings?status=CANCELLED",
  totalTravelExpenses: "/travel/bookings",
  pendingBilling: "/travel/bookings",
};

export function TravelOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useToastState("error");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/travel/overview");
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "Unable to load the overview.");
        setData(body);
        setError("");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Unable to load the overview.");
      } finally {
        setLoading(false);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [setError]);

  if (loading) return <div className="panel travel-placeholder"><LoadingState label="Loading overview…" /></div>;
  if (error) return <div className="panel payment-alert" role="alert">{error}</div>;
  if (!data) return <div className="panel travel-placeholder">No data.</div>;

  const cardOrder = ["totalBookings", "flightBookings", "hotelBookings", "pendingBookings", "cancelledBookings", "totalTravelExpenses", "pendingBilling"];
  return (
    <div className="travel-overview">
      <div className="travel-kpi-grid">
        {cardOrder.map((key) => {
          const card = data.cards[key];
          if (!card) return null;
          return (
            <Link key={key} href={DRILLDOWN[key] ?? "/travel/bookings"} className="travel-kpi-card">
              <span className="travel-kpi-label">{card.label}</span>
              <strong className="travel-kpi-value">{card.kind === "amount" ? `$${card.value}` : card.value}</strong>
              <small className="travel-kpi-kind">{card.kind === "amount" ? `Amount · ${card.currency ?? "USD"}` : "Count"}</small>
            </Link>
          );
        })}
      </div>
      {data.coverage.missingConversion > 0 && (
        <p className="travel-findings travel-findings-warn">{data.coverage.missingConversion} of {data.coverage.total} expenses have no USD conversion and are excluded from the expense total (never counted as zero). Basis: {data.dateBasis}.</p>
      )}
      <section className="panel travel-panel travel-project-totals">
        <div className="table-heading"><div><h2>Travel expenses by project</h2></div></div>
        <div className="table-responsive">
          <table className="payment-table travel-table">
            <thead><tr><th scope="col">Project</th><th scope="col">Expenses</th><th scope="col">Total (USD)</th><th scope="col">Missing USD amount</th></tr></thead>
            <tbody>
              {data.projectTotals.length === 0 ? (
                <tr><td colSpan={4} className="table-empty">No travel expenses yet.</td></tr>
              ) : data.projectTotals.map((project) => (
                <tr key={project.key}>
                  <th scope="row">{project.label}</th>
                  <td>{project.count}</td>
                  <td>{project.missingConversion === project.count ? "—" : project.totalUsd}</td>
                  <td>{project.missingConversion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="panel travel-panel">
        <div className="table-heading"><div><h2>Recent bookings</h2><p>Your five most recently updated travel bookings.</p></div></div>
        <div className="table-responsive">
          <table className="data-table travel-table">
            <thead><tr><th>Booking #</th><th>Supplier</th><th>Type</th><th>Booking date</th><th>Travelers</th><th>Status</th></tr></thead>
            <tbody>
              {data.recentBookings.length === 0 ? <tr><td colSpan={6} className="table-empty">No bookings yet.</td></tr> : data.recentBookings.map((booking) => (
                <tr key={booking.id}>
                  <td><Link className="table-action" href={`/travel/bookings?search=${encodeURIComponent(booking.bookingNumber ?? "")}`}>{booking.bookingNumber ?? "—"}</Link></td>
                  <td>{booking.supplierName ?? "—"}</td>
                  <td>{booking.bookingType ?? "—"}</td>
                  <td>{booking.bookingDate ?? "—"}</td>
                  <td>{booking.travelerCount}</td>
                  <td><span className={`status-pill status-pill-${booking.status.toLowerCase()}`}>{booking.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
