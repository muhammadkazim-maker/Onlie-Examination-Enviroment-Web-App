import test from "node:test";
import assert from "node:assert/strict";
import {
  formatResilientFetchError,
  isRetryableMethod,
  isTransientHttpStatus,
  resilientFetch,
} from "./resilient-fetch";

test("method and status classification", () => {
  assert.equal(isRetryableMethod("GET"), true);
  assert.equal(isRetryableMethod("head"), true);
  assert.equal(isRetryableMethod("POST"), false);
  assert.equal(isRetryableMethod("PUT"), false);
  assert.equal(isRetryableMethod("PATCH"), false);
  assert.equal(isRetryableMethod("DELETE"), false);

  for (const s of [408, 429, 502, 503, 504]) {
    assert.equal(isTransientHttpStatus(s), true, `Expected ${s} to be transient`);
  }
  for (const s of [200, 400, 401, 403, 404, 422, 500]) {
    assert.equal(isTransientHttpStatus(s), false, `Expected ${s} not to be transient`);
  }
});

test("resilientFetch retries GET on transient 503 and succeeds", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls < 3) {
      return new Response("upstream busy", { status: 503 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const res = await resilientFetch("https://example.test/data", {
      retryDelaysMs: [1, 1],
    });
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resilientFetch retries GET on network TypeError and recovers", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) {
      throw new TypeError("Failed to fetch");
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  try {
    const res = await resilientFetch("https://example.test/net", {
      retryDelaysMs: [1, 1],
    });
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resilientFetch NEVER retries mutations (POST/PATCH/DELETE) even on 503 or TypeError", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("bad gateway", { status: 502 });
  }) as typeof fetch;

  try {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      calls = 0;
      const res = await resilientFetch("https://example.test/mutate", {
        method,
        retryDelaysMs: [1, 1],
      });
      assert.equal(res.status, 502);
      assert.equal(calls, 1, `Expected zero retries for ${method}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resilientFetch NEVER retries client/auth errors (400/401/403/404)", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    for (const status of [400, 401, 403, 404]) {
      calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response("err", { status });
      }) as typeof fetch;
      const res = await resilientFetch("https://example.test/auth", {
        retryDelaysMs: [1, 1],
      });
      assert.equal(res.status, status);
      assert.equal(calls, 1, `Expected zero retries for status ${status}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resilientFetch immediately throws intentional caller AbortError without retrying", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const controller = new AbortController();
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    controller.abort();
    const err = new Error("Aborted by caller");
    err.name = "AbortError";
    if (init?.signal?.aborted) throw err;
    throw err;
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        resilientFetch("https://example.test/abort", {
          signal: controller.signal,
          retryDelaysMs: [1, 1],
        }),
      (err: unknown) => err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message))
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resilientFetch retries on per-attempt timeout and formats calm error message", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 120);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        const err = new Error("timed out");
        err.name = "AbortError";
        reject(err);
      });
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        resilientFetch("https://example.test/slow", {
          timeoutMs: 15,
          retries: 1,
          retryDelaysMs: [1],
        }),
      (err: unknown) => err instanceof Error && err.name === "TimeoutError"
    );
    assert.equal(calls, 2);

    const timeoutErr = new Error("Request timed out");
    timeoutErr.name = "TimeoutError";
    assert.match(formatResilientFetchError(timeoutErr), /too long to respond/i);
    assert.match(formatResilientFetchError(new TypeError("Failed to fetch")), /Connection interrupted/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
