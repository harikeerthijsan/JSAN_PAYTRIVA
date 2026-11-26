ALTER TABLE "TravelBooking"
    ADD COLUMN "ticketCount" INTEGER,
    ADD COLUMN "roomCount" INTEGER,
    ADD CONSTRAINT "TravelBooking_ticketCount_positive" CHECK ("ticketCount" > 0),
    ADD CONSTRAINT "TravelBooking_roomCount_positive" CHECK ("roomCount" > 0);
