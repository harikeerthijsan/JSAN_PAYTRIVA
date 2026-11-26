-- CreateEnum
CREATE TYPE "TravelBookingStatus" AS ENUM ('DRAFT', 'FINALIZED', 'CANCELLED');

-- CreateTable
CREATE TABLE "TravelBooking" (
    "id" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "bookingNumber" TEXT,
    "status" "TravelBookingStatus" NOT NULL DEFAULT 'DRAFT',
    "bookingType" TEXT,
    "supplierName" TEXT,
    "supplierReference" TEXT,
    "bookingDate" TIMESTAMP(3),
    "country" TEXT,
    "fromCity" TEXT,
    "toCity" TEXT,
    "checkInDate" TIMESTAMP(3),
    "checkOutDate" TIMESTAMP(3),
    "remarks" TEXT,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelExpense" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "travelerUserId" TEXT,
    "projectId" TEXT,
    "travelerName" TEXT,
    "travelerEmployeeRef" TEXT,
    "projectCode" TEXT,
    "projectName" TEXT,
    "expenseType" TEXT,
    "currencyCode" TEXT,
    "amountLocal" DECIMAL(20,6),
    "amountUsd" DECIMAL(20,6),
    "remarks" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelExpense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravelBooking_createdById_clientRequestId_key" ON "TravelBooking"("createdById", "clientRequestId");

-- CreateIndex
CREATE INDEX "TravelBooking_createdById_status_updatedAt_idx" ON "TravelBooking"("createdById", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "TravelBooking_status_updatedAt_idx" ON "TravelBooking"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "TravelExpense_bookingId_idx" ON "TravelExpense"("bookingId");

-- CreateIndex
CREATE INDEX "TravelExpense_projectId_idx" ON "TravelExpense"("projectId");

-- AddForeignKey
ALTER TABLE "TravelBooking" ADD CONSTRAINT "TravelBooking_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelBooking" ADD CONSTRAINT "TravelBooking_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelExpense" ADD CONSTRAINT "TravelExpense_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelExpense" ADD CONSTRAINT "TravelExpense_travelerUserId_fkey" FOREIGN KEY ("travelerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelExpense" ADD CONSTRAINT "TravelExpense_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "PaymentProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;
