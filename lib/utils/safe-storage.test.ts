import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  isStorageAvailable,
  resetSafeStorageMemory,
  safeStorageClear,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from "./safe-storage";

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "window"
);

function setMockWindow(value: unknown) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value,
  });
}

afterEach(() => {
  resetSafeStorageMemory();
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
});

describe("safe-storage", () => {
  it("falls back to in-memory storage during SSR (no window)", () => {
    delete (globalThis as Record<string, unknown>).window;
    assert.equal(isStorageAvailable("local"), false);
    assert.equal(safeStorageSet("theme", "dark", "local"), false);
    assert.equal(safeStorageGet("theme", "local"), "dark");
    safeStorageRemove("theme", "local");
    assert.equal(safeStorageGet("theme", "local"), null);
  });

  it("handles Safari Private Mode SecurityError on getter gracefully", () => {
    const throwingWindow = {};
    Object.defineProperty(throwingWindow, "localStorage", {
      get() {
        const err = new Error("The operation is insecure.");
        err.name = "SecurityError";
        throw err;
      },
    });
    Object.defineProperty(throwingWindow, "sessionStorage", {
      get() {
        const err = new Error("The operation is insecure.");
        err.name = "SecurityError";
        throw err;
      },
    });
    setMockWindow(throwingWindow);

    assert.equal(isStorageAvailable("local"), false);
    assert.equal(safeStorageSet("k", "v", "local"), false);
    assert.equal(safeStorageGet("k", "local"), "v");
    assert.equal(safeStorageSet("sk", "sv", "session"), false);
    assert.equal(safeStorageGet("sk", "session"), "sv");
    safeStorageClear("local");
    assert.equal(safeStorageGet("k", "local"), null);
    assert.equal(safeStorageGet("sk", "session"), "sv");
  });

  it("handles QuotaExceededError on setItem without throwing", () => {
    const map = new Map<string, string>();
    const quotaStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: () => {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => {
        map.clear();
      },
    };
    setMockWindow({ localStorage: quotaStorage, sessionStorage: quotaStorage });

    assert.equal(isStorageAvailable("local"), false);
    assert.equal(safeStorageSet("draft", "hello", "local"), false);
    assert.equal(safeStorageGet("draft", "local"), "hello");
    safeStorageRemove("draft", "local");
    assert.equal(safeStorageGet("draft", "local"), null);
  });

  it("uses native Web Storage when available", () => {
    const localMap = new Map<string, string>();
    const sessionMap = new Map<string, string>();
    const makeStore = (m: Map<string, string>) => ({
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      removeItem: (k: string) => {
        m.delete(k);
      },
      clear: () => {
        m.clear();
      },
    });
    setMockWindow({
      localStorage: makeStore(localMap),
      sessionStorage: makeStore(sessionMap),
    });

    assert.equal(isStorageAvailable("local"), true);
    assert.equal(safeStorageSet("theme", "light", "local"), true);
    assert.equal(localMap.get("theme"), "light");
    assert.equal(safeStorageGet("theme", "local"), "light");
    safeStorageRemove("theme", "local");
    assert.equal(localMap.has("theme"), false);
  });
});
