-- Expense Team: claims to the client for finalized external travel bookings.
CREATE TYPE "ExpenseClaimStatus" AS ENUM ('SUBMITTED', 'IN_PROGRESS', 'ON_HOLD', 'REJECTED', 'APPROVED');

CREATE TABLE "ExpenseClaim" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "expenseNumber" TEXT NOT NULL,
    "status" "ExpenseClaimStatus" NOT NULL DEFAULT 'SUBMITTED',
    "approvedAmount" DECIMAL(20,6),
    "approvedCurrency" TEXT,
    "comment" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseClaim_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExpenseClaimEvent" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "fromStatus" "ExpenseClaimStatus",
    "toStatus" "ExpenseClaimStatus" NOT NULL,
    "expenseNumber" TEXT NOT NULL,
    "approvedAmount" DECIMAL(20,6),
    "approvedCurrency" TEXT,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseClaimEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ExpenseClaim_bookingId_key" ON "ExpenseClaim"("bookingId");
CREATE UNIQUE INDEX "ExpenseClaim_expenseNumber_key" ON "ExpenseClaim"("expenseNumber");
CREATE INDEX "ExpenseClaim_status_updatedAt_idx" ON "ExpenseClaim"("status", "updatedAt");
CREATE INDEX "ExpenseClaimEvent_claimId_createdAt_idx" ON "ExpenseClaimEvent"("claimId", "createdAt");

ALTER TABLE "ExpenseClaim" ADD CONSTRAINT "ExpenseClaim_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TravelBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExpenseClaim" ADD CONSTRAINT "ExpenseClaim_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ExpenseClaimEvent" ADD CONSTRAINT "ExpenseClaimEvent_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "ExpenseClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- New role and permission. The Expense Team reads all travel bookings and manages claims only.
INSERT INTO "Role" ("id", "key", "name", "description")
VALUES (gen_random_uuid()::text, 'EXPENSE_TEAM', 'Expense Team', 'Assign expense numbers to external travel bookings and record the client''s claim decision.')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "Permission" ("id", "key", "description")
VALUES (gen_random_uuid()::text, 'travel:expense', 'Manage expense claims for finalized external travel bookings: expense number, status, approved amount and comments.')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT role."id", permission."id"
FROM "Role" AS role
CROSS JOIN "Permission" AS permission
WHERE role."key" = 'EXPENSE_TEAM'
    AND permission."key" IN ('profile:read', 'profile:write', 'travel:access', 'travel:read_all', 'travel:expense')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;