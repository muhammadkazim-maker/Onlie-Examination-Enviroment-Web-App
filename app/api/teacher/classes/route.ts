import { NextResponse } from "next/server";
import {
  fetchServerClasses,
  getSupabaseServerCredentials,
  requireAuthorizedProfile,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
};

/** Canonical HES grade ordering requested for teacher & admin selectors. */
const HES_CLASS_ORDER = [
  "grade 6th",
  "grade 7th",
  "pre 9th",
  "9th a",
  "9th b",
  "10th",
  "11th",
  "12th",
] as const;

function getClassSortRank(name: string): number {
  const norm = name.toLowerCase().replace(/\s+/g, " ").trim();
  const exactIdx = HES_CLASS_ORDER.indexOf(norm as (typeof HES_CLASS_ORDER)[number]);
  if (exactIdx >= 0) return exactIdx;
  const fuzzyIdx = HES_CLASS_ORDER.findIndex(
    (label) => norm === label || norm.startsWith(label) || norm.includes(label)
  );
  return fuzzyIdx >= 0 ? fuzzyIdx : HES_CLASS_ORDER.length + 100;
}

export async function GET(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["teacher", "admin"],
    });

    if (!getSupabaseServerCredentials()) {
      return NextResponse.json(
        { classes: [], configured: false, schemaMissing: true },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const { classes, schemaMissing } = await fetchServerClasses();
    const activeClasses = classes.filter((c) => c.isActive !== false);
    const authorizedSet = new Set(profile.authorizedClassIds ?? []);

    const enriched = activeClasses.map((cls) => {
      const isAssigned =
        profile.role === "admin"
          ? false
          : authorizedSet.has(cls.id) ||
            cls.teacherId === profile.uid ||
            Boolean(cls.teacherIds?.includes(profile.uid));

      return {
        id: cls.id,
        name: cls.name,
        section: cls.section ?? "",
        academicYear: cls.academicYear ?? "",
        colorTone: cls.colorTone ?? "indigo",
        teacherId: cls.teacherId,
        teacherIds: cls.teacherIds ?? [],
        subjectIds: cls.subjectIds ?? [],
        studentIds: cls.studentIds ?? [],
        studentCount: (cls.studentIds ?? []).length,
        isActive: cls.isActive !== false,
        isAssigned,
        createdAt: cls.createdAt,
        updatedAt: cls.updatedAt,
      };
    });

    // Never lock out teachers with an empty list: return ALL active HES classes,
    // sorting assigned classes first and keeping canonical HES grade order inside each group.
    enriched.sort((a, b) => {
      if (a.isAssigned !== b.isAssigned) {
        return a.isAssigned ? -1 : 1;
      }
      const rankA = getClassSortRank(a.name);
      const rankB = getClassSortRank(b.name);
      if (rankA !== rankB) return rankA - rankB;
      return a.name.localeCompare(b.name);
    });

    return NextResponse.json(
      {
        classes: enriched,
        configured: true,
        schemaMissing,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    const status =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 502;
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to load active school classes.",
      },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
