import { NextResponse } from "next/server";
import {
  fetchServerClasses,
  getSupabaseServerCredentials,
  mapServerProfileRow,
  requireAuthorizedProfile,
  serverSupabaseRest,
  type ServerProfileRow,
} from "@/lib/server-auth";
import {
  assignJoinNumbers,
  sortClassesCanonically,
  type DirectoryClassOption,
  type StudentDirectoryItem,
} from "@/lib/student-directory";
import { dedupeById } from "@/lib/utils/duplicate-students";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE_HEADERS = {
  "Cache-Control": "no-store, private",
};

const SAFE_STUDENT_COLUMNS =
  "uid,email,display_name,role,approval_status,class_id,class_name,student_code,photo_url,created_at,updated_at";
const LEGACY_STUDENT_COLUMNS = "uid,email,display_name,face_descriptor,updated_at";

function isMissingColumnError(status: number, body: string): boolean {
  return status === 400 || body.includes("column") || body.includes("PGRST204");
}

function sanitizeSafePhotoUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Guard against overly huge payloads or unsafe schemes
  if (trimmed.length > 180_000) return null;
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("/")
  ) {
    return trimmed;
  }
  return null;
}

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, {
      allowedRoles: ["teacher", "admin"],
    });

    if (!getSupabaseServerCredentials()) {
      return NextResponse.json(
        { students: [], classes: [], configured: false },
        { status: 200, headers: NO_STORE_PRIVATE_HEADERS }
      );
    }

    const [{ classes }, profilesRes] = await Promise.all([
      fetchServerClasses(),
      serverSupabaseRest(
        `student_profiles?or=(role.eq.student,role.is.null)&select=${SAFE_STUDENT_COLUMNS}&order=created_at.asc.nullslast,uid.asc`
      ),
    ]);

    let finalRes = profilesRes;
    if (!finalRes.ok) {
      const errText = await finalRes.text().catch(() => "");
      if (isMissingColumnError(finalRes.status, errText)) {
        finalRes = await serverSupabaseRest(
          `student_profiles?select=${LEGACY_STUDENT_COLUMNS}&order=updated_at.asc,uid.asc`
        );
      } else {
        throw Object.assign(
          new Error(`Failed to fetch student directory (status ${finalRes.status}).`),
          { status: 502 }
        );
      }
    }

    if (!finalRes.ok) {
      throw Object.assign(
        new Error(`Failed to fetch student directory (status ${finalRes.status}).`),
        { status: 502 }
      );
    }

    const rawRows = (await finalRes.json()) as ServerProfileRow[];
    const classById = new Map(classes.map((c) => [c.id, c]));

    const mappedStudents = (Array.isArray(rawRows) ? rawRows : [])
      .map((row) => mapServerProfileRow(row))
      .filter((profile) => profile.role === "student")
      .map((student) => {
        const matchedClass =
          (student.classId ? classById.get(student.classId) : undefined) ??
          classes.find((c) => c.studentIds.includes(student.uid));

        const resolvedClassId = matchedClass?.id ?? student.classId ?? "";
        const resolvedClassName =
          matchedClass?.name ?? (student.className?.trim() || "Unassigned");

        // Never return 128-D face_descriptor arrays, tokens, or private auth metadata
        return {
          id: student.uid,
          studentCode: student.studentCode?.trim() || null,
          name: student.name.trim() || student.email || "Student",
          email: student.email,
          classId: resolvedClassId,
          className: resolvedClassName,
          photoUrl: sanitizeSafePhotoUrl(student.photoUrl),
          createdAt: String(
            student.createdAt ?? student.updatedAt ?? new Date().toISOString()
          ),
        };
      });

    const numberedStudents: StudentDirectoryItem[] = assignJoinNumbers(
      dedupeById(mappedStudents)
    );

    // Count students per class based on the resolved directory roster
    const countByClassId = new Map<string, number>();
    for (const st of numberedStudents) {
      if (st.classId) {
        countByClassId.set(st.classId, (countByClassId.get(st.classId) ?? 0) + 1);
      }
    }

    const sortedClasses: DirectoryClassOption[] = sortClassesCanonically(
      classes
        .filter((c) => c.isActive !== false)
        .map((c) => ({
          id: c.id,
          name: c.name,
          section: c.section ?? undefined,
          studentCount: countByClassId.get(c.id) ?? 0,
        }))
    );

    return NextResponse.json(
      {
        students: numberedStudents,
        classes: sortedClasses,
      },
      { status: 200, headers: NO_STORE_PRIVATE_HEADERS }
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
            : "Failed to load student directory.",
      },
      { status, headers: NO_STORE_PRIVATE_HEADERS }
    );
  }
}
