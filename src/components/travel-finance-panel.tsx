"use client";

import { useState } from "react";

type ExpenseLite = { id: string; travelerName: string | null; expenseType: string; amountLocal: string; currencyCode: string };
type ExpenseFinance = { id: string; amountEur: string | null; amountUsd: string | null; fxRate: string | null; fxRateSource: string | null; fxEffectiveDate: string | null; billingStatus: string };
type Allocation = { id: string; expenseId: string; amount: string; currencyCode: string };
type Transaction = { id: string; source: string; externalId: string | null; amount: string; currencyCode: string; allocatedTotal: string; available: string; allocations: Allocation[]; linkedConfirmation: { amount: string; currencyCode: string; paymentDate: string; paymentAccount: string | null } | null; reconciliationDiscrepancy: { code: string; message: string } | null };
type Refund = { id: string; expenseId: string; status: string; currencyCode: string; expectedAmount: string | null; receivedTotal: string; receipts: Array<{ id: string; amount: string; receivedDate: string | null }> };
type CreditShell = { id: string; expenseId: string | null; status: string; supplierReference: string | null; amount: string; currencyCode: string; usedTotal: string; remaining: string };
type Finance = { expenses: ExpenseFinance[]; transactions: Transaction[]; refunds: Refund[]; creditShells: CreditShell[]; capDependencies: Array<{ rule: string; message: string }> } | null;

export function TravelFinancePanel({ bookingId, expenses, finance, onChanged }: {
  bookingId: string;
  expenses: ExpenseLite[];
  finance: Finance;
  onChanged: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function call(url: string, body: unknown, label: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.blocker ? `${data.error} ${data.blocker.message}` : (data.error ?? `Unable to ${label}.`));
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to ${label}.`);
    } finally {
      setBusy(false);
    }
  }

  const financeById = new Map((finance?.expenses ?? []).map((item) => [item.id, item]));

  return (
    <section className="travel-section travel-finance">
      <h2>Finance</h2>
      {error && <div className="payment-alert" role="alert">{error}</div>}

      <div className="travel-subsection">
        <h3>Expense financials &amp; billing</h3>
        <div className="table-responsive">
          <table className="data-table travel-table">
            <thead><tr><th>Traveler</th><th>Original</th><th>USD</th><th>EUR</th><th>Billing</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {expenses.length === 0 ? <tr><td colSpan={6} className="table-empty">No traveler expenses.</td></tr> : expenses.map((expense) => {
                const fx = financeById.get(expense.id);
                const billed = fx?.billingStatus === "BILLED";
                return (
                  <tr key={expense.id}>
                    <td>{expense.travelerName ?? "—"}</td>
                    <td>{expense.amountLocal ? `${expense.amountLocal} ${expense.currencyCode}` : "—"}</td>
                    <td>{fx?.amountUsd ?? "—"}</td>
                    <td>{fx?.amountEur ?? "—"}</td>
                    <td><span className={`status-pill ${billed ? "status-pill-finalized" : "status-pill-draft"}`}>{billed ? "BILLED" : "NOT BILLED"}</span></td>
                    <td className="travel-row-actions">
                      <button className="table-action" type="button" disabled={busy} onClick={() => call(`/api/travel/bookings/${bookingId}/expenses/${expense.id}/fx`, {}, "convert")}>Convert FX</button>
                      <button className="table-action" type="button" disabled={busy} onClick={() => call(`/api/travel/bookings/${bookingId}/expenses/${expense.id}/billing`, { status: billed ? "NOT_BILLED" : "BILLED" }, "update billing")}>{billed ? "Mark not billed" : "Mark billed"}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="travel-subsection">
        <h3>Payment transactions</h3>
        {(finance?.transactions ?? []).length === 0 ? <p className="travel-muted">No transactions recorded.</p> : (finance?.transactions ?? []).map((transaction) => (
          <div className="travel-finance-card" key={transaction.id}>
            <div className="travel-finance-card-head">
              <strong>{transaction.source} · {transaction.amount} {transaction.currencyCode}</strong>
              {transaction.linkedConfirmation && <span className="status-pill status-pill-finalized">Linked confirmation</span>}
              {transaction.reconciliationDiscrepancy && <span className="status-pill status-pill-cancelled" title={transaction.reconciliationDiscrepancy.message}>Reconciliation discrepancy</span>}
            </div>
            <small className="travel-muted">Allocated {transaction.allocatedTotal} · Available {transaction.available}{transaction.externalId ? ` · ext ${transaction.externalId}` : ""}</small>
            {transaction.reconciliationDiscrepancy && <p className="travel-findings travel-findings-warn">{transaction.reconciliationDiscrepancy.message}</p>}
            <ul className="travel-alloc-list">{transaction.allocations.map((allocation) => <li key={allocation.id}>{allocation.amount} {allocation.currencyCode} → {expenses.find((expense) => expense.id === allocation.expenseId)?.travelerName ?? allocation.expenseId.slice(0, 6)}</li>)}</ul>
            <AddAllocation bookingId={bookingId} transactionId={transaction.id} currency={transaction.currencyCode} expenses={expenses} busy={busy} onAdd={(body) => call(`/api/travel/bookings/${bookingId}/transactions/${transaction.id}/allocations`, body, "allocate")} />
          </div>
        ))}
        <RecordTransaction expenses={expenses} busy={busy} onRecord={(body) => call(`/api/travel/bookings/${bookingId}/transactions`, body, "record transaction")} />
      </div>

      <div className="travel-subsection">
        <h3>Refunds</h3>
        {(finance?.refunds ?? []).map((refund) => (
          <div className="travel-finance-card" key={refund.id}>
            <strong>{refund.status} · expected {refund.expectedAmount ?? "—"} {refund.currencyCode} · received {refund.receivedTotal}</strong>
            <AddReceipt currency={refund.currencyCode} busy={busy} onAdd={(body) => call(`/api/travel/bookings/${bookingId}/refunds/${refund.id}/receipts`, body, "add receipt")} />
          </div>
        ))}
        <AddRefund expenses={expenses} busy={busy} onAdd={(body) => call(`/api/travel/bookings/${bookingId}/expenses/${body.expenseId}/refunds`, { expectedAmount: body.expectedAmount, currencyCode: body.currencyCode }, "add refund")} />
      </div>

      <div className="travel-subsection">
        <h3>Supplier credit shells</h3>
        {(finance?.creditShells ?? []).map((shell) => (
          <div className="travel-finance-card" key={shell.id}>
            <strong>{shell.status} · {shell.amount} {shell.currencyCode} · used {shell.usedTotal} · remaining {shell.remaining}</strong>
            <AddUsage busy={busy} onAdd={(body) => call(`/api/travel/bookings/${bookingId}/credit-shells/${shell.id}/usages`, { ...body, currencyCode: shell.currencyCode }, "record usage")} />
          </div>
        ))}
        <AddCreditShell expenses={expenses} busy={busy} onAdd={(body) => call(`/api/travel/bookings/${bookingId}/expenses/${body.expenseId}/credit-shells`, { amount: body.amount, currencyCode: body.currencyCode, supplierReference: body.supplierReference }, "add credit shell")} />
      </div>

      <div className="travel-findings travel-findings-info">
        <strong>Caps (not calculated)</strong>
        <ul>{(finance?.capDependencies ?? []).map((dependency) => <li key={dependency.rule}><em>{dependency.rule}</em>: {dependency.message}</li>)}</ul>
      </div>
    </section>
  );
}

function RecordTransaction({ expenses, busy, onRecord }: { expenses: ExpenseLite[]; busy: boolean; onRecord: (body: Record<string, unknown>) => void }) {
  const [source, setSource] = useState("");
  const [amount, setAmount] = useState("");
  const [currencyCode, setCurrency] = useState("");
  const [externalId, setExternalId] = useState("");
  const [allocExpense, setAllocExpense] = useState("");
  const [allocAmount, setAllocAmount] = useState("");
  return (
    <div className="travel-inline-form">
      <input type="text" placeholder="Source (e.g. Pleo)" value={source} onChange={(event) => setSource(event.target.value)} />
      <input type="text" inputMode="decimal" placeholder="Amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <input type="text" maxLength={3} placeholder="CCY" value={currencyCode} onChange={(event) => setCurrency(event.target.value)} />
      <input type="text" placeholder="External/Pleo ID" value={externalId} onChange={(event) => setExternalId(event.target.value)} />
      <select value={allocExpense} onChange={(event) => setAllocExpense(event.target.value)}><option value="">No allocation</option>{expenses.map((expense, index) => <option key={expense.id} value={expense.id}>Traveler {index + 1}</option>)}</select>
      <input type="text" inputMode="decimal" placeholder="Alloc amount" value={allocAmount} onChange={(event) => setAllocAmount(event.target.value)} />
      <button className="button button-primary" type="button" disabled={busy || !source || !amount || !currencyCode} onClick={() => onRecord({ clientRequestId: crypto.randomUUID(), source, amount, currencyCode, externalId: externalId || undefined, allocations: allocExpense && allocAmount ? [{ expenseId: allocExpense, amount: allocAmount, currencyCode }] : undefined })}>Record transaction</button>
    </div>
  );
}

function AddAllocation({ transactionId, currency, expenses, busy, onAdd }: { bookingId: string; transactionId: string; currency: string; expenses: ExpenseLite[]; busy: boolean; onAdd: (body: Record<string, unknown>) => void }) {
  const [expenseId, setExpenseId] = useState("");
  const [amount, setAmount] = useState("");
  return (
    <div className="travel-inline-form">
      <select value={expenseId} onChange={(event) => setExpenseId(event.target.value)} aria-label={`Allocate ${transactionId}`}><option value="">Traveler…</option>{expenses.map((expense, index) => <option key={expense.id} value={expense.id}>Traveler {index + 1}</option>)}</select>
      <input type="text" inputMode="decimal" placeholder="Amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <button className="table-action" type="button" disabled={busy || !expenseId || !amount} onClick={() => onAdd({ expenseId, amount, currencyCode: currency })}>Allocate</button>
    </div>
  );
}

function AddReceipt({ currency, busy, onAdd }: { currency: string; busy: boolean; onAdd: (body: Record<string, unknown>) => void }) {
  const [amount, setAmount] = useState("");
  return (
    <div className="travel-inline-form">
      <input type="text" inputMode="decimal" placeholder="Receipt amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <button className="table-action" type="button" disabled={busy || !amount} onClick={() => onAdd({ amount, currencyCode: currency })}>Add receipt</button>
    </div>
  );
}

function AddRefund({ expenses, busy, onAdd }: { expenses: ExpenseLite[]; busy: boolean; onAdd: (body: { expenseId: string; expectedAmount?: string; currencyCode: string }) => void }) {
  const [expenseId, setExpenseId] = useState("");
  const [expectedAmount, setExpected] = useState("");
  const [currencyCode, setCurrency] = useState("");
  return (
    <div className="travel-inline-form">
      <select value={expenseId} onChange={(event) => setExpenseId(event.target.value)}><option value="">Traveler…</option>{expenses.map((expense, index) => <option key={expense.id} value={expense.id}>Traveler {index + 1}</option>)}</select>
      <input type="text" inputMode="decimal" placeholder="Expected amount" value={expectedAmount} onChange={(event) => setExpected(event.target.value)} />
      <input type="text" maxLength={3} placeholder="CCY" value={currencyCode} onChange={(event) => setCurrency(event.target.value)} />
      <button className="table-action" type="button" disabled={busy || !expenseId || !currencyCode} onClick={() => onAdd({ expenseId, expectedAmount: expectedAmount || undefined, currencyCode })}>Add refund</button>
    </div>
  );
}

function AddUsage({ busy, onAdd }: { busy: boolean; onAdd: (body: Record<string, unknown>) => void }) {
  const [amount, setAmount] = useState("");
  return (
    <div className="travel-inline-form">
      <input type="text" inputMode="decimal" placeholder="Usage amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <button className="table-action" type="button" disabled={busy || !amount} onClick={() => onAdd({ amount })}>Record usage</button>
    </div>
  );
}

function AddCreditShell({ expenses, busy, onAdd }: { expenses: ExpenseLite[]; busy: boolean; onAdd: (body: { expenseId: string; amount: string; currencyCode: string; supplierReference?: string }) => void }) {
  const [expenseId, setExpenseId] = useState("");
  const [amount, setAmount] = useState("");
  const [currencyCode, setCurrency] = useState("");
  const [supplierReference, setRef] = useState("");
  return (
    <div className="travel-inline-form">
      <select value={expenseId} onChange={(event) => setExpenseId(event.target.value)}><option value="">Traveler…</option>{expenses.map((expense, index) => <option key={expense.id} value={expense.id}>Traveler {index + 1}</option>)}</select>
      <input type="text" inputMode="decimal" placeholder="Amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <input type="text" maxLength={3} placeholder="CCY" value={currencyCode} onChange={(event) => setCurrency(event.target.value)} />
      <input type="text" placeholder="Supplier ref" value={supplierReference} onChange={(event) => setRef(event.target.value)} />
      <button className="table-action" type="button" disabled={busy || !expenseId || !amount || !currencyCode} onClick={() => onAdd({ expenseId, amount, currencyCode, supplierReference: supplierReference || undefined })}>Add credit shell</button>
    </div>
  );
}
