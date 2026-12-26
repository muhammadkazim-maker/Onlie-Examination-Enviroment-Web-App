import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildAvatarUrl } from "./avatar-url";
import {
  buildEdgeCacheJsonResponse,
  buildExamContentCacheRequest,
  purgeAvatarEdgeCache,
  purgeExamContentEdgeCache,
} from "./edge-cache";

test("buildAvatarUrl uses stable v=1 default so non-photo updated_at mutations do not bust edge cache", () => {
  assert.equal(buildAvatarUrl("stu_123"), "/api/media/avatar/stu_123?v=1");
  assert.equal(buildAvatarUrl("stu_123", undefined), "/api/media/avatar/stu_123?v=1");
  assert.equal(buildAvatarUrl("stu_123", ""), "/api/media/avatar/stu_123?v=1");
  assert.equal(buildAvatarUrl("stu_123", "photo-v2"), "/api/media/avatar/stu_123?v=photo-v2");
  assert.equal(buildAvatarUrl(""), null);
});

test("buildExamContentCacheRequest isolates student and staff audiences cleanly", () => {
  const studentReq = buildExamContentCacheRequest("exam_001", "student");
  const staffReq = buildExamContentCacheRequest("exam_001", "staff");
  assert.notEqual(studentReq.url, staffReq.url);
  assert.match(studentReq.url, /\/exam-content\/exam_001\/student$/);
  assert.match(staffReq.url, /\/exam-content\/exam_001\/staff$/);

  const versioned = buildExamContentCacheRequest("exam_001", "student", "2026-12-25");
  assert.match(versioned.url, /\/exam-content\/exam_001\/student\?v=2026-12-25$/);
});

test("buildEdgeCacheJsonResponse sets s-maxage Cache-Control and JSON body", async () => {
  const res = buildEdgeCacheJsonResponse({ id: "exam_001" }, 120);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=120, s-maxage=120");
  assert.deepEqual(await res.json(), { id: "exam_001" });
});

test("purgeAvatarEdgeCache and purgeExamContentEdgeCache delete expected keys when Cloudflare caches.default is present", async () => {
  const deletedUrls: string[] = [];
  const g = globalThis as { caches?: { default?: Partial<Cache> } };
  const originalCaches = g.caches;
  try {
    g.caches = {
      default: {
        delete: async (req: RequestInfo | URL) => {
          deletedUrls.push(typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url);
          return true;
        },
      },
    };
    await purgeAvatarEdgeCache("stu_abc", "https://exam.hes.edu.pk");
    await purgeExamContentEdgeCache("exam_xyz");
  } finally {
    g.caches = originalCaches;
  }

  assert.ok(deletedUrls.includes("https://exam.hes.edu.pk/api/media/avatar/stu_abc?v=1"));
  assert.ok(deletedUrls.includes("https://exam.hes.edu.pk/api/media/avatar/stu_abc"));
  assert.ok(deletedUrls.some((u) => u.endsWith("/exam-content/exam_xyz/student")));
  assert.ok(deletedUrls.some((u) => u.endsWith("/exam-content/exam_xyz/staff")));
});

test("egress regression lock: bulk list queries never select raw answers JSONB or face_descriptor/photo_url", () => {
  const root = process.cwd();
  const grandRecordsSrc = readFileSync(
    path.join(root, "app/api/teacher/grand-records/route.ts"),
    "utf8"
  );
  assert.equal(
    grandRecordsSrc.includes("identity_strikes,answers,score"),
    false,
    "Grand records list query must not select raw answers JSONB"
  );

  const firebaseDbSrc = readFileSync(
    path.join(root, "lib/firebase-db.ts"),
    "utf8"
  );
  const pollColsMatch = firebaseDbSrc.match(/const ATTEMPT_POLL_METADATA_COLUMNS =\s*"([^"]+)"/);
  assert.ok(pollColsMatch, "ATTEMPT_POLL_METADATA_COLUMNS must exist");
  assert.equal(
    pollColsMatch[1].includes("answers"),
    false,
    "ATTEMPT_POLL_METADATA_COLUMNS must exclude answers JSONB"
  );

  const profileColsMatch = firebaseDbSrc.match(/const STUDENT_PROFILE_FULL_COLUMNS =\s*"([^"]+)"/);
  assert.ok(profileColsMatch, "STUDENT_PROFILE_FULL_COLUMNS must exist");
  assert.equal(profileColsMatch[1].includes("face_descriptor"), false);
  assert.equal(profileColsMatch[1].includes("photo_url"), false);
});

