/**
 * PAYTRIVA demo data seeder (LOCAL/DEV ONLY).
 *
 * Creates realistic, properly-structured sample records tagged `PTR-DEMO-*` so the
 * calendar, dashboard, and reports show genuine aggregations. Re-running first removes
 * any previous PTR-DEMO data. This is NOT for production.
 *
 *   npx tsx --conditions=react-server scripts/demo-seed.ts
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { PaymentStatus, Prisma, TravelBookingStatus, TravelBillingStatus, TravelRefundStatus, TravelCreditShellStatus } from "../src/generated/prisma/client";
import { db } from "../src/lib/db";

const TRAVEL_DEMO_PREFIX = "PTR-DEMO-TRV-";
const USD_PER = { USD: 1, EUR: 1.08, GBP: 1.27 } as const;

// Remove previous travel demo bookings. All booking children (expenses, transactions, refunds,
// credit shells, documents) cascade on delete, so one deleteMany clears the whole tree.
async function clearTravelDemo() {
  const removed = await db.travelBooking.deleteMany({ where: { bookingNumber: { startsWith: TRAVEL_DEMO_PREFIX } } });
  if (removed.count) console.info(`Removed ${removed.count} previous demo travel bookings.`);
}

const EUR_RATE = "1.08";
const vendors = ["Globex Corp", "Initech LLC", "Umbrella Supplies", "Stark Industries", "Wayne Enterprises", "Acme Services", "Soylent Foods", "Hooli Tech"];

const utcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const daysAhead = (n: number) => new Date(Date.now() + n * 86_400_000);
const monthsAgo = (n: number) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - n); return d; };
function nextWednesday(from: Date): Date {
  const d = utcDay(from);
  return new Date(d.getTime() + (((3 - d.getUTCDay() + 7) % 7)) * 86_400_000);
}

async function ensureUser(email: string, fullName: string, roleKey: string, password: string) {
  const hash = await bcrypt.hash(password, 12);
  const user = await db.user.upsert({
    where: { email },
    create: { email, fullName, passwordHash: hash, isActive: true, activatedAt: new Date() },
    update: { fullName, passwordHash: hash, isActive: true, activatedAt: new Date() },
  });
  const role = await db.role.findUniqueOrThrow({ where: { key: roleKey } });
  if (!(await db.userRole.findFirst({ where: { userId: user.id, roleId: role.id } }))) {
    await db.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
  return user;
}

// Travel Management demo data: a spread of flight/hotel/other bookings across statuses, currencies,
// projects, travelers, and billing states, plus a few payment transactions, a refund, and a credit
// shell so Overview KPIs and every Travel report (monthly, project, employee, payments, refunds,
// billing) show genuine aggregations. Owned by a demo Travel Desk login; admins see it via
// travel:read_all.
async function seedTravelDemo() {
  const creator = await ensureUser("traveldesk@jsanconsulting.com", "Tess Traveldesk", "TRAVEL_DESK", "Travel!Desk2026");
  const admin = await db.user.findUniqueOrThrow({ where: { email: "admin@paytriva.local" } });
  const requestor = await db.user.findUniqueOrThrow({ where: { email: "request@jsanconsulting.com" } });
  const approver = await db.user.findUniqueOrThrow({ where: { email: "approver@jsanconsulting.com" } });
  const projByCode = new Map((await db.paymentProject.findMany({ where: { code: { in: ["DEMO-APL", "DEMO-HEL", "DEMO-ORI"] } } })).map((p) => [p.code, p]));
  const travelers = [
    { user: creator, name: "Tess Traveldesk" },
    { user: requestor, name: "Test Requestor" },
    { user: approver, name: "Dana Approver" },
  ];

  const usd = (amount: number, currency: keyof typeof USD_PER) => new Prisma.Decimal((amount * USD_PER[currency]).toFixed(2));

  type ExpenseSpec = { type: string; project: "DEMO-APL" | "DEMO-HEL" | "DEMO-ORI"; traveler: number; currency: keyof typeof USD_PER; amount: number; billed?: boolean };
  type BookingSpec = {
    type: "Flight" | "Hotel" | "Other"; supplier: string; status: TravelBookingStatus;
    bookingDate: Date; country?: string; fromCity?: string; toCity?: string; cancelReason?: string;
    expenses: ExpenseSpec[];
    transaction?: { source: string; externalId: string; currency: keyof typeof USD_PER; amount: number; allocateToExpense: number };
    refund?: { expense: number; currency: keyof typeof USD_PER; expected: number; received: number };
    creditShell?: { currency: keyof typeof USD_PER; amount: number; used: number };
  };

  const specs: BookingSpec[] = [
    { type: "Flight", supplier: "Lufthansa", status: TravelBookingStatus.FINALIZED, bookingDate: monthsAgo(2), country: "Germany", fromCity: "London", toCity: "Frankfurt",
      expenses: [{ type: "Flight", project: "DEMO-APL", traveler: 0, currency: "EUR", amount: 820, billed: true }],
      transaction: { source: "Pleo", externalId: "PLEO-10021", currency: "EUR", amount: 820, allocateToExpense: 0 } },
    { type: "Hotel", supplier: "Marriott", status: TravelBookingStatus.FINALIZED, bookingDate: monthsAgo(1), country: "USA",
      expenses: [{ type: "Hotel", project: "DEMO-HEL", traveler: 1, currency: "USD", amount: 1340 }] },
    { type: "Flight", supplier: "British Airways", status: TravelBookingStatus.FINALIZED, bookingDate: daysAgo(20), country: "UK", fromCity: "London", toCity: "Edinburgh",
      expenses: [
        { type: "Flight", project: "DEMO-ORI", traveler: 0, currency: "GBP", amount: 540, billed: true },
        { type: "Other", project: "DEMO-ORI", traveler: 0, currency: "GBP", amount: 60 },
      ],
      transaction: { source: "XPENSEIT", externalId: "XP-55012", currency: "GBP", amount: 600, allocateToExpense: 0 } },
    { type: "Hotel", supplier: "Hilton", status: TravelBookingStatus.DRAFT, bookingDate: daysAgo(10), country: "France",
      expenses: [{ type: "Hotel", project: "DEMO-APL", traveler: 2, currency: "EUR", amount: 980 }] },
    { type: "Other", supplier: "CityCabs", status: TravelBookingStatus.FINALIZED, bookingDate: daysAgo(5), country: "USA",
      expenses: [{ type: "Ground transport", project: "DEMO-HEL", traveler: 1, currency: "USD", amount: 220, billed: true }] },
    { type: "Flight", supplier: "Ryanair", status: TravelBookingStatus.CANCELLED, bookingDate: daysAgo(30), country: "Ireland", fromCity: "London", toCity: "Dublin", cancelReason: "Trip postponed by the client.",
      expenses: [{ type: "Flight", project: "DEMO-ORI", traveler: 2, currency: "EUR", amount: 300 }],
      creditShell: { currency: "EUR", amount: 300, used: 120 } },
    { type: "Hotel", supplier: "Hyatt", status: TravelBookingStatus.FINALIZED, bookingDate: monthsAgo(3), country: "USA",
      expenses: [{ type: "Hotel", project: "DEMO-APL", traveler: 0, currency: "USD", amount: 2100, billed: true }],
      refund: { expense: 0, currency: "USD", expected: 150, received: 150 } },
    { type: "Flight", supplier: "Air France", status: TravelBookingStatus.FINALIZED, bookingDate: daysAgo(2), country: "France", fromCity: "Paris", toCity: "Nice",
      expenses: [{ type: "Flight", project: "DEMO-HEL", traveler: 1, currency: "EUR", amount: 450 }] },
  ];

  let seq = 0;
  for (const spec of specs) {
    seq += 1;
    const num = `${TRAVEL_DEMO_PREFIX}${String(seq).padStart(4, "0")}`;
    const finalized = spec.status === TravelBookingStatus.FINALIZED;
    const cancelled = spec.status === TravelBookingStatus.CANCELLED;
    const booking = await db.travelBooking.create({
      data: {
        bookingNumber: num,
        status: spec.status,
        bookingType: spec.type,
        supplierName: spec.supplier,
        supplierReference: `${spec.supplier.slice(0, 3).toUpperCase()}-${String(seq).padStart(3, "0")}`,
        bookingDate: utcDay(spec.bookingDate),
        country: spec.country ?? null,
        fromCity: spec.fromCity ?? null,
        toCity: spec.toCity ?? null,
        createdById: creator.id,
        finalizedAt: finalized ? spec.bookingDate : null,
        finalizedById: finalized ? creator.id : null,
        canceledAt: cancelled ? spec.bookingDate : null,
        canceledById: cancelled ? creator.id : null,
        cancelReason: cancelled ? spec.cancelReason ?? null : null,
        expenses: {
          create: spec.expenses.map((e) => {
            const traveler = travelers[e.traveler];
            const project = projByCode.get(e.project)!;
            return {
              travelerUserId: traveler.user.id,
              travelerName: traveler.name,
              projectId: project.id,
              projectCode: project.code,
              projectName: project.name,
              expenseType: e.type,
              currencyCode: e.currency,
              amountLocal: new Prisma.Decimal(e.amount),
              amountUsd: usd(e.amount, e.currency),
              fxRate: new Prisma.Decimal(USD_PER[e.currency]),
              fxDirection: "LOCAL_TO_USD",
              fxRateSource: "Demo seed",
              fxEffectiveDate: utcDay(spec.bookingDate),
              billingStatus: e.billed ? TravelBillingStatus.BILLED : TravelBillingStatus.NOT_BILLED,
              billedAt: e.billed ? spec.bookingDate : null,
              billedById: e.billed ? admin.id : null,
            };
          }),
        },
      },
      include: { expenses: { orderBy: { createdAt: "asc" } } },
    });

    if (spec.transaction) {
      const t = spec.transaction;
      await db.travelPaymentTransaction.create({
        data: {
          bookingId: booking.id,
          source: t.source,
          externalId: t.externalId,
          amount: new Prisma.Decimal(t.amount),
          currencyCode: t.currency,
          paymentDate: utcDay(spec.bookingDate),
          createdById: creator.id,
          allocations: { create: [{ expenseId: booking.expenses[t.allocateToExpense].id, amount: new Prisma.Decimal(t.amount), currencyCode: t.currency, createdById: creator.id }] },
        },
      });
    }

    if (spec.refund) {
      const r = spec.refund;
      const fullyReceived = r.received >= r.expected;
      await db.travelRefund.create({
        data: {
          bookingId: booking.id,
          expenseId: booking.expenses[r.expense].id,
          expectedAmount: new Prisma.Decimal(r.expected),
          currencyCode: r.currency,
          status: fullyReceived ? TravelRefundStatus.RECEIVED : TravelRefundStatus.PARTIALLY_RECEIVED,
          createdById: creator.id,
          receipts: { create: [{ amount: new Prisma.Decimal(r.received), currencyCode: r.currency, receivedDate: utcDay(daysAgo(3)), reference: `RF-${String(seq).padStart(3, "0")}`, createdById: creator.id }] },
        },
      });
    }

    if (spec.creditShell) {
      const c = spec.creditShell;
      await db.travelCreditShell.create({
        data: {
          bookingId: booking.id,
          expenseId: booking.expenses[0]?.id ?? null,
          amount: new Prisma.Decimal(c.amount),
          currencyCode: c.currency,
          status: c.used >= c.amount ? TravelCreditShellStatus.USED : TravelCreditShellStatus.PARTIALLY_USED,
          expiryDate: utcDay(daysAhead(180)),
          createdById: creator.id,
          usages: c.used > 0 ? { create: [{ amount: new Prisma.Decimal(c.used), usedDate: utcDay(daysAgo(2)), reference: `CS-USE-${String(seq).padStart(3, "0")}`, createdById: creator.id }] } : undefined,
        },
      });
    }
  }

  const count = await db.travelBooking.count({ where: { bookingNumber: { startsWith: TRAVEL_DEMO_PREFIX } } });
  console.info(`Done. ${count} demo travel bookings created.`);
  console.info("Travel Desk: traveldesk@jsanconsulting.com / Travel!Desk2026");
}

async function main() {
  console.info("Seeding PAYTRIVA demo data…");

  // 1) Remove previous demo data (confirmations first due to Restrict FK).
  const prior = await db.paymentRequest.findMany({ where: { transactionId: { startsWith: "PTR-DEMO-" } }, select: { id: true } });
  if (prior.length) {
    const ids = prior.map((r) => r.id);
    await db.paymentConfirmation.deleteMany({ where: { requestId: { in: ids } } });
    await db.paymentRequest.deleteMany({ where: { id: { in: ids } } });
    console.info(`Removed ${ids.length} previous demo requests.`);
  }

  await clearTravelDemo();

  // `--clear` removes demo data without reseeding (e.g. before running the integration suite).
  if (process.argv.includes("--clear")) {
    console.info("Demo data cleared.");
    await db.$disconnect();
    return;
  }

  // 2) Currencies + rates (USD per 1 unit). Rates are illustrative for the demo.
  await db.paymentCurrency.upsert({ where: { code: "EUR" }, create: { code: "EUR", name: "Euro", symbol: "€", decimalPlaces: 2 }, update: { isActive: true } });
  await db.paymentCurrency.upsert({ where: { code: "GBP" }, create: { code: "GBP", name: "British Pound", symbol: "£", decimalPlaces: 2 }, update: { isActive: true } });
  for (const [code, usdPerUnit] of [["EUR", EUR_RATE], ["GBP", "1.27"]] as const) {
    await db.currencyExchangeRate.upsert({
      where: { currencyCode_source_effectiveAt: { currencyCode: code, source: "Demo seed", effectiveAt: monthsAgo(6) } },
      create: { currencyCode: code, usdPerUnit, source: "Demo seed", effectiveAt: monthsAgo(6) },
      update: {},
    });
  }

  // 3) Master data.
  const entity = await db.paymentEntity.upsert({ where: { code: "DEMO-ENT" }, create: { name: "JSAN Consulting (Demo)", code: "DEMO-ENT" }, update: { isActive: true } });
  const projects = await Promise.all([
    db.paymentProject.upsert({ where: { code: "DEMO-APL" }, create: { name: "Project Apollo", code: "DEMO-APL" }, update: { isActive: true } }),
    db.paymentProject.upsert({ where: { code: "DEMO-HEL" }, create: { name: "Project Helios", code: "DEMO-HEL" }, update: { isActive: true } }),
    db.paymentProject.upsert({ where: { code: "DEMO-ORI" }, create: { name: "Project Orion", code: "DEMO-ORI" }, update: { isActive: true } }),
  ]);
  const costCenters = await Promise.all([
    db.costCenter.upsert({ where: { code: "DEMO-OPS" }, create: { name: "Operations", code: "DEMO-OPS" }, update: { isActive: true } }),
    db.costCenter.upsert({ where: { code: "DEMO-ENG" }, create: { name: "Engineering", code: "DEMO-ENG" }, update: { isActive: true } }),
  ]);

  // 4) Users.
  const requestor = await ensureUser("request@jsanconsulting.com", "Test Requestor", "REQUESTOR", "Requestor!2026");
  const approver = await ensureUser("approver@jsanconsulting.com", "Dana Approver", "APPROVER", "Approver!2026");
  const ap = await db.user.findUniqueOrThrow({ where: { email: "admin@paytriva.local" } });

  // 5) Assign approver to active bands so the workflow can route (demo convenience).
  await db.approvalThreshold.updateMany({ where: { isActive: true }, data: { assignedApproverId: approver.id } });
  const band = await db.approvalThreshold.findFirstOrThrow({ where: { isActive: true }, orderBy: { minUsd: "asc" } });

  let seq = 0;
  type Opts = {
    status: PaymentStatus;
    amount: string; tax?: string; currency?: "USD" | "EUR";
    projectIndex?: number; costIndex?: number; vendorIndex?: number;
    submittedAt?: Date | null; dueDate?: Date | null;
    scheduledDate?: Date | null; riskStatus?: "ON_TRACK" | "AT_RISK";
    assignedAt?: Date | null; resolvedAt?: Date | null;
    paidAt?: Date | null; comment?: string;
  };

  async function createRequest(o: Opts) {
    seq += 1;
    const id4 = String(seq).padStart(4, "0");
    const currency = o.currency ?? "USD";
    const rate = currency === "EUR" ? new Prisma.Decimal(EUR_RATE) : new Prisma.Decimal(1);
    const amount = new Prisma.Decimal(o.amount);
    const tax = new Prisma.Decimal(o.tax ?? "0");
    const total = amount.plus(tax);
    const vendor = vendors[(o.vendorIndex ?? seq) % vendors.length];
    const project = projects[(o.projectIndex ?? seq) % projects.length];
    const cost = costCenters[(o.costIndex ?? seq) % costCenters.length];
    const invoiceDate = o.submittedAt ? utcDay(new Date(o.submittedAt.getTime() - 2 * 86_400_000)) : daysAgo(2);

    const request = await db.paymentRequest.create({
      data: {
        transactionId: `PTR-DEMO-${id4}`,
        requestorId: requestor.id,
        status: o.status,
        vendorName: vendor,
        invoiceNumber: `INV-DEMO-${id4}`,
        description: `${project.name} — ${vendor} services`,
        billToEntityId: entity.id,
        projectId: project.id,
        costCenterId: cost.id,
        currencyCode: currency,
        invoiceAmount: amount,
        taxAmount: tax,
        totalPayable: total,
        invoiceAmountUsd: amount.mul(rate),
        finalValueUsd: total.mul(rate),
        exchangeRate: rate,
        exchangeRateSource: currency === "EUR" ? "Demo seed" : "USD base currency",
        conversionDate: invoiceDate,
        invoiceDate,
        dueDate: o.dueDate ?? null,
        submittedAt: o.submittedAt ?? null,
      },
    });

    const historyRows: Prisma.PaymentRequestHistoryCreateManyInput[] = [];
    if (o.submittedAt) historyRows.push({ requestId: request.id, actorId: requestor.id, action: "SUBMITTED", toStatus: PaymentStatus.PENDING_REVIEW, description: "Submitted for AP review.", createdAt: o.submittedAt });

    // Approval assignment for anything that reached approval.
    if (o.assignedAt) {
      await db.approvalAssignment.create({ data: { requestId: request.id, approverId: approver.id, thresholdId: band.id, assignedAt: o.assignedAt, resolvedAt: o.resolvedAt ?? null } });
      historyRows.push({ requestId: request.id, actorId: ap.id, action: "FORWARDED_FOR_APPROVAL", toStatus: PaymentStatus.PENDING_APPROVAL, description: "Forwarded to approver.", createdAt: o.assignedAt });
    }

    // Payment schedule for approved/paid.
    if (o.scheduledDate) {
      await db.paymentSchedule.create({
        data: {
          requestId: request.id,
          plannedDate: utcDay(o.scheduledDate),
          earliestEligibleDate: o.submittedAt ? utcDay(new Date(o.submittedAt.getTime() + 7 * 86_400_000)) : utcDay(daysAgo(0)),
          riskStatus: o.riskStatus ?? "ON_TRACK",
          autoScheduled: true,
          createdById: ap.id,
        },
      });
    }

    if (o.status === PaymentStatus.APPROVED) historyRows.push({ requestId: request.id, actorId: approver.id, action: "APPROVE", fromStatus: PaymentStatus.PENDING_APPROVAL, toStatus: PaymentStatus.APPROVED, description: "Approved.", createdAt: o.resolvedAt ?? new Date() });
    if (o.status === PaymentStatus.REJECTED) historyRows.push({ requestId: request.id, actorId: approver.id, action: "REJECT", fromStatus: PaymentStatus.PENDING_APPROVAL, toStatus: PaymentStatus.REJECTED, description: o.comment ?? "Rejected.", createdAt: o.resolvedAt ?? new Date() });
    if (o.status === PaymentStatus.NEEDS_INFORMATION) {
      await db.clarificationRequest.create({ data: { requestId: request.id, createdById: ap.id, reason: o.comment ?? "Please attach a corrected invoice." } });
      historyRows.push({ requestId: request.id, actorId: ap.id, action: "CLARIFICATION", toStatus: PaymentStatus.NEEDS_INFORMATION, description: o.comment ?? "Clarification requested.", createdAt: new Date() });
    }

    // Payment confirmation for paid.
    if (o.status === PaymentStatus.PAID && o.paidAt) {
      const proof = await db.paymentDocument.create({ data: { requestId: request.id, ownerId: ap.id, kind: "PAYMENT_PROOF", filename: `proof-${id4}.pdf`, storageKey: `demo-proof-${request.id}`, mimeType: "application/pdf", sizeBytes: 2048 } });
      await db.paymentConfirmation.create({
        data: {
          requestId: request.id,
          amountPaid: total, currencyCode: currency, amountPaidUsd: total.mul(rate),
          exchangeRate: rate, exchangeRateSource: currency === "EUR" ? "Demo seed" : "USD base currency",
          actualPaymentDate: utcDay(o.paidAt), paymentReference: `PAY-DEMO-${id4}`, paymentMethod: "Bank transfer", paymentAccount: "ACCT-DEMO-0001",
          proofDocumentId: proof.id, processedById: ap.id,
        },
      });
      historyRows.push({ requestId: request.id, actorId: ap.id, action: "PAYMENT_CONFIRMED", fromStatus: PaymentStatus.APPROVED, toStatus: PaymentStatus.PAID, description: `Paid. Reference PAY-DEMO-${id4}.`, createdAt: o.paidAt });
    }

    if (historyRows.length) await db.paymentRequestHistory.createMany({ data: historyRows });
    return request;
  }

  // 6) A spread across every state.
  // Drafts (owned by requestor)
  await createRequest({ status: PaymentStatus.DRAFT, amount: "1200" });
  await createRequest({ status: PaymentStatus.DRAFT, amount: "850", currency: "EUR" });
  // Pending review
  await createRequest({ status: PaymentStatus.PENDING_REVIEW, amount: "3200", submittedAt: daysAgo(1) });
  await createRequest({ status: PaymentStatus.PENDING_REVIEW, amount: "15400", submittedAt: daysAgo(2) });
  // Pending approval (aging buckets: 2h, 30h, 72h)
  await createRequest({ status: PaymentStatus.PENDING_APPROVAL, amount: "2450", submittedAt: daysAgo(1), assignedAt: new Date(Date.now() - 2 * 3_600_000), dueDate: daysAhead(25) });
  await createRequest({ status: PaymentStatus.PENDING_APPROVAL, amount: "7800", currency: "EUR", submittedAt: daysAgo(2), assignedAt: new Date(Date.now() - 30 * 3_600_000), dueDate: daysAhead(20) });
  await createRequest({ status: PaymentStatus.PENDING_APPROVAL, amount: "52000", submittedAt: daysAgo(4), assignedAt: new Date(Date.now() - 72 * 3_600_000), dueDate: daysAhead(18) });
  // Approved + upcoming
  await createRequest({ status: PaymentStatus.APPROVED, amount: "4300", submittedAt: daysAgo(6), assignedAt: daysAgo(5), resolvedAt: daysAgo(4), scheduledDate: nextWednesday(daysAhead(3)), dueDate: daysAhead(30) });
  await createRequest({ status: PaymentStatus.APPROVED, amount: "9900", currency: "EUR", submittedAt: daysAgo(7), assignedAt: daysAgo(6), resolvedAt: daysAgo(5), scheduledDate: nextWednesday(daysAhead(8)), dueDate: daysAhead(40) });
  await createRequest({ status: PaymentStatus.APPROVED, amount: "60000", submittedAt: daysAgo(8), assignedAt: daysAgo(7), resolvedAt: daysAgo(6), scheduledDate: nextWednesday(daysAhead(10)), dueDate: daysAhead(45) });
  // Approved + overdue (due date in the past)
  await createRequest({ status: PaymentStatus.APPROVED, amount: "2100", submittedAt: daysAgo(20), assignedAt: daysAgo(18), resolvedAt: daysAgo(17), scheduledDate: utcDay(daysAgo(5)), dueDate: daysAgo(3) });
  await createRequest({ status: PaymentStatus.APPROVED, amount: "6700", submittedAt: daysAgo(25), assignedAt: daysAgo(23), resolvedAt: daysAgo(22), scheduledDate: utcDay(daysAgo(8)), dueDate: daysAgo(6) });
  // Approved + at risk (scheduled after due date)
  await createRequest({ status: PaymentStatus.APPROVED, amount: "3800", submittedAt: daysAgo(2), assignedAt: daysAgo(1), resolvedAt: daysAgo(1), scheduledDate: nextWednesday(daysAhead(9)), dueDate: daysAhead(3), riskStatus: "AT_RISK" });
  // Paid (spread across months for trends)
  await createRequest({ status: PaymentStatus.PAID, amount: "5400", submittedAt: monthsAgo(3), assignedAt: monthsAgo(3), resolvedAt: monthsAgo(3), scheduledDate: monthsAgo(3), paidAt: monthsAgo(3) });
  await createRequest({ status: PaymentStatus.PAID, amount: "12800", currency: "EUR", submittedAt: monthsAgo(2), assignedAt: monthsAgo(2), resolvedAt: monthsAgo(2), scheduledDate: monthsAgo(2), paidAt: monthsAgo(2) });
  await createRequest({ status: PaymentStatus.PAID, amount: "3300", submittedAt: monthsAgo(1), assignedAt: monthsAgo(1), resolvedAt: monthsAgo(1), scheduledDate: monthsAgo(1), paidAt: monthsAgo(1) });
  await createRequest({ status: PaymentStatus.PAID, amount: "8100", submittedAt: daysAgo(12), assignedAt: daysAgo(11), resolvedAt: daysAgo(10), scheduledDate: utcDay(daysAgo(7)), paidAt: daysAgo(7) });
  // Rejected
  await createRequest({ status: PaymentStatus.REJECTED, amount: "4200", submittedAt: daysAgo(9), assignedAt: daysAgo(8), resolvedAt: daysAgo(8), comment: "Duplicate of an earlier invoice." });
  // Needs clarification
  await createRequest({ status: PaymentStatus.NEEDS_INFORMATION, amount: "1850", submittedAt: daysAgo(3), comment: "Invoice total does not match the line items." });

  // 7) Travel Management demo data.
  await seedTravelDemo();

  const total = await db.paymentRequest.count({ where: { transactionId: { startsWith: "PTR-DEMO-" } } });
  console.info(`Done. ${total} demo payment requests created across all statuses.`);
  console.info("Requestor: request@jsanconsulting.com / Requestor!2026");
  console.info("Approver:  approver@jsanconsulting.com / Approver!2026");
  console.info("AP/Admin:  admin@paytriva.local / Paytriva!Admin2026");
  await db.$disconnect();
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
