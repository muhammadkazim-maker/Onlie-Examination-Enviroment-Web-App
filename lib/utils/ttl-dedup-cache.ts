/**
 * Bounded in-memory TTL cache with in-flight Promise deduplication.
 * Zero browser or Node-specific dependencies (safe on Cloudflare Workers, SSR, and browser).
 */

export interface TtlDedupCacheOptions {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface TtlDedupCache<T> {
  get: (key: string) => { hit: true; value: T } | { hit: false };
  set: (key: string, value: T) => void;
  delete: (key: string) => void;
  clear: () => void;
  size: () => number;
  getOrLoad: (key: string, loader: () => Promise<T>, options?: { force?: boolean }) => Promise<T>;
}

export function createTtlDedupCache<T>(options: TtlDedupCacheOptions): TtlDedupCache<T> {
  const ttlMs = Math.max(0, options.ttlMs);
  const maxEntries = Math.max(1, Math.floor(options.maxEntries));
  const now = options.now ?? (() => Date.now());

  const store = new Map<string, CacheEntry<T>>();
  const inFlight = new Map<string, Promise<T>>();

  const pruneExpired = (ts: number) => {
    for (const [k, entry] of store.entries()) {
      if (entry.expiresAt <= ts) {
        store.delete(k);
      }
    }
  };

  const get = (key: string): { hit: true; value: T } | { hit: false } => {
    const entry = store.get(key);
    if (!entry) return { hit: false };
    if (entry.expiresAt <= now()) {
      store.delete(key);
      return { hit: false };
    }
    // Refresh insertion order for lightweight LRU behavior
    store.delete(key);
    store.set(key, entry);
    return { hit: true, value: entry.value };
  };

  const set = (key: string, value: T): void => {
    const ts = now();
    if (store.has(key)) {
      store.delete(key);
    } else if (store.size >= maxEntries) {
      pruneExpired(ts);
      while (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    }
    store.set(key, { value, expiresAt: ts + ttlMs });
  };

  const del = (key: string): void => {
    store.delete(key);
    inFlight.delete(key);
  };

  const clear = (): void => {
    store.clear();
    inFlight.clear();
  };

  const getOrLoad = async (
    key: string,
    loader: () => Promise<T>,
    loadOpts?: { force?: boolean }
  ): Promise<T> => {
    if (!loadOpts?.force) {
      const cached = get(key);
      if (cached.hit) return cached.value;

      const existing = inFlight.get(key);
      if (existing) return existing;
    }

    let promise!: Promise<T>;
    promise = (async () => {
      try {
        const value = await loader();
        // Only cache if this request was not invalidated while in flight
        if (inFlight.get(key) === promise || loadOpts?.force) {
          set(key, value);
        }
        return value;
      } finally {
        if (inFlight.get(key) === promise) {
          inFlight.delete(key);
        }
      }
    })();

    inFlight.set(key, promise);
    return promise;
  };

  return {
    get,
    set,
    delete: del,
    clear,
    size: () => store.size,
    getOrLoad,
  };
}
