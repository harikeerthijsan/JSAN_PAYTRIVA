ALTER TABLE "PaymentDocument" ADD COLUMN "analysis" JSONB;
ALTER TABLE "PaymentRequest" ADD COLUMN "documentReview" JSONB;
