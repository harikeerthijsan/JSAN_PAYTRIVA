import "server-only";

/**
 * Small in-memory cache for master data (entities, cost centers, projects) that every payment
 * form loads but that rarely changes. Writes through the master-data API clear it immediately;
 * other app instances pick up changes within the TTL.
 */
const MASTER_DATA_TTL_MS = 60_000;
const store = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

export function cachedMasterData<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
  const value = load();
  store.set(key, { expiresAt: now + MASTER_DATA_TTL_MS, value });
  // A failed load must not be cached.
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  return value;
}

export function invalidateMasterData(): void {
  store.clear();
}
