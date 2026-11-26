-- CreateEnum
CREATE TYPE "TravelBillingStatus" AS ENUM ('NOT_BILLED', 'BILLED');
CREATE TYPE "TravelApprovalKind" AS ENUM ('INTERNAL', 'CLIENT');
CREATE TYPE "TravelApprovalDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'NOT_REQUIRED');
CREATE TYPE "TravelRefundStatus" AS ENUM ('EXPECTED', 'PARTIALLY_RECEIVED', 'RECEIVED');
CREATE TYPE "TravelCreditShellStatus" AS ENUM ('ISSUED', 'PARTIALLY_USED', 'USED', 'EXPIRED');

-- AlterTable
ALTER TABLE "TravelExpense"
    ADD COLUMN "amountEur" DECIMAL(20,6),
    ADD COLUMN "fxRate" DECIMAL(24,12),
    ADD COLUMN "fxDirection" TEXT,
    ADD COLUMN "fxRateSource" TEXT,
    ADD COLUMN "fxEffectiveDate" TIMESTAMP(3),
    ADD COLUMN "fxProvenance" TEXT,
    ADD COLUMN "billingStatus" "TravelBillingStatus" NOT NULL DEFAULT 'NOT_BILLED',
    ADD COLUMN "billedAt" TIMESTAMP(3),
    ADD COLUMN "billedById" TEXT;

-- CreateTable
CREATE TABLE "TravelPaymentTransaction" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "source" TEXT NOT NULL,
    "externalId" TEXT,
    "paymentConfirmationId" TEXT,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "paymentDate" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelPaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelPaymentAllocation" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelPaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelApproval" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "kind" "TravelApprovalKind" NOT NULL,
    "decision" "TravelApprovalDecision" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,
    "evidenceDocumentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelRefund" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "expectedAmount" DECIMAL(20,6),
    "currencyCode" TEXT NOT NULL,
    "status" "TravelRefundStatus" NOT NULL DEFAULT 'EXPECTED',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelRefundReceipt" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "receivedDate" TIMESTAMP(3),
    "reference" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelRefundReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelCreditShell" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "expenseId" TEXT,
    "supplierReference" TEXT,
    "amount" DECIMAL(20,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "status" "TravelCreditShellStatus" NOT NULL DEFAULT 'ISSUED',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelCreditShell_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelCreditShellUsage" (
    "id" TEXT NOT NULL,
    "creditShellId" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "usedDate" TIMESTAMP(3),
    "reference" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelCreditShellUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravelPaymentTransaction_paymentConfirmationId_key" ON "TravelPaymentTransaction"("paymentConfirmationId");
CREATE UNIQUE INDEX "TravelPaymentTransaction_bookingId_clientRequestId_key" ON "TravelPaymentTransaction"("bookingId", "clientRequestId");
CREATE INDEX "TravelPaymentTransaction_bookingId_idx" ON "TravelPaymentTransaction"("bookingId");
CREATE INDEX "TravelPaymentTransaction_externalId_idx" ON "TravelPaymentTransaction"("externalId");
CREATE INDEX "TravelPaymentAllocation_transactionId_idx" ON "TravelPaymentAllocation"("transactionId");
CREATE INDEX "TravelPaymentAllocation_expenseId_idx" ON "TravelPaymentAllocation"("expenseId");
CREATE UNIQUE INDEX "TravelApproval_bookingId_kind_key" ON "TravelApproval"("bookingId", "kind");
CREATE INDEX "TravelApproval_bookingId_idx" ON "TravelApproval"("bookingId");
CREATE INDEX "TravelRefund_bookingId_idx" ON "TravelRefund"("bookingId");
CREATE INDEX "TravelRefund_expenseId_idx" ON "TravelRefund"("expenseId");
CREATE INDEX "TravelRefundReceipt_refundId_idx" ON "TravelRefundReceipt"("refundId");
CREATE INDEX "TravelCreditShell_bookingId_idx" ON "TravelCreditShell"("bookingId");
CREATE INDEX "TravelCreditShellUsage_creditShellId_idx" ON "TravelCreditShellUsage"("creditShellId");

-- AddForeignKey
ALTER TABLE "TravelExpense" ADD CONSTRAINT "TravelExpense_billedById_fkey" FOREIGN KEY ("billedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentTransaction" ADD CONSTRAINT "TravelPaymentTransaction_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentTransaction" ADD CONSTRAINT "TravelPaymentTransaction_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentTransaction" ADD CONSTRAINT "TravelPaymentTransaction_paymentConfirmationId_fkey" FOREIGN KEY ("paymentConfirmationId") REFERENCES "PaymentConfirmation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentAllocation" ADD CONSTRAINT "TravelPaymentAllocation_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "TravelPaymentTransaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentAllocation" ADD CONSTRAINT "TravelPaymentAllocation_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "TravelExpense"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelPaymentAllocation" ADD CONSTRAINT "TravelPaymentAllocation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelApproval" ADD CONSTRAINT "TravelApproval_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelApproval" ADD CONSTRAINT "TravelApproval_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TravelRefund" ADD CONSTRAINT "TravelRefund_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelRefund" ADD CONSTRAINT "TravelRefund_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "TravelExpense"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelRefund" ADD CONSTRAINT "TravelRefund_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelRefundReceipt" ADD CONSTRAINT "TravelRefundReceipt_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "TravelRefund"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelRefundReceipt" ADD CONSTRAINT "TravelRefundReceipt_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelCreditShell" ADD CONSTRAINT "TravelCreditShell_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelCreditShell" ADD CONSTRAINT "TravelCreditShell_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "TravelExpense"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TravelCreditShell" ADD CONSTRAINT "TravelCreditShell_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelCreditShellUsage" ADD CONSTRAINT "TravelCreditShellUsage_creditShellId_fkey" FOREIGN KEY ("creditShellId") REFERENCES "TravelCreditShell"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelCreditShellUsage" ADD CONSTRAINT "TravelCreditShellUsage_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
