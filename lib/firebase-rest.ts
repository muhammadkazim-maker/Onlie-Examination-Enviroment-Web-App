import {
  firebaseConfig,
  getConfiguredDatabaseId,
  getFirebaseAuth,
} from "@/lib/firebase";

export interface RestWriteSpec {
  fields: Record<string, unknown>;
  /**
   * When omitted on a new document (`setDoc` without merge), replaces whole doc.
   * When provided (array of top-level keys, even empty), performs masked update/merge.
   */
  updateMaskPaths?: string[];
  serverTimestampFields?: string[];
  incrementFields?: Record<string, number>;
}

type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

function getRestDocumentsBase(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = getConfiguredDatabaseId() || "default";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function getDocumentResourceName(collectionPath: string, docId: string): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = getConfiguredDatabaseId() || "default";
  return `projects/${projectId}/databases/${databaseId}/documents/${collectionPath}/${docId}`;
}

async function getOptionalAuthHeader(
  explicitIdToken?: string
): Promise<Record<string, string>> {
  if (explicitIdToken) {
    return { Authorization: `Bearer ${explicitIdToken}` };
  }
  try {
    const user = getFirebaseAuth().currentUser;
    if (!user) return {};
    const token = await user.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function toFirestoreRestValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === "boolean") {
    return { booleanValue: val };
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      return { doubleValue: 0 };
    }
    if (Number.isInteger(val) && Math.abs(val) <= 9_007_199_254_740_991) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === "string") {
    return { stringValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val
          .filter((item) => item !== undefined)
          .map((item) => toFirestoreRestValue(item)),
      },
    };
  }
  if (typeof val === "object") {
    const out: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = toFirestoreRestValue(v);
      }
    }
    return { mapValue: { fields: out } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreRestValue(val: unknown): unknown {
  if (!val || typeof val !== "object") return null;
  const obj = val as Record<string, unknown>;
  if ("nullValue" in obj) return null;
  if ("booleanValue" in obj) return Boolean(obj.booleanValue);
  if ("integerValue" in obj) return Number(obj.integerValue);
  if ("doubleValue" in obj) return Number(obj.doubleValue);
  if ("timestampValue" in obj) return String(obj.timestampValue);
  if ("stringValue" in obj) return String(obj.stringValue);
  if ("arrayValue" in obj) {
    const arr = obj.arrayValue as { values?: unknown[] } | undefined;
    return (arr?.values ?? []).map(fromFirestoreRestValue);
  }
  if ("mapValue" in obj) {
    const map = obj.mapValue as { fields?: Record<string, unknown> } | undefined;
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(map?.fields ?? {})) {
      result[k] = fromFirestoreRestValue(v);
    }
    return result;
  }
  return null;
}

function decodeRestDocument<T>(docJson: {
  name?: string;
  fields?: Record<string, unknown>;
}): T {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(docJson.fields ?? {})) {
    result[k] = fromFirestoreRestValue(v);
  }
  if (docJson.name && !result.id) {
    const id = docJson.name.split("/").pop();
    if (id) result.id = id;
  }
  return result as T;
}

function parseRestHttpError(
  status: number,
  bodyText: string
): Error & { code?: string } {
  let code = "unknown";
  let message = bodyText || `Firestore REST HTTP ${status}`;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { status?: string; message?: string };
    };
    if (parsed.error?.status) {
      const s = parsed.error.status;
      code =
        s === "PERMISSION_DENIED"
          ? "permission-denied"
          : s === "NOT_FOUND"
            ? "not-found"
            : s === "UNAVAILABLE"
              ? "unavailable"
              : s.toLowerCase().replace(/_/g, "-");
    }
    if (parsed.error?.message) {
      message = parsed.error.message;
    }
  } catch {
    if (status === 403) code = "permission-denied";
    else if (status === 404) code = "not-found";
    else if (status === 503) code = "unavailable";
  }
  const err = new Error(message) as Error & { code?: string };
  err.code = code;
  return err;
}

export async function restCommitDocumentWrite(
  collectionPath: string,
  docId: string,
  spec: RestWriteSpec,
  timeoutMs = 15_000
): Promise<void> {
  const authHeader = await getOptionalAuthHeader();
  const base = getRestDocumentsBase();
  const docName = getDocumentResourceName(collectionPath, docId);

  const encodedFields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(spec.fields)) {
    if (v !== undefined) {
      encodedFields[k] = toFirestoreRestValue(v);
    }
  }

  const transforms: Array<Record<string, unknown>> = [];
  for (const fieldPath of spec.serverTimestampFields ?? []) {
    transforms.push({ fieldPath, setToServerValue: "REQUEST_TIME" });
  }
  for (const [fieldPath, delta] of Object.entries(spec.incrementFields ?? {})) {
    transforms.push({
      fieldPath,
      increment: toFirestoreRestValue(delta),
    });
  }

  const writeOp: Record<string, unknown> = {
    update: {
      name: docName,
      fields: encodedFields,
    },
  };
  if (spec.updateMaskPaths !== undefined) {
    writeOp.updateMask = { fieldPaths: spec.updateMaskPaths };
  }
  if (transforms.length > 0) {
    writeOp.updateTransforms = transforms;
  }

  const res = await fetch(`${base}:commit`, {
    method: "POST",
    headers: {
      ...authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ writes: [writeOp] }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw parseRestHttpError(res.status, text);
  }
}

export async function restDeleteDocument(
  collectionPath: string,
  docId: string,
  timeoutMs = 15_000
): Promise<void> {
  const authHeader = await getOptionalAuthHeader();
  const base = getRestDocumentsBase();
  const docName = getDocumentResourceName(collectionPath, docId);

  const res = await fetch(`${base}:commit`, {
    method: "POST",
    headers: {
      ...authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ writes: [{ delete: docName }] }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw parseRestHttpError(res.status, text);
  }
}

export async function restGetDocument<T>(
  collectionPath: string,
  docId: string,
  timeoutMs = 15_000,
  explicitIdToken?: string
): Promise<T | null> {
  const authHeader = await getOptionalAuthHeader(explicitIdToken);
  const base = getRestDocumentsBase();
  const url = `${base}/${encodeURIComponent(collectionPath)}/${encodeURIComponent(
    docId
  )}`;

  const res = await fetch(url, {
    method: "GET",
    headers: { ...authHeader },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw parseRestHttpError(res.status, text);
  }
  const json = (await res.json()) as {
    name?: string;
    fields?: Record<string, unknown>;
  };
  return decodeRestDocument<T>(json);
}

export interface RestWhereFilter {
  field: string;
  value: unknown;
}

export async function restQueryCollection<T>(
  collectionId: string,
  filters: RestWhereFilter[],
  timeoutMs = 15_000
): Promise<T[]> {
  const authHeader = await getOptionalAuthHeader();
  const base = getRestDocumentsBase();

  const fieldFilters = filters.map((f) => ({
    fieldFilter: {
      field: { fieldPath: f.field },
      op: "EQUAL",
      value: toFirestoreRestValue(f.value),
    },
  }));

  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId }],
  };
  if (fieldFilters.length === 1) {
    structuredQuery.where = fieldFilters[0];
  } else if (fieldFilters.length > 1) {
    structuredQuery.where = {
      compositeFilter: {
        op: "AND",
        filters: fieldFilters,
      },
    };
  }

  const res = await fetch(`${base}:runQuery`, {
    method: "POST",
    headers: {
      ...authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ structuredQuery }),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw parseRestHttpError(res.status, text);
  }

  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, unknown> };
  }>;
  const docs: T[] = [];
  for (const row of rows) {
    if (row.document) {
      docs.push(decodeRestDocument<T>(row.document));
    }
  }
  return docs;
}
