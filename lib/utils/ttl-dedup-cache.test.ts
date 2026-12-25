import assert from "node:assert/strict";
import { test } from "node:test";
import { createTtlDedupCache } from "./ttl-dedup-cache";

test("createTtlDedupCache caches values until TTL expires", async () => {
  let clock = 1000;
  let calls = 0;
  const cache = createTtlDedupCache<string>({
    ttlMs: 60_000,
    maxEntries: 500,
    now: () => clock,
  });

  const v1 = await cache.getOrLoad("u1", async () => {
    calls += 1;
    return "student-1";
  });
  const v2 = await cache.getOrLoad("u1", async () => {
    calls += 1;
    return "should-not-run";
  });

  assert.equal(v1, "student-1");
  assert.equal(v2, "student-1");
  assert.equal(calls, 1);

  clock += 60_001;
  const v3 = await cache.getOrLoad("u1", async () => {
    calls += 1;
    return "student-1-fresh";
  });
  assert.equal(v3, "student-1-fresh");
  assert.equal(calls, 2);
});

test("createTtlDedupCache deduplicates concurrent in-flight calls to one loader execution", async () => {
  let calls = 0;
  const cache = createTtlDedupCache<number>({
    ttlMs: 60_000,
    maxEntries: 100,
  });

  const results = await Promise.all([
    cache.getOrLoad("uid-a", async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return 42;
    }),
    cache.getOrLoad("uid-a", async () => {
      calls += 1;
      return 99;
    }),
    cache.getOrLoad("uid-a", async () => {
      calls += 1;
      return 123;
    }),
  ]);

  assert.deepEqual(results, [42, 42, 42]);
  assert.equal(calls, 1);
});

test("createTtlDedupCache enforces maxEntries cap and supports explicit invalidation", async () => {
  const cache = createTtlDedupCache<string>({
    ttlMs: 60_000,
    maxEntries: 2,
  });

  cache.set("k1", "v1");
  cache.set("k2", "v2");
  cache.set("k3", "v3");

  assert.equal(cache.size(), 2);
  assert.equal(cache.get("k1").hit, false);
  assert.equal(cache.get("k2").hit, true);
  assert.equal(cache.get("k3").hit, true);

  cache.delete("k2");
  assert.equal(cache.get("k2").hit, false);
  cache.clear();
  assert.equal(cache.size(), 0);
});

test("createTtlDedupCache force refresh bypasses cache and updates stored value", async () => {
  let calls = 0;
  const cache = createTtlDedupCache<string>({
    ttlMs: 60_000,
    maxEntries: 10,
  });

  await cache.getOrLoad("u1", async () => {
    calls += 1;
    return "old";
  });
  const fresh = await cache.getOrLoad(
    "u1",
    async () => {
      calls += 1;
      return "new";
    },
    { force: true }
  );

  assert.equal(fresh, "new");
  assert.equal(calls, 2);
  assert.deepEqual(cache.get("u1"), { hit: true, value: "new" });
});
