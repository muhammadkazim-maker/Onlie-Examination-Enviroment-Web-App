import { NextResponse } from "next/server";
import {
  fetchServerClasses,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { sortSchoolClasses } from "@/lib/utils/class-order";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;
const SAFE_TYPE_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Strictly metadata-only columns — NEVER select `snapshot_url` in violation list queries!
const ADMIN_VIOLATION_META_COLUMNS =
  "id,attempt_id,exam_id,student_uid,student_name,type,message,created_at";

interface RawViolationMetaRow {
  id: string;
  attempt_id: string | null;
  exam_id: string | null;
  student_uid: string | null;
  student_name?: string | null;
  type: string | null;
  message?: string | null;
  created_at: string | null;
}

interface RawExamMetaRow {
  id: string;
  title: string | null;
  created_by: string | null;
  questions_meta_obj?: unknown;
  questions_meta_arr?: unknown;
}

interface RawProfileLightRow {
  uid: string;
  name: string | null;
  class_id: string | null;
  role: string | null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function resolveExamTeacherMeta(
  row: RawExamMetaRow,
  teacherNameMap: Map<string, string>
): { teacherId: string; teacherName: string } {
  const meta = isPlainObject(row.questions_meta_obj)
    ? row.questions_meta_obj
    : isPlainObject(row.questions_meta_arr)
      ? row.questions_meta_arr
      : {};
  const teacherId =
    (typeof meta.ownerTeacherId === "string" && meta.ownerTeacherId.trim()) ||
    row.created_by?.trim() ||
    "";
  const teacherName =
    (typeof meta.ownerTeacherName === "string" && meta.ownerTeacherName.trim()) ||
    (typeof meta.createdByName === "string" && meta.createdByName.trim()) ||
    (teacherId ? teacherNameMap.get(teacherId) : null) ||
    "Faculty";
  return { teacherId, teacherName };
}

/**
 * Checks which violation IDs in the current page have a non-empty `snapshot_url`
 * without ever transferring Base64 image blobs over Supabase egress.
 */
async function fetchSnapshotPresenceSet(ids: string[]): Promise<Set<string>> {
  const present = new Set<string>();
  const cleanIds = ids.filter((id) => SAFE_ID_RE.test(id));
  if (cleanIds.length === 0) return present;

  // Query in compact chunks so URL length stays well under PostgREST limits
  const chunkSize = 60;
  for (let i = 0; i < cleanIds.length; i += chunkSize) {
    const chunk = cleanIds.slice(i, i + chunkSize);
    const inList = chunk.map((id) => `"${id}"`).join(",");
    const res = await serverSupabaseRest(
      `violations?id=in.(${encodeURIComponent(inList)})&snapshot_url=not.is.null&snapshot_url=neq.&select=id&limit=${chunk.length}`,
      { signal: AbortSignal.timeout(8_000) }
    ).catch(() => null);
    if (res && res.ok) {
      const rows = (await res.json().catch(() => [])) as Array<{ id?: string }>;
      if (Array.isArray(rows)) {
        for (const r of rows) {
          if (typeof r?.id === "string" && r.id) {
            present.add(r.id);
          }
        }
      }
    }
  }
  return present;
}

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });

    const url = new URL(req.url);
    const examIdParam = sanitizeForPostgres(
      url.searchParams.get("examId") ?? ""
    ).trim();
    const classIdParam = sanitizeForPostgres(
      url.searchParams.get("classId") ?? ""
    ).trim();
    const studentUidParam = sanitizeForPostgres(
      url.searchParams.get("studentUid") ?? ""
    ).trim();
    const typeParam = sanitizeForPostgres(
      url.searchParams.get("type") ?? ""
    ).trim();
    const includeFilters = url.searchParams.get("includeFilters") === "1";

    const rawLimit = Number(url.searchParams.get("limit") ?? 120);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(250, Math.max(1, Math.round(rawLimit)))
      : 120;

    if (examIdParam && !SAFE_ID_RE.test(examIdParam)) {
      return NextResponse.json({ error: "Invalid examId filter." }, { status: 400 });
    }
    if (classIdParam && !SAFE_ID_RE.test(classIdParam)) {
      return NextResponse.json({ error: "Invalid classId filter." }, { status: 400 });
    }
    if (studentUidParam && !SAFE_ID_RE.test(studentUidParam)) {
      return NextResponse.json({ error: "Invalid studentUid filter." }, { status: 400 });
    }
    if (typeParam && !SAFE_TYPE_RE.test(typeParam)) {
      return NextResponse.json({ error: "Invalid violation type filter." }, { status: 400 });
    }

    // Fetch lightweight class directory & metadata-only student/teacher profiles in parallel
    const [classesResult, profilesRes, examsRes] = await Promise.all([
      fetchServerClasses().catch(() => ({ classes: [], schemaMissing: false })),
      serverSupabaseRest(
        "student_profiles?select=uid,name,class_id,role&limit=1500",
        { signal: AbortSignal.timeout(10_000) }
      ).catch(() => null),
      examIdParam && !includeFilters
        ? serverSupabaseRest(
            `exams?id=eq.${encodeURIComponent(examIdParam)}&select=id,title,created_by,questions_meta_obj:questions->_examMeta,questions_meta_arr:questions->0->_examMeta&limit=1`,
            { signal: AbortSignal.timeout(10_000) }
          ).catch(() => null)
        : serverSupabaseRest(
            "exams?select=id,title,created_by,questions_meta_obj:questions->_examMeta,questions_meta_arr:questions->0->_examMeta&order=created_at.desc&limit=400",
            { signal: AbortSignal.timeout(10_000) }
          ).catch(() => null),
    ]);

    const classes = Array.isArray(classesResult?.classes)
      ? classesResult.classes
      : [];
    const classMap = new Map<string, string>();
    for (const c of classes) {
      classMap.set(c.id, c.name);
    }

    const profileMap = new Map<string, { name: string; classId: string | null }>();
    const teacherNameMap = new Map<string, string>();
    const studentOptions: Array<{ uid: string; name: string; classId: string | null }> = [];
    const classStudentUids: string[] = [];

    if (profilesRes && profilesRes.ok) {
      const pRows = (await profilesRes.json().catch(() => [])) as RawProfileLightRow[];
      if (Array.isArray(pRows)) {
        for (const p of pRows) {
          if (!p?.uid) continue;
          const displayName = (p.name ?? "").trim() || p.uid;
          profileMap.set(p.uid, {
            name: displayName,
            classId: p.class_id ?? null,
          });
          if (p.role === "teacher" || p.role === "admin") {
            teacherNameMap.set(p.uid, displayName);
          }
          if (p.role === "student") {
            studentOptions.push({
              uid: p.uid,
              name: displayName,
              classId: p.class_id ?? null,
            });
            if (classIdParam && p.class_id === classIdParam) {
              classStudentUids.push(p.uid);
            }
          }
        }
      }
    }

    const examMap = new Map<
      string,
      { id: string; title: string; teacherId: string; teacherName: string }
    >();
    const examOptions: Array<{
      id: string;
      title: string;
      teacherName: string;
    }> = [];

    if (examsRes && examsRes.ok) {
      const eRows = (await examsRes.json().catch(() => [])) as RawExamMetaRow[];
      if (Array.isArray(eRows)) {
        for (const e of eRows) {
          if (!e?.id) continue;
          const title = (e.title ?? "").trim() || "Untitled Exam";
          const { teacherId, teacherName } = resolveExamTeacherMeta(
            e,
            teacherNameMap
          );
          examMap.set(e.id, { id: e.id, title, teacherId, teacherName });
          examOptions.push({ id: e.id, title, teacherName });
        }
      }
    }

    // If filtering by a class that currently has zero students, short-circuit cleanly
    if (classIdParam && classStudentUids.length === 0) {
      return NextResponse.json(
        {
          violations: [],
          totalReturned: 0,
          ...(includeFilters
            ? {
                filters: {
                  exams: examOptions,
                  classes: sortSchoolClasses(classes).map((c) => ({
                    id: c.id,
                    name: c.name,
                  })),
                  students: studentOptions
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((s) => ({
                      uid: s.uid,
                      name: s.name,
                      classId: s.classId,
                      className: s.classId ? classMap.get(s.classId) ?? null : null,
                    })),
                },
              }
            : {}),
        },
        { status: 200, headers: { "Cache-Control": "no-store, private" } }
      );
    }

    const filterClauses: string[] = [];
    if (examIdParam) {
      filterClauses.push(`exam_id=eq.${encodeURIComponent(examIdParam)}`);
    }
    if (studentUidParam) {
      filterClauses.push(`student_uid=eq.${encodeURIComponent(studentUidParam)}`);
    } else if (classIdParam && classStudentUids.length > 0 && classStudentUids.length <= 80) {
      const safeUids = classStudentUids
        .filter((u) => SAFE_ID_RE.test(u))
        .map((u) => `"${u}"`)
        .join(",");
      if (safeUids) {
        filterClauses.push(`student_uid=in.(${encodeURIComponent(safeUids)})`);
      }
    }
    if (typeParam) {
      filterClauses.push(`type=eq.${encodeURIComponent(typeParam)}`);
    }

    const fetchLimit =
      classIdParam && classStudentUids.length > 80 ? Math.min(400, limit * 3) : limit;
    const queryStr = [
      ...filterClauses,
      `select=${ADMIN_VIOLATION_META_COLUMNS}`,
      "order=created_at.desc",
      `limit=${fetchLimit}`,
    ].join("&");

    const vioRes = await serverSupabaseRest(`violations?${queryStr}`, {
      signal: AbortSignal.timeout(12_000),
    });

    if (!vioRes.ok) {
      throw new Error(`Unable to load violations (${vioRes.status}).`);
    }

    const rawRows = (await vioRes.json().catch(() => [])) as RawViolationMetaRow[];
    let filteredRows = Array.isArray(rawRows) ? rawRows : [];

    if (classIdParam) {
      const allowedSet = new Set(classStudentUids);
      filteredRows = filteredRows
        .filter((r) => Boolean(r.student_uid && allowedSet.has(r.student_uid)))
        .slice(0, limit);
    }

    // Zero-egress ID-only snapshot presence check for the displayed page
    const snapshotIdSet = await fetchSnapshotPresenceSet(
      filteredRows.map((r) => r.id)
    );

    const violations = filteredRows.map((row) => {
      const studentUid = row.student_uid ?? "";
      const profile = studentUid ? profileMap.get(studentUid) : undefined;
      const classId = profile?.classId ?? null;
      const className = classId ? classMap.get(classId) ?? null : null;
      const examInfo = row.exam_id ? examMap.get(row.exam_id) : undefined;
      const hasSnapshot = snapshotIdSet.has(row.id);

      return {
        id: row.id,
        attemptId: row.attempt_id ?? "",
        examId: row.exam_id ?? "",
        examTitle: examInfo?.title ?? (row.exam_id ? "Examination" : "Unknown Exam"),
        teacherId: examInfo?.teacherId ?? "",
        teacherName: examInfo?.teacherName ?? "Faculty",
        studentUid,
        studentName:
          (row.student_name ?? "").trim() || profile?.name || studentUid || "Student",
        classId,
        className,
        type: row.type ?? "unknown",
        message: (row.message ?? "").trim() || "Proctoring policy violation recorded.",
        hasSnapshot,
        snapshotEndpoint: hasSnapshot
          ? `/api/media/violation/${encodeURIComponent(row.id)}`
          : null,
        createdAt: row.created_at ?? null,
      };
    });

    return NextResponse.json(
      {
        violations,
        totalReturned: violations.length,
        ...(includeFilters
          ? {
              filters: {
                exams: examOptions,
                classes: sortSchoolClasses(classes).map((c) => ({
                  id: c.id,
                  name: c.name,
                })),
                students: studentOptions
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((s) => ({
                    uid: s.uid,
                    name: s.name,
                    classId: s.classId,
                    className: s.classId ? classMap.get(s.classId) ?? null : null,
                  })),
              },
            }
          : {}),
      },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to load institutional violations.",
      },
      { status }
    );
  }
}
