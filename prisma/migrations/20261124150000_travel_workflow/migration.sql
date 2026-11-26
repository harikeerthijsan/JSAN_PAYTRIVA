-- CreateEnum
CREATE TYPE "TravelDocumentKind" AS ENUM ('INVOICE', 'TICKET', 'VOUCHER', 'INTERNAL_APPROVAL', 'CLIENT_APPROVAL');

-- AlterTable
ALTER TABLE "TravelBooking"
    ADD COLUMN "pnr" TEXT,
    ADD COLUMN "amount" DECIMAL(20,6),
    ADD COLUMN "currencyCode" TEXT,
    ADD COLUMN "finalizedAt" TIMESTAMP(3),
    ADD COLUMN "finalizedById" TEXT,
    ADD COLUMN "canceledAt" TIMESTAMP(3),
    ADD COLUMN "canceledById" TEXT,
    ADD COLUMN "cancelReason" TEXT;

-- CreateTable
CREATE TABLE "TravelDocument" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "expenseId" TEXT,
    "kind" "TravelDocumentKind" NOT NULL,
    "filename" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravelDocument_storageKey_key" ON "TravelDocument"("storageKey");

-- CreateIndex
CREATE INDEX "TravelDocument_bookingId_kind_idx" ON "TravelDocument"("bookingId", "kind");

-- CreateIndex
CREATE INDEX "TravelDocument_expenseId_idx" ON "TravelDocument"("expenseId");

-- AddForeignKey
ALTER TABLE "TravelBooking" ADD CONSTRAINT "TravelBooking_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelBooking" ADD CONSTRAINT "TravelBooking_canceledById_fkey" FOREIGN KEY ("canceledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelDocument" ADD CONSTRAINT "TravelDocument_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelDocument" ADD CONSTRAINT "TravelDocument_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "TravelExpense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelDocument" ADD CONSTRAINT "TravelDocument_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
