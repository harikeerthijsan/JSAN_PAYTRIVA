-- CreateEnum
CREATE TYPE "TravelImportStatus" AS ENUM ('PREVIEW', 'CONFIRMED', 'PARTIALLY_CONFIRMED', 'FAILED');
CREATE TYPE "TravelImportRowDisposition" AS ENUM ('VALID', 'ERROR', 'DUPLICATE_CANDIDATE', 'SKIPPED', 'CREATED', 'LINKED', 'FAILED', 'ALREADY_IMPORTED');

-- AlterTable
ALTER TABLE "TravelBooking"
    ADD COLUMN "importBatchId" TEXT,
    ADD COLUMN "importFingerprint" TEXT;

-- AlterTable
ALTER TABLE "TravelExpense"
    ADD COLUMN "importFingerprint" TEXT;

-- CreateTable
CREATE TABLE "TravelImportBatch" (
    "id" TEXT NOT NULL,
    "status" "TravelImportStatus" NOT NULL DEFAULT 'PREVIEW',
    "filename" TEXT NOT NULL,
    "fileChecksum" TEXT NOT NULL,
    "workbookVersion" TEXT,
    "templateVersion" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "validCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "previewVersion" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "summary" JSONB,

    CONSTRAINT "TravelImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelImportRow" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL,
    "sourceRowNumber" INTEGER NOT NULL,
    "rawValues" JSONB NOT NULL,
    "normalized" JSONB,
    "disposition" "TravelImportRowDisposition" NOT NULL DEFAULT 'VALID',
    "errors" JSONB,
    "groupKey" TEXT,
    "sourceFingerprint" TEXT NOT NULL,
    "resultBookingId" TEXT,
    "resultExpenseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravelBooking_importFingerprint_key" ON "TravelBooking"("importFingerprint");
CREATE UNIQUE INDEX "TravelExpense_importFingerprint_key" ON "TravelExpense"("importFingerprint");
CREATE INDEX "TravelImportBatch_createdById_createdAt_idx" ON "TravelImportBatch"("createdById", "createdAt");
CREATE INDEX "TravelImportRow_batchId_idx" ON "TravelImportRow"("batchId");

-- AddForeignKey
ALTER TABLE "TravelBooking" ADD CONSTRAINT "TravelBooking_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "TravelImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TravelImportBatch" ADD CONSTRAINT "TravelImportBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TravelImportRow" ADD CONSTRAINT "TravelImportRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "TravelImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
