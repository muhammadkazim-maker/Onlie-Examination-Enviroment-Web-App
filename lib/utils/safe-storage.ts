/**
 * Zero-dependency, SSR-safe storage wrapper for universal browser compatibility.
 *
 * Gracefully handles Apple Safari Private Mode, older iOS WebViews, and restricted
 * iframes where accessing `window.localStorage` or `window.sessionStorage` throws
 * `SecurityError` or `QuotaExceededError`, falling back seamlessly to an in-memory Map.
 */

export type StorageKind = "local" | "session";

const memoryStores: Record<StorageKind, Map<string, string>> = {
  local: new Map<string, string>(),
  session: new Map<string, string>(),
};

function resolveWebStorage(kind: StorageKind): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    const store = kind === "local" ? window.localStorage : window.sessionStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

export function isStorageAvailable(kind: StorageKind = "local"): boolean {
  const store = resolveWebStorage(kind);
  if (!store) return false;
  const probeKey = "__hes_storage_probe__";
  try {
    store.setItem(probeKey, "1");
    store.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageGet(
  key: string,
  kind: StorageKind = "local"
): string | null {
  const store = resolveWebStorage(kind);
  if (store) {
    try {
      const value = store.getItem(key);
      if (value !== null && value !== undefined) {
        return value;
      }
      // Also check memory fallback in case a previous set failed quota/security
      return memoryStores[kind].get(key) ?? null;
    } catch {
      // Fall through to in-memory store
    }
  }
  return memoryStores[kind].get(key) ?? null;
}

export function safeStorageSet(
  key: string,
  value: string,
  kind: StorageKind = "local"
): boolean {
  const store = resolveWebStorage(kind);
  if (store) {
    try {
      store.setItem(key, value);
      memoryStores[kind].delete(key);
      return true;
    } catch {
      // QuotaExceededError or SecurityError (Safari Private Mode) — fall back to memory
    }
  }
  memoryStores[kind].set(key, value);
  return false;
}

export function safeStorageRemove(
  key: string,
  kind: StorageKind = "local"
): void {
  memoryStores[kind].delete(key);
  const store = resolveWebStorage(kind);
  if (store) {
    try {
      store.removeItem(key);
    } catch {
      // Ignore storage removal restrictions
    }
  }
}

export function safeStorageClear(kind: StorageKind = "local"): void {
  memoryStores[kind].clear();
  const store = resolveWebStorage(kind);
  if (store) {
    try {
      store.clear();
    } catch {
      // Ignore storage clear restrictions
    }
  }
}

/**
 * Clears in-memory fallback maps (used in unit tests).
 */
export function resetSafeStorageMemory(kind?: StorageKind): void {
  if (kind) {
    memoryStores[kind].clear();
    return;
  }
  memoryStores.local.clear();
  memoryStores.session.clear();
}
