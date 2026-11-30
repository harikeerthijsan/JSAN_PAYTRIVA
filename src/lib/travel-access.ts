export function canOpenTravel(permissions: readonly string[]): boolean {
  return permissions.some((permission) =>
    permission === "platform:admin" || permission === "travel:access"
    || permission === "travel:draft" || permission === "travel:read_all",
  );
}
