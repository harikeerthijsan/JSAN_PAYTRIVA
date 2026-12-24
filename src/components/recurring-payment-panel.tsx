"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { Repeat } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { toast, useToastState } from "@/components/toast";

type Schedule = { frequency: "MONTHLY" | "QUARTERLY" | "YEARLY"; dayOfMonth: number; nextRunAt: string; isActive: boolean; lastRunAt: string | null; lastRequestId: string | null };
const FREQUENCY_LABELS: Record<Schedule["frequency"], string> = { MONTHLY: "Every month", QUARTERLY: "Every 3 months", YEARLY: "Every year" };

/** Lets the requestor repeat a submitted payment: a pre-filled draft is created on each due date. */
export function RecurringPaymentPanel({ requestId }: { requestId: string }) {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [eligible, setEligible] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [frequency, setFrequency] = useState<Schedule["frequency"]>("MONTHLY");
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useToastState("error");
  const [confirm, confirmDialog] = useConfirm();

  useEffect(() => {
    let active = true;
    fetch(`/api/payment-requests/${requestId}/recurring`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((result: { schedule: Schedule | null; eligible: boolean } | null) => {
        if (!active || !result) return;
        setSchedule(result.schedule);
        setEligible(result.eligible);
        if (result.schedule) { setFrequency(result.schedule.frequency); setDayOfMonth(result.schedule.dayOfMonth); }
      })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [requestId]);

  async function send(method: "PUT" | "DELETE") {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/payment-requests/${requestId}/recurring`, {
        method,
        headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined,
        body: method === "PUT" ? JSON.stringify({ frequency, dayOfMonth }) : undefined,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to update the recurring payment.");
      setSchedule(result.schedule);
      setEditing(false);
      toast.success(method === "DELETE" ? "Recurring payment stopped." : "Recurring schedule saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update the recurring payment.");
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    const confirmed = await confirm({
      title: "Stop this recurring payment?",
      message: <p>No more drafts will be created. Drafts and requests already created are not affected.</p>,
      confirmLabel: "Stop repeating",
      danger: true,
    });
    if (confirmed) await send("DELETE");
  }

  // An active schedule stays visible (so it can be stopped) even if the request is no longer eligible.
  if (!loaded || (!eligible && !schedule?.isActive)) return null;
  const active = schedule?.isActive;
  return (
    <section className="panel payment-detail-card recurring-panel">
      {confirmDialog}
      <div className="panel-heading"><div><h2>Recurring payment</h2><p>For rent, subscriptions and other regular invoices</p></div><Repeat size={18} /></div>
      {active && !editing && (
        <div className="recurring-summary">
          <p><strong>{FREQUENCY_LABELS[schedule.frequency]}</strong> on day {schedule.dayOfMonth}. Next draft: <strong>{schedule.nextRunAt}</strong>.</p>
          <p className="recurring-help">On that day you get a pre-filled draft. Add the new invoice number, dates and file, then submit it for approval as usual.</p>
          {schedule.lastRequestId && <p className="recurring-help">Latest draft: <Link href={`/payment-requests/${schedule.lastRequestId}`}>open it</Link></p>}
          <div className="recurring-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => setEditing(true)}>Change schedule</button>
            <button className="button button-danger" type="button" disabled={busy} aria-busy={busy} onClick={() => void stop()}>Stop repeating</button>
          </div>
        </div>
      )}
      {(!active || editing) && (
        <form className="recurring-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void send("PUT"); }}>
          {!active && <p className="recurring-help">Repeat this payment automatically: PAYTRIVA prepares a draft with the same vendor, amounts and allocation on each due date.</p>}
          <div className="recurring-fields">
            <label className="payment-field"><span>Repeats</span>
              <select value={frequency} onChange={(event) => setFrequency(event.target.value as Schedule["frequency"])}>
                {Object.entries(FREQUENCY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="payment-field"><span>Day of the month</span>
              <input type="number" min={1} max={31} value={dayOfMonth} onChange={(event) => setDayOfMonth(Math.min(31, Math.max(1, Number(event.target.value) || 1)))} />
              <small>Short months use their last day.</small>
            </label>
          </div>
          <div className="recurring-actions">
            {editing && <button className="button button-secondary" type="button" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>}
            <button className="button button-primary" type="submit" disabled={busy} aria-busy={busy}><Repeat size={15} /> {active ? "Save schedule" : "Make recurring"}</button>
          </div>
        </form>
      )}
      {error && <div className="payment-alert" role="alert">{error}</div>}
    </section>
  );
}
