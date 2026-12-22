"use client";

export interface PublicClassRecord {
  id: string;
  name: string;
  section?: string | null;
  department?: string | null;
  academic_year?: string | null;
  is_active?: boolean;
}

interface SwrRecord<T> {
  data: T;
  updatedAt: number;
}

const swrCache = new Map<string, SwrRecord<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

function makeCompositeKey(scope: string, key: string): string {
  const safeScope = scope.trim() || "anon";
  return `${safeScope}::${key}`;
}

export function getSwrRecord<T>(scope: string, key: string): SwrRecord<T> | undefined {
  const entry = swrCache.get(makeCompositeKey(scope, key));
  return entry as SwrRecord<T> | undefined;
}

export function getSwrEntry<T>(scope: string, key: string): T | undefined {
  return getSwrRecord<T>(scope, key)?.data;
}

export function setSwrEntry<T>(scope: string, key: string, data: T): void {
  swrCache.set(makeCompositeKey(scope, key), {
    data,
    updatedAt: Date.now(),
  });
}

export function invalidateSwrKey(scope: string, key: string): void {
  swrCache.delete(makeCompositeKey(scope, key));
}

export function invalidateSwrPrefix(prefix: string): void {
  for (const compositeKey of swrCache.keys()) {
    const sepIdx = compositeKey.indexOf("::");
    const keyPart = sepIdx >= 0 ? compositeKey.slice(sepIdx + 2) : compositeKey;
    if (keyPart.startsWith(prefix) || compositeKey.startsWith(prefix)) {
      swrCache.delete(compositeKey);
    }
  }
  for (const compositeKey of inFlightRequests.keys()) {
    const sepIdx = compositeKey.indexOf("::");
    const keyPart = sepIdx >= 0 ? compositeKey.slice(sepIdx + 2) : compositeKey;
    if (keyPart.startsWith(prefix) || compositeKey.startsWith(prefix)) {
      inFlightRequests.delete(compositeKey);
    }
  }
}

export function clearSwrCache(keepPublic = false): void {
  if (!keepPublic) {
    swrCache.clear();
    inFlightRequests.clear();
    return;
  }

  for (const compositeKey of swrCache.keys()) {
    if (!compositeKey.startsWith("public::")) {
      swrCache.delete(compositeKey);
    }
  }
  for (const compositeKey of inFlightRequests.keys()) {
    if (!compositeKey.startsWith("public::")) {
      inFlightRequests.delete(compositeKey);
    }
  }
}

export async function fetchSwrDeduped<T>(
  scope: string,
  key: string,
  fetcher: () => Promise<T>,
  options?: { force?: boolean; ttlMs?: number }
): Promise<T> {
  const compositeKey = makeCompositeKey(scope, key);
  const existing = swrCache.get(compositeKey) as SwrRecord<T> | undefined;
  const ttlMs = options?.ttlMs ?? 0;

  if (!options?.force && existing && ttlMs > 0 && Date.now() - existing.updatedAt < ttlMs) {
    return existing.data;
  }

  const pending = inFlightRequests.get(compositeKey) as Promise<T> | undefined;
  if (pending && !options?.force) {
    return pending;
  }

  const request = fetcher()
    .then((result) => {
      swrCache.set(compositeKey, {
        data: result,
        updatedAt: Date.now(),
      });
      return result;
    })
    .finally(() => {
      if (inFlightRequests.get(compositeKey) === request) {
        inFlightRequests.delete(compositeKey);
      }
    });

  inFlightRequests.set(compositeKey, request);
  return request;
}

export interface PublicClassRecord {
  id: string;
  name: string;
  section?: string;
  department?: string | null;
  academicYear?: string;
  academic_year?: string | null;
  colorTone?: string;
  isActive?: boolean;
  is_active?: boolean;
  studentCount?: number;
}

export interface PublicClassesPayload {
  classes: PublicClassRecord[];
  subjects: string[];
}

export async function fetchPublicClassesPayloadCached(options?: {
  force?: boolean;
  ttlMs?: number;
}): Promise<PublicClassesPayload> {
  return fetchSwrDeduped<PublicClassesPayload>(
    "public",
    "classes-payload",
    async () => {
      const response = await fetch("/api/classes", { cache: "no-store" });
      const payload = (await response.json().catch(() => ({}))) as {
        classes?: PublicClassRecord[];
        subjects?: string[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error || "Unable to load classes.");
      }
      return {
        classes: Array.isArray(payload.classes) ? payload.classes : [],
        subjects: Array.isArray(payload.subjects) ? payload.subjects : [],
      };
    },
    {
      force: options?.force,
      ttlMs: options?.ttlMs ?? 60_000,
    }
  );
}

export async function fetchPublicClassesCached(options?: {
  force?: boolean;
  ttlMs?: number;
}): Promise<PublicClassRecord[]> {
  const payload = await fetchPublicClassesPayloadCached(options);
  return payload.classes;
}

export async function fetchStaffClassesCached<T>(
  uidScope: string,
  token: string,
  options?: { force?: boolean; ttlMs?: number }
): Promise<T[]> {
  return fetchSwrDeduped<T[]>(
    uidScope,
    "staff-classes",
    async () => {
      const response = await fetch("/api/classes", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => ({}))) as {
        classes?: T[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(payload.error || "Failed to load classes.");
      }
      return Array.isArray(payload.classes) ? payload.classes : [];
    },
    {
      force: options?.force,
      ttlMs: options?.ttlMs ?? 20_000,
    }
  );
}
