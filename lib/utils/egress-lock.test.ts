import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAvatarUrl } from "./avatar-url";
import { buildExamContentCacheRequest } from "./edge-cache";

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
