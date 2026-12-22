function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Extracts a numeric 128-D (or >= 16-D) biometric face descriptor vector from
 * flat arrays, TypedArrays, packed profile envelopes, or stringified JSON.
 */
export function parseFaceDescriptorVector(raw: unknown): number[] | null {
  if (!raw) return null;

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parseFaceDescriptorVector(parsed);
    } catch {
      return null;
    }
  }

  if (
    Array.isArray(raw) ||
    raw instanceof Float32Array ||
    raw instanceof Float64Array
  ) {
    const arr = Array.from(raw);
    if (arr.length === 0) return null;
    const nums = arr.map((n) => Number(n)).filter((n) => Number.isFinite(n));
    return nums.length === arr.length && nums.length >= 16 ? nums : null;
  }

  if (isPlainObject(raw)) {
    const candidates = [
      raw.descriptor,
      raw.faceDescriptor,
      raw.face_descriptor,
      raw.embedding,
      raw.vector,
      raw.values,
      raw.data,
    ];
    for (const candidate of candidates) {
      if (candidate !== undefined && candidate !== null) {
        const extracted = parseFaceDescriptorVector(candidate);
        if (extracted) return extracted;
      }
    }

    // Handle serialized Float32Array object keys {"0": 0.12, "1": -0.04, ...}
    const numericKeys = Object.keys(raw)
      .filter((k) => /^\d+$/.test(k))
      .map((k) => Number(k))
      .sort((a, b) => a - b);
    if (numericKeys.length >= 16) {
      const nums: number[] = [];
      for (const idx of numericKeys) {
        const v = Number(raw[String(idx)]);
        if (!Number.isFinite(v)) return null;
        nums.push(v);
      }
      return nums;
    }
  }

  return null;
}
