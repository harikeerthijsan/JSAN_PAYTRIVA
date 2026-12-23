-- Travel bookings record whether the bill is internal or external, who approved it, and how it
-- was paid (Pleo or a third party). Existing bookings keep null values; the fields are required
-- only when finalizing a booking.
CREATE TYPE "TravelBillType" AS ENUM ('INTERNAL', 'EXTERNAL');
CREATE TYPE "TravelPaymentSource" AS ENUM ('PLEO', 'THIRD_PARTY');

ALTER TABLE "TravelBooking"
  ADD COLUMN "billType" "TravelBillType",
  ADD COLUMN "approvedByName" TEXT,
  ADD COLUMN "paymentSource" "TravelPaymentSource";
