import { NextResponse } from "next/server";
import {
  getSupabaseServerCredentials,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

// Strictly excludes raw Base64 `photo_url`, `face_descriptor`, and `snapshot_url`
// so institutional backups stay compact (~1–2 MB) and fast to download.
const BACKUP_PROFILE_COLUMNS =
  "uid,email,display_name,role,approval_status,must_change_password,phone,phone_verified,email_verified,father_name,father_phone,father_phone_verified,dob,class_id,class_name,student_code,subjects,authorized_class_ids,institute_id,created_at,updated_at,last_login_at";
const BACKUP_CLASS_COLUMNS =
  "id,name,section,teacher_ids,student_ids,is_active,created_at,updated_at";
const BACKUP_EXAM_COLUMNS =
  "id,title,description,duration_minutes,questions,target_class_ids,created_by,created_at,updated_at";
const BACKUP_ATTEMPT_COLUMNS =
  "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,answers,score,termination_reason,started_at,submitted_at,updated_at";
const BACKUP_VIOLATION_COLUMNS =
  "id,attempt_id,exam_id,student_uid,student_name,type,message,created_at";
const BACKUP_AUDIT_COLUMNS =
  "id,actor_uid,actor_role,actor_name,action,target_type,target_id,summary,metadata,created_at";

async function fetchTableSafe(
  pathAndQuery: string,
  fallbackPath?: string
): Promise<{ rows: unknown[]; error: string | null }> {
  try {
    let res = await serverSupabaseRest(pathAndQuery, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok && res.status === 400 && fallbackPath) {
      res = await serverSupabaseRest(fallbackPath, {
        signal: AbortSignal.timeout(15_000),
      });
    }
    if (!res.ok) {
      return { rows: [], error: `HTTP ${res.status}` };
    }
    const json = await res.json().catch(() => []);
    return { rows: Array.isArray(json) ? json : [], error: null };
  } catch (err) {
    return {
      rows: [],
      error: err instanceof Error ? err.message : "Query failed",
    };
  }
}

export async function GET(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    if (!getSupabaseServerCredentials()) {
      return NextResponse.json(
        { error: "Database configuration is missing on the server." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [
      classesRes,
      profilesRes,
      examsRes,
      attemptsRes,
      violationsRes,
      auditLogsRes,
    ] = await Promise.all([
      fetchTableSafe(
        `school_classes?select=${BACKUP_CLASS_COLUMNS}&order=created_at.asc`,
        "school_classes?select=id,name,section,teacher_ids,student_ids,created_at,updated_at"
      ),
      fetchTableSafe(
        `student_profiles?select=${BACKUP_PROFILE_COLUMNS}&order=created_at.asc.nullslast`,
        "student_profiles?select=uid,email,display_name,role,class_id,class_name,created_at,updated_at"
      ),
      fetchTableSafe(
        `exams?select=${BACKUP_EXAM_COLUMNS}&order=created_at.desc`,
        "exams?select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at"
      ),
      fetchTableSafe(
        `attempts?select=${BACKUP_ATTEMPT_COLUMNS}&order=started_at.desc`,
        "attempts?select=id,exam_id,student_uid,student_name,student_email,status,score,started_at,submitted_at"
      ),
      fetchTableSafe(
        `violations?select=${BACKUP_VIOLATION_COLUMNS}&order=created_at.desc&limit=5000`
      ),
      fetchTableSafe(
        `audit_logs?select=${BACKUP_AUDIT_COLUMNS}&order=created_at.desc&limit=2000`
      ),
    ]);

    const exportedAt = new Date().toISOString();
    const dateStamp = exportedAt.slice(0, 10);

    const payload = {
      schemaVersion: 1,
      exportedAt,
      exportedBy: {
        uid: admin.uid,
        name: admin.name,
        email: admin.email,
      },
      excludedBinaryFields: [
        "student_profiles.photo_url",
        "student_profiles.face_descriptor",
        "violations.snapshot_url",
      ],
      counts: {
        classes: classesRes.rows.length,
        profiles: profilesRes.rows.length,
        exams: examsRes.rows.length,
        attempts: attemptsRes.rows.length,
        violations: violationsRes.rows.length,
        auditLogs: auditLogsRes.rows.length,
      },
      warnings: {
        classes: classesRes.error,
        profiles: profilesRes.error,
        exams: examsRes.error,
        attempts: attemptsRes.error,
        violations: violationsRes.error,
        auditLogs: auditLogsRes.error,
      },
      data: {
        school_classes: classesRes.rows,
        student_profiles: profilesRes.rows,
        exams: examsRes.rows,
        attempts: attemptsRes.rows,
        violations: violationsRes.rows,
        audit_logs: auditLogsRes.rows,
      },
    };

    try {
      await recordAuditLogServer({
        actorUid: admin.uid,
        actorRole: admin.role,
        actorName: admin.name,
        action: "admin_exported_backup",
        targetType: "system_backup",
        targetId: dateStamp,
        summary: `Administrator downloaded JSON backup (${profilesRes.rows.length} profiles, ${examsRes.rows.length} exams, ${attemptsRes.rows.length} attempts).`,
        metadata: payload.counts,
      });
    } catch {
      // Non-fatal audit log write
    }

    const bodyJson = JSON.stringify(payload, null, 2);
    return new Response(bodyJson, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="hes-exam-backup-${dateStamp}.json"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const authStatus =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : null;
    if (authStatus === 401 || authStatus === 403) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Forbidden." },
        { status: authStatus, headers: { "Cache-Control": "no-store" } }
      );
    }
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return NextResponse.json(
      {
        error: isTimeout
          ? "Backup export timed out. Please retry."
          : err instanceof Error
            ? err.message
            : "Failed to generate backup export.",
      },
      { status: isTimeout ? 504 : 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
