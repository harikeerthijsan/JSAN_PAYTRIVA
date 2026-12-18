-- Employees whose password was set by an administrator must choose their own on first sign-in.
-- Existing accounts are not affected.
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
