export function canOpenTravel(permissions: readonly string[]): boolean {
  return permissions.some((permission) =>
    permission === "platform:admin" || permission === "travel:access"
    || permission === "travel:draft" || permission === "travel:read_all" || permission === "travel:expense",
  );
}

/**
 * Who may read one booking: its creator, org-wide travel readers, and the Expense Team for external
 * bookings that have been sent to them (finalized or later). Anyone else is told it was not found.
 */
export function canReadTravelBooking(
  permissions: readonly string[],
  userId: string,
  booking: { createdById: string; status: string; billType: string | null },
): boolean {
  if (booking.createdById === userId || permissions.includes("travel:read_all")) return true;
  return permissions.includes("travel:expense") && booking.billType === "EXTERNAL" && booking.status !== "DRAFT";
}
