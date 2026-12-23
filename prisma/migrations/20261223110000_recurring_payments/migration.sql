-- Recurring payments: a submitted request repeats as a pre-filled draft on a schedule.
CREATE TYPE "RecurringFrequency" AS ENUM ('MONTHLY', 'QUARTERLY', 'YEARLY');

CREATE TABLE "RecurringPayment" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "sourceRequestId" TEXT NOT NULL,
    "frequency" "RecurringFrequency" NOT NULL,
    "dayOfMonth" INTEGER NOT NULL,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "lastRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RecurringPayment_dayOfMonth_check" CHECK ("dayOfMonth" BETWEEN 1 AND 31)
);

CREATE UNIQUE INDEX "RecurringPayment_sourceRequestId_key" ON "RecurringPayment"("sourceRequestId");
CREATE INDEX "RecurringPayment_isActive_nextRunAt_idx" ON "RecurringPayment"("isActive", "nextRunAt");
CREATE INDEX "RecurringPayment_ownerId_idx" ON "RecurringPayment"("ownerId");

ALTER TABLE "RecurringPayment" ADD CONSTRAINT "RecurringPayment_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecurringPayment" ADD CONSTRAINT "RecurringPayment_sourceRequestId_fkey" FOREIGN KEY ("sourceRequestId") REFERENCES "PaymentRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;