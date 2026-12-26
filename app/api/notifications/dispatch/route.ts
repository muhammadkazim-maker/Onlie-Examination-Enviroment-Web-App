import { NextResponse } from "next/server";
import {
  isNotificationEventType,
  type NotificationRole,
} from "@/lib/notifications";
import { fetchServerProfile, verifyBearerRequest } from "@/lib/server-auth";
import {
  dispatchExamCompletedNotifications,
  dispatchExamPublishedNotifications,
  dispatchExamStartedNotifications,
  dispatchViolationNotifications,
} from "@/lib/server-notifications";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const identity = await verifyBearerRequest(req);
    const profile = await fetchServerProfile(identity.uid, {
      includeBiometrics: false,
      includePhoto: false,
    });
    if (!profile) {
      return NextResponse.json(
        { error: "Account profile not found." },
        { status: 403 }
      );
    }

    const role: NotificationRole =
      profile.role === "admin" || profile.role === "teacher"
        ? profile.role
        : "student";

    const body = (await req.json().catch(() => ({}))) as {
      eventType?: string;
      examId?: string;
      examTitle?: string;
      durationMinutes?: number;
      attemptId?: string;
      violationId?: string;
      violationType?: string;
      strikeNumber?: number;
      description?: string;
      obtainedMarks?: number;
      totalMarks?: number;
      percentage?: number;
      awaitingGrading?: boolean;
      targetClassIds?: string[];
      targetClassNames?: string[];
    };

    if (!isNotificationEventType(body.eventType) || !body.examId) {
      return NextResponse.json(
        { error: "Invalid notification event payload." },
        { status: 400 }
      );
    }

    const safeName = profile.name || identity.displayName || "Student";

    if (body.eventType === "exam_started") {
      await dispatchExamStartedNotifications({
        examId: body.examId,
        attemptId: body.attemptId ?? null,
        studentName: safeName,
      });
    } else if (body.eventType === "violation_detected") {
      await dispatchViolationNotifications({
        examId: body.examId,
        attemptId: body.attemptId ?? null,
        violationId: body.violationId ?? null,
        studentName: safeName,
        violationType: body.violationType || "proctoring_violation",
        strikeNumber:
          typeof body.strikeNumber === "number" ? body.strikeNumber : null,
        description: body.description ?? null,
      });
    } else if (body.eventType === "exam_completed") {
      await dispatchExamCompletedNotifications({
        examId: body.examId,
        attemptId: body.attemptId ?? null,
        studentName: safeName,
        obtainedMarks:
          typeof body.obtainedMarks === "number" ? body.obtainedMarks : null,
        totalMarks:
          typeof body.totalMarks === "number" ? body.totalMarks : null,
        percentage:
          typeof body.percentage === "number" ? body.percentage : null,
        awaitingGrading: Boolean(body.awaitingGrading),
      });
    } else if (body.eventType === "exam_published") {
      if (role !== "teacher" && role !== "admin") {
        return NextResponse.json(
          { error: "Only teachers or admins can publish exam notifications." },
          { status: 403 }
        );
      }
      await dispatchExamPublishedNotifications({
        examId: body.examId,
        examTitle: body.examTitle ?? null,
        durationMinutes:
          typeof body.durationMinutes === "number"
            ? body.durationMinutes
            : null,
        publisherName: safeName,
        publisherRole: role,
        targetClassIds: Array.isArray(body.targetClassIds)
          ? body.targetClassIds
          : null,
        targetClassNames: Array.isArray(body.targetClassNames)
          ? body.targetClassNames
          : null,
      });
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status === 401 || status === 403) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status }
      );
    }
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}
