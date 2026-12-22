import assert from "node:assert/strict";
import { getPostAuthDestination } from "../lib/auth-routing";
import { evaluateAdminBootstrapGate } from "../lib/bootstrap-guard";
import { cleanEnvString, normalizeSupabaseUrl } from "../lib/env-sanitize";
import { authorizeSupabaseProxyRequest } from "../lib/proxy-rbac";
import { mapServerProfileRow } from "../lib/server-auth";
import type { UserProfile } from "../types/exam";

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: "user_1",
    name: "Test User",
    email: "user@example.com",
    role: "student",
    approvalStatus: "approved",
    mustChangePassword: false,
    photoUrl: null,
    faceDescriptor: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("normalizeSupabaseUrl unwraps Markdown links, quotes, and rejects bad URLs", () => {
    assert.equal(
      normalizeSupabaseUrl("[https://demo.supabase.co](https://demo.supabase.co)/"),
      "https://demo.supabase.co"
    );
    assert.equal(
      normalizeSupabaseUrl(`"https://demo.supabase.co/"`),
      "https://demo.supabase.co"
    );
    assert.equal(normalizeSupabaseUrl("demo.supabase.co"), "https://demo.supabase.co");
    assert.equal(normalizeSupabaseUrl("undefined"), "");
    assert.equal(normalizeSupabaseUrl("not a url"), "");
    assert.equal(cleanEnvString("<https://example.com>"), "https://example.com");
  });

  check("evaluateAdminBootstrapGate enforces permanent one-time lock after first admin", () => {
    // First-time valid secret allowed
    assert.deepEqual(
      evaluateAdminBootstrapGate({
        hasAdmin: false,
        bootstrapLocked: false,
        serverSecretConfigured: true,
        secretMatched: true,
      }),
      { allowed: true, status: 200 }
    );

    // Wrong secret rejected
    const badSecret = evaluateAdminBootstrapGate({
      hasAdmin: false,
      bootstrapLocked: false,
      serverSecretConfigured: true,
      secretMatched: false,
    });
    assert.equal(badSecret.allowed, false);
    assert.equal(badSecret.status, 403);
    assert.equal(badSecret.auditAction, "admin_bootstrap_failed_secret");

    // Even with matching secret, existing admin permanently locks bootstrap
    const lockedByAdmin = evaluateAdminBootstrapGate({
      hasAdmin: true,
      bootstrapLocked: false,
      serverSecretConfigured: true,
      secretMatched: true,
    });
    assert.equal(lockedByAdmin.allowed, false);
    assert.equal(lockedByAdmin.status, 403);
    assert.equal(lockedByAdmin.auditAction, "admin_bootstrap_rejected_locked");

    // Even with bootstrapLocked flag alone, permanently locked
    const lockedByFlag = evaluateAdminBootstrapGate({
      hasAdmin: false,
      bootstrapLocked: true,
      serverSecretConfigured: false,
      secretMatched: true,
    });
    assert.equal(lockedByFlag.allowed, false);
    assert.equal(lockedByFlag.status, 403);
  });

  check("authorizeSupabaseProxyRequest blocks internal tables, pending teachers, and cross-student reads", () => {
    const admin = makeProfile({ uid: "adm_1", role: "admin" });
    const student = makeProfile({ uid: "stu_1", role: "student" });
    const pendingTeacher = makeProfile({
      uid: "tch_pending",
      role: "teacher",
      approvalStatus: "pending_approval",
    });
    const approvedTeacher = makeProfile({
      uid: "tch_1",
      role: "teacher",
      approvalStatus: "approved",
    });

    // Direct browser access to audit_logs & system_bootstrap_state forbidden even for admins
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "audit_logs"],
        searchParams: new URLSearchParams(),
        profile: admin,
      }).allowed,
      false
    );
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "system_bootstrap_state"],
        searchParams: new URLSearchParams(),
        profile: admin,
      }).allowed,
      false
    );

    // Pending teacher blocked from portal reads/writes
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "exams"],
        searchParams: new URLSearchParams(),
        profile: pendingTeacher,
      }).allowed,
      false
    );

    // Student cannot read all profiles or another student's profile
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "student_profiles"],
        searchParams: new URLSearchParams("select=*"),
        profile: student,
      }).allowed,
      false
    );
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "student_profiles"],
        searchParams: new URLSearchParams("uid=eq.stu_2"),
        profile: student,
      }).allowed,
      false
    );
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "GET",
        pathSegments: ["rest", "v1", "student_profiles"],
        searchParams: new URLSearchParams("uid=eq.stu_1"),
        profile: student,
      }).allowed,
      true
    );

    // Student cannot self-escalate role, approval_status, class_id, or packed face_descriptor.role
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "PATCH",
        pathSegments: ["rest", "v1", "student_profiles"],
        searchParams: new URLSearchParams("uid=eq.stu_1"),
        profile: student,
        body: { role: "admin" },
      }).allowed,
      false
    );
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "POST",
        pathSegments: ["rest", "v1", "student_profiles"],
        searchParams: new URLSearchParams("on_conflict=uid"),
        profile: student,
        body: {
          uid: "stu_1",
          face_descriptor: { __packedProfile: true, role: "teacher" },
        },
      }).allowed,
      false
    );

    // Approved teacher can read profiles, write own exam with ownership verification, cannot edit classes
    assert.equal(
      authorizeSupabaseProxyRequest({
        method: "POST",
        pathSegments: ["rest", "v1", "school_classes"],
        searchParams: new URLSearchParams(),
        profile: approvedTeacher,
        body: { id: "cls_x", name: "Unauthorized" },
      }).allowed,
      false
    );
    const teacherExamPatch = authorizeSupabaseProxyRequest({
      method: "PATCH",
      pathSegments: ["rest", "v1", "exams"],
      searchParams: new URLSearchParams("id=eq.ex_1"),
      profile: approvedTeacher,
      body: { title: "Updated" },
    });
    assert.equal(teacherExamPatch.allowed, true);
    assert.equal(teacherExamPatch.verifyExamOwnershipId, "ex_1");
  });

  check("mapServerProfileRow separates 128-D face_descriptor cleanly and preserves legacy roles", () => {
    const vector128 = Array.from({ length: 128 }, (_, i) => Number((i * 0.001).toFixed(4)));
    const modern = mapServerProfileRow({
      uid: "stu_vec",
      email: "ZAIN@SCHOOL.EDU",
      display_name: "Zain Ali",
      role: "teacher",
      approval_status: "approved",
      email_verified: true,
      subjects: ["Physics", "physics", "Math"],
      face_descriptor: vector128,
      updated_at: "2026-06-01T00:00:00.000Z",
    });
    assert.equal(modern.role, "teacher");
    assert.equal(modern.email, "zain@school.edu");
    assert.equal(modern.emailVerified, true);
    assert.deepEqual(modern.subjects, ["Physics", "Math"]);
    assert.equal(modern.faceDescriptor?.length, 128);

    // Legacy row without explicit role column preserves packed teacher role
    const legacyTeacher = mapServerProfileRow({
      uid: "tch_legacy",
      email: "legacy@school.edu",
      display_name: "Legacy Teacher",
      face_descriptor: {
        __packedProfile: true,
        role: "teacher",
        descriptor: vector128,
      },
      updated_at: "2026-06-01T00:00:00.000Z",
    });
    assert.equal(legacyTeacher.role, "teacher");
    assert.equal(legacyTeacher.faceDescriptor?.length, 128);

    // Unlabelled row defaults safely to student
    const unlabelled = mapServerProfileRow({
      uid: "stu_unlabelled",
      email: "raw@school.edu",
      display_name: "Raw User",
      face_descriptor: null,
      updated_at: "2026-06-01T00:00:00.000Z",
    });
    assert.equal(unlabelled.role, "student");
  });

  check("getPostAuthDestination strictly enforces role, approval status, and password rotation", () => {
    assert.equal(
      getPostAuthDestination(makeProfile({ role: "admin" })),
      "/admin"
    );
    assert.equal(
      getPostAuthDestination(makeProfile({ role: "teacher", approvalStatus: "approved" })),
      "/teacher"
    );
    assert.equal(
      getPostAuthDestination(makeProfile({ role: "teacher", approvalStatus: "pending_approval" })),
      "/pending-approval"
    );
    assert.equal(
      getPostAuthDestination(makeProfile({ role: "teacher", mustChangePassword: true })),
      "/force-password-change"
    );
    assert.equal(
      getPostAuthDestination(makeProfile({ role: "student" })),
      "/student"
    );
  });

  console.log(`\nALL ${passed} PHASE 1 SECURITY & FOUNDATION TESTS PASSED.`);
}

run();
