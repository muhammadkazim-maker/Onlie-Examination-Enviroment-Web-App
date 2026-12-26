import {
  formatViolationTypeLabel,
  getDefaultNotificationPreferences,
  isEventEnabledForUser,
  isNotificationEventType,
  normalizeNotificationPreferences,
  type AppNotification,
  type NotificationEventType,
  type NotificationPreferences,
  type NotificationRole,
} from "@/lib/notifications";
import { serverSupabaseRest } from "@/lib/server-auth";

const NOTIF_COLUMNS =
  "id,recipient_uid,target_role,target_class_id,event_type,title,body,exam_id,attempt_id,violation_id,student_name,metadata,is_read,created_at";
const MAX_STORED_BROADCAST_READ_IDS = 80;

interface RawNotificationRow {
  id: string;
  recipient_uid: string;
  target_role: string;
  target_class_id: string | null;
  event_type: string;
  title: string;
  body: string;
  exam_id: string | null;
  attempt_id: string | null;
  violation_id: string | null;
  student_name: string | null;
  metadata: Record<string, unknown> | null;
  is_read: boolean;
  created_at: string;
}

interface RawRecipientProfile {
  uid: string;
  role?: string | null;
  class_id?: string | null;
  display_name?: string | null;
  notification_preferences?: Record<string, unknown> | null;
}

export function isSupabaseSchemaMissingError(
  status: number,
  bodyText: string
): boolean {
  const lower = bodyText.toLowerCase();
  return (
    status === 404 ||
    lower.includes("42p01") ||
    lower.includes("42703") ||
    lower.includes("pgrst204") ||
    lower.includes("pgrst205") ||
    lower.includes("does not exist") ||
    lower.includes("could not find the")
  );
}

function mapRawRow(
  row: RawNotificationRow,
  readBroadcastIds: Set<string>
): AppNotification | null {
  if (!row || !row.id || !isNotificationEventType(row.event_type)) {
    return null;
  }
  const role: NotificationRole =
    row.target_role === "admin" ||
    row.target_role === "teacher" ||
    row.target_role === "student"
      ? row.target_role
      : "student";
  const isBroadcast = row.recipient_uid.startsWith("class:");
  const isRead = isBroadcast
    ? readBroadcastIds.has(row.id)
    : Boolean(row.is_read);
  return {
    id: row.id,
    recipientUid: row.recipient_uid,
    targetRole: role,
    targetClassId: row.target_class_id ?? null,
    eventType: row.event_type,
    title: row.title || "HES Examination System",
    body: row.body || "",
    examId: row.exam_id ?? null,
    attemptId: row.attempt_id ?? null,
    violationId: row.violation_id ?? null,
    studentName: row.student_name ?? null,
    metadata:
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? row.metadata
        : {},
    isRead,
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function extractReadBroadcastIds(rawPrefs: unknown): string[] {
  if (!rawPrefs || typeof rawPrefs !== "object" || Array.isArray(rawPrefs)) {
    return [];
  }
  const list = (rawPrefs as Record<string, unknown>)._readBroadcastIds;
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === "string" && x.length > 0);
}

export async function fetchUserNotificationPrefsAndReadIds(
  uid: string,
  role: NotificationRole
): Promise<{
  preferences: NotificationPreferences;
  readBroadcastIds: string[];
  rawPrefsObject: Record<string, unknown>;
  schemaReady: boolean;
}> {
  try {
    const res = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodeURIComponent(uid)}&select=uid,notification_preferences&limit=1`
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      if (isSupabaseSchemaMissingError(res.status, txt)) {
        return {
          preferences: getDefaultNotificationPreferences(role),
          readBroadcastIds: [],
          rawPrefsObject: {},
          schemaReady: false,
        };
      }
      return {
        preferences: getDefaultNotificationPreferences(role),
        readBroadcastIds: [],
        rawPrefsObject: {},
        schemaReady: true,
      };
    }
    const rows = (await res.json()) as RawRecipientProfile[];
    const rawObj =
      rows[0]?.notification_preferences &&
      typeof rows[0].notification_preferences === "object" &&
      !Array.isArray(rows[0].notification_preferences)
        ? rows[0].notification_preferences
        : {};
    return {
      preferences: normalizeNotificationPreferences(rawObj, role),
      readBroadcastIds: extractReadBroadcastIds(rawObj),
      rawPrefsObject: rawObj,
      schemaReady: true,
    };
  } catch {
    return {
      preferences: getDefaultNotificationPreferences(role),
      readBroadcastIds: [],
      rawPrefsObject: {},
      schemaReady: false,
    };
  }
}

export async function saveUserNotificationPreferences(
  uid: string,
  role: NotificationRole,
  nextPrefs: Partial<NotificationPreferences>
): Promise<{
  preferences: NotificationPreferences;
  persisted: boolean;
  schemaReady: boolean;
}> {
  const existing = await fetchUserNotificationPrefsAndReadIds(uid, role);
  const merged = normalizeNotificationPreferences(
    { ...existing.preferences, ...nextPrefs },
    role
  );

  if (!existing.schemaReady) {
    return { preferences: merged, persisted: false, schemaReady: false };
  }

  try {
    const payload = {
      ...existing.rawPrefsObject,
      ...merged,
    };
    const res = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodeURIComponent(uid)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ notification_preferences: payload }),
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return {
        preferences: merged,
        persisted: false,
        schemaReady: !isSupabaseSchemaMissingError(res.status, txt),
      };
    }
    return { preferences: merged, persisted: true, schemaReady: true };
  } catch {
    return { preferences: merged, persisted: false, schemaReady: false };
  }
}

export async function fetchNotificationsForUser(params: {
  uid: string;
  role: NotificationRole;
  classId?: string | null;
  since?: string | null;
  limit?: number;
}): Promise<{
  notifications: AppNotification[];
  unreadCount: number;
  serverTime: string;
  schemaReady: boolean;
}> {
  const serverTime = new Date().toISOString();
  const safeLimit = Math.max(1, Math.min(50, params.limit ?? 25));
  const { preferences, readBroadcastIds } =
    await fetchUserNotificationPrefsAndReadIds(params.uid, params.role);
  const readBroadcastSet = new Set(readBroadcastIds);

  const sinceClause =
    params.since && Number.isFinite(Date.parse(params.since))
      ? `&created_at=gt.${encodeURIComponent(params.since)}`
      : "";

  const recipientFilter =
    params.role === "student" && params.classId
      ? `or=(recipient_uid.eq.${encodeURIComponent(params.uid)},recipient_uid.eq.${encodeURIComponent(`class:${params.classId}`)})`
      : `recipient_uid=eq.${encodeURIComponent(params.uid)}`;

  try {
    const res = await serverSupabaseRest(
      `notifications?${recipientFilter}${sinceClause}&select=${NOTIF_COLUMNS}&order=created_at.desc&limit=${safeLimit}`
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      if (isSupabaseSchemaMissingError(res.status, txt)) {
        return {
          notifications: [],
          unreadCount: 0,
          serverTime,
          schemaReady: false,
        };
      }
      return {
        notifications: [],
        unreadCount: 0,
        serverTime,
        schemaReady: true,
      };
    }
    const rawRows = (await res.json()) as RawNotificationRow[];
    const mapped = (Array.isArray(rawRows) ? rawRows : [])
      .map((row) => mapRawRow(row, readBroadcastSet))
      .filter((n): n is AppNotification => n !== null)
      .filter((n) => isEventEnabledForUser(n.eventType, params.role, preferences));

    const unreadCount = mapped.reduce(
      (acc, item) => acc + (item.isRead ? 0 : 1),
      0
    );

    return {
      notifications: mapped,
      unreadCount,
      serverTime,
      schemaReady: true,
    };
  } catch {
    return {
      notifications: [],
      unreadCount: 0,
      serverTime,
      schemaReady: false,
    };
  }
}

export async function markNotificationsReadForUser(params: {
  uid: string;
  role: NotificationRole;
  classId?: string | null;
  notificationId?: string | null;
  markAll?: boolean;
}): Promise<{ ok: boolean; schemaReady: boolean }> {
  try {
    if (params.markAll) {
      const directRes = await serverSupabaseRest(
        `notifications?recipient_uid=eq.${encodeURIComponent(params.uid)}&is_read=eq.false`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ is_read: true }),
        }
      );
      if (!directRes.ok) {
        const txt = await directRes.text().catch(() => "");
        if (isSupabaseSchemaMissingError(directRes.status, txt)) {
          return { ok: true, schemaReady: false };
        }
      }

      if (params.role === "student" && params.classId) {
        const bcRes = await serverSupabaseRest(
          `notifications?recipient_uid=eq.${encodeURIComponent(`class:${params.classId}`)}&select=id&order=created_at.desc&limit=50`
        );
        if (bcRes.ok) {
          const rows = (await bcRes.json()) as Array<{ id: string }>;
          const ids = (Array.isArray(rows) ? rows : [])
            .map((r) => r.id)
            .filter(Boolean);
          if (ids.length > 0) {
            await appendStudentBroadcastReadIds(params.uid, ids);
          }
        }
      }
      return { ok: true, schemaReady: true };
    }

    if (!params.notificationId) {
      return { ok: true, schemaReady: true };
    }

    const directRes = await serverSupabaseRest(
      `notifications?id=eq.${encodeURIComponent(params.notificationId)}&recipient_uid=eq.${encodeURIComponent(params.uid)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ is_read: true }),
      }
    );
    if (!directRes.ok) {
      const txt = await directRes.text().catch(() => "");
      if (isSupabaseSchemaMissingError(directRes.status, txt)) {
        return { ok: true, schemaReady: false };
      }
    }

    if (params.role === "student" && params.classId) {
      await appendStudentBroadcastReadIds(params.uid, [params.notificationId]);
    }
    return { ok: true, schemaReady: true };
  } catch {
    return { ok: false, schemaReady: false };
  }
}

async function appendStudentBroadcastReadIds(
  uid: string,
  newIds: string[]
): Promise<void> {
  if (newIds.length === 0) return;
  const existing = await fetchUserNotificationPrefsAndReadIds(uid, "student");
  if (!existing.schemaReady) return;
  const mergedSet = new Set([...existing.readBroadcastIds, ...newIds]);
  const capped = Array.from(mergedSet).slice(-MAX_STORED_BROADCAST_READ_IDS);
  const payload = {
    ...existing.rawPrefsObject,
    _readBroadcastIds: capped,
  };
  await serverSupabaseRest(
    `student_profiles?uid=eq.${encodeURIComponent(uid)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ notification_preferences: payload }),
    }
  ).catch(() => {});
}

async function insertNotificationRows(
  rows: Array<{
    recipient_uid: string;
    target_role: NotificationRole;
    target_class_id: string | null;
    event_type: NotificationEventType;
    title: string;
    body: string;
    exam_id: string | null;
    attempt_id: string | null;
    violation_id: string | null;
    student_name: string | null;
    metadata: Record<string, unknown>;
  }>
): Promise<void> {
  if (rows.length === 0) return;
  try {
    const res = await serverSupabaseRest(`notifications`, {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(rows),
    });
    if (!res.ok) {
      await res.text().catch(() => "");
    }
  } catch {
    // Non-blocking best-effort notification insert
  }
}

async function fetchAdminProfiles(): Promise<RawRecipientProfile[]> {
  try {
    const res = await serverSupabaseRest(
      `student_profiles?role=eq.admin&select=uid,role,notification_preferences&limit=30`
    );
    if (!res.ok) {
      const fallback = await serverSupabaseRest(
        `student_profiles?role=eq.admin&select=uid,role&limit=30`
      );
      if (!fallback.ok) return [];
      const rows = (await fallback.json()) as RawRecipientProfile[];
      return Array.isArray(rows) ? rows : [];
    }
    const rows = (await res.json()) as RawRecipientProfile[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function fetchSingleProfile(uid: string): Promise<RawRecipientProfile | null> {
  if (!uid) return null;
  try {
    const res = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodeURIComponent(uid)}&select=uid,role,display_name,notification_preferences&limit=1`
    );
    if (!res.ok) {
      const fallback = await serverSupabaseRest(
        `student_profiles?uid=eq.${encodeURIComponent(uid)}&select=uid,role,display_name&limit=1`
      );
      if (!fallback.ok) return null;
      const rows = (await fallback.json()) as RawRecipientProfile[];
      return Array.isArray(rows) ? rows[0] ?? null : null;
    }
    const rows = (await res.json()) as RawRecipientProfile[];
    return Array.isArray(rows) ? rows[0] ?? null : null;
  } catch {
    return null;
  }
}

async function fetchExamOwnerSummary(examId: string): Promise<{
  id: string;
  title: string;
  ownerUid: string | null;
  durationMinutes: number;
  targetClassIds: string[];
} | null> {
  if (!examId) return null;
  try {
    const res = await serverSupabaseRest(
      `exams?id=eq.${encodeURIComponent(examId)}&select=id,title,created_by,duration_minutes,target_class_ids&limit=1`
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{
      id: string;
      title?: string | null;
      created_by?: string | null;
      duration_minutes?: number | null;
      target_class_ids?: string[] | null;
    }>;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return null;
    return {
      id: row.id,
      title: row.title || "Untitled Exam",
      ownerUid: row.created_by ?? null,
      durationMinutes: Number(row.duration_minutes) || 0,
      targetClassIds: Array.isArray(row.target_class_ids)
        ? row.target_class_ids.filter((x): x is string => typeof x === "string" && x.length > 0)
        : [],
    };
  } catch {
    return null;
  }
}

function resolveEnabledRecipients(
  ownerProfile: RawRecipientProfile | null,
  adminProfiles: RawRecipientProfile[],
  eventType: NotificationEventType
): Array<{ uid: string; role: NotificationRole }> {
  const seen = new Set<string>();
  const recipients: Array<{ uid: string; role: NotificationRole }> = [];

  if (ownerProfile && ownerProfile.uid) {
    const ownerRole: NotificationRole =
      ownerProfile.role === "admin" ? "admin" : "teacher";
    const prefs = normalizeNotificationPreferences(
      ownerProfile.notification_preferences,
      ownerRole
    );
    if (isEventEnabledForUser(eventType, ownerRole, prefs)) {
      seen.add(ownerProfile.uid);
      recipients.push({ uid: ownerProfile.uid, role: ownerRole });
    }
  }

  for (const admin of adminProfiles) {
    if (!admin.uid || seen.has(admin.uid)) continue;
    const prefs = normalizeNotificationPreferences(
      admin.notification_preferences,
      "admin"
    );
    if (isEventEnabledForUser(eventType, "admin", prefs)) {
      seen.add(admin.uid);
      recipients.push({ uid: admin.uid, role: "admin" });
    }
  }

  return recipients;
}

export async function dispatchExamStartedNotifications(params: {
  examId: string;
  attemptId?: string | null;
  studentName: string;
}): Promise<void> {
  try {
    const exam = await fetchExamOwnerSummary(params.examId);
    if (!exam) return;
    const [ownerProfile, adminProfiles] = await Promise.all([
      exam.ownerUid ? fetchSingleProfile(exam.ownerUid) : Promise.resolve(null),
      fetchAdminProfiles(),
    ]);
    const recipients = resolveEnabledRecipients(
      ownerProfile,
      adminProfiles,
      "exam_started"
    );
    if (recipients.length === 0) return;

    const cleanStudent = params.studentName.trim() || "A student";
    const title = `Exam Started: ${exam.title}`;
    const body = `${cleanStudent} has started "${exam.title}".`;

    await insertNotificationRows(
      recipients.map((r) => ({
        recipient_uid: r.uid,
        target_role: r.role,
        target_class_id: null,
        event_type: "exam_started",
        title,
        body,
        exam_id: exam.id,
        attempt_id: params.attemptId ?? null,
        violation_id: null,
        student_name: cleanStudent,
        metadata: { examTitle: exam.title },
      }))
    );
  } catch {
    // Non-blocking
  }
}

export async function dispatchViolationNotifications(params: {
  examId: string;
  attemptId?: string | null;
  violationId?: string | null;
  studentName: string;
  violationType: string;
  strikeNumber?: number | null;
  description?: string | null;
}): Promise<void> {
  try {
    const exam = await fetchExamOwnerSummary(params.examId);
    if (!exam) return;
    const [ownerProfile, adminProfiles] = await Promise.all([
      exam.ownerUid ? fetchSingleProfile(exam.ownerUid) : Promise.resolve(null),
      fetchAdminProfiles(),
    ]);
    const recipients = resolveEnabledRecipients(
      ownerProfile,
      adminProfiles,
      "violation_detected"
    );
    if (recipients.length === 0) return;

    const cleanStudent = params.studentName.trim() || "A student";
    const label = formatViolationTypeLabel(params.violationType);
    const strikeText =
      typeof params.strikeNumber === "number" && params.strikeNumber > 0
        ? ` (Strike ${Math.min(3, Math.round(params.strikeNumber))}/3)`
        : "";
    const title = `Proctoring Violation: ${label}${strikeText}`;
    const body = `${cleanStudent} triggered ${label}${strikeText} in "${exam.title}".`;

    await insertNotificationRows(
      recipients.map((r) => ({
        recipient_uid: r.uid,
        target_role: r.role,
        target_class_id: null,
        event_type: "violation_detected",
        title,
        body,
        exam_id: exam.id,
        attempt_id: params.attemptId ?? null,
        violation_id: params.violationId ?? null,
        student_name: cleanStudent,
        metadata: {
          examTitle: exam.title,
          violationType: params.violationType,
          strikeNumber: params.strikeNumber ?? null,
        },
      }))
    );
  } catch {
    // Non-blocking
  }
}

export async function dispatchExamCompletedNotifications(params: {
  examId: string;
  attemptId?: string | null;
  studentName: string;
  obtainedMarks?: number | null;
  totalMarks?: number | null;
  percentage?: number | null;
  awaitingGrading?: boolean;
}): Promise<void> {
  try {
    const exam = await fetchExamOwnerSummary(params.examId);
    if (!exam) return;
    const [ownerProfile, adminProfiles] = await Promise.all([
      exam.ownerUid ? fetchSingleProfile(exam.ownerUid) : Promise.resolve(null),
      fetchAdminProfiles(),
    ]);
    const recipients = resolveEnabledRecipients(
      ownerProfile,
      adminProfiles,
      "exam_completed"
    );
    if (recipients.length === 0) return;

    const cleanStudent = params.studentName.trim() || "A student";
    const hasScore =
      !params.awaitingGrading &&
      typeof params.obtainedMarks === "number" &&
      typeof params.totalMarks === "number" &&
      params.totalMarks > 0;
    const scoreSummary = hasScore
      ? `Score: ${params.obtainedMarks}/${params.totalMarks}${
          typeof params.percentage === "number"
            ? ` (${Math.round(params.percentage)}%)`
            : ""
        }`
      : "Awaiting Grading";
    const title = `Exam Submitted: ${exam.title}`;
    const body = `${cleanStudent} completed "${exam.title}" — ${scoreSummary}.`;

    await insertNotificationRows(
      recipients.map((r) => ({
        recipient_uid: r.uid,
        target_role: r.role,
        target_class_id: null,
        event_type: "exam_completed",
        title,
        body,
        exam_id: exam.id,
        attempt_id: params.attemptId ?? null,
        violation_id: null,
        student_name: cleanStudent,
        metadata: {
          examTitle: exam.title,
          obtainedMarks: params.obtainedMarks ?? null,
          totalMarks: params.totalMarks ?? null,
          percentage: params.percentage ?? null,
          awaitingGrading: Boolean(params.awaitingGrading),
        },
      }))
    );
  } catch {
    // Non-blocking
  }
}

export async function dispatchExamPublishedNotifications(params: {
  examId: string;
  examTitle?: string | null;
  durationMinutes?: number | null;
  publisherName?: string | null;
  publisherRole?: NotificationRole;
  targetClassIds?: string[] | null;
  targetClassNames?: string[] | null;
}): Promise<void> {
  try {
    const exam = await fetchExamOwnerSummary(params.examId);
    const titleText = (params.examTitle || exam?.title || "New Exam").trim();
    const durationMin = params.durationMinutes ?? exam?.durationMinutes ?? 0;
    const classIds =
      params.targetClassIds && params.targetClassIds.length > 0
        ? params.targetClassIds
        : exam?.targetClassIds ?? [];
    const classNames = Array.isArray(params.targetClassNames)
      ? params.targetClassNames
      : [];

    const rows: Array<{
      recipient_uid: string;
      target_role: NotificationRole;
      target_class_id: string | null;
      event_type: NotificationEventType;
      title: string;
      body: string;
      exam_id: string | null;
      attempt_id: string | null;
      violation_id: string | null;
      student_name: string | null;
      metadata: Record<string, unknown>;
    }> = [];

    // 1. Notify Admins when a teacher publishes a new exam
    if (params.publisherRole !== "admin") {
      const admins = await fetchAdminProfiles();
      const teacherName = (params.publisherName || "A teacher").trim();
      const classLabel =
        classNames.length > 0 ? ` for ${classNames.join(", ")}` : "";
      for (const admin of admins) {
        if (!admin.uid) continue;
        const prefs = normalizeNotificationPreferences(
          admin.notification_preferences,
          "admin"
        );
        if (!isEventEnabledForUser("exam_published", "admin", prefs)) {
          continue;
        }
        rows.push({
          recipient_uid: admin.uid,
          target_role: "admin",
          target_class_id: null,
          event_type: "exam_published",
          title: `New Exam Published: ${titleText}`,
          body: `${teacherName} published "${titleText}"${classLabel}.`,
          exam_id: params.examId,
          attempt_id: null,
          violation_id: null,
          student_name: null,
          metadata: {
            examTitle: titleText,
            publisherName: teacherName,
            targetClassNames: classNames,
          },
        });
      }
    }

    // 2. Single class-scoped broadcast row per target class for Students (ZERO per-student fan-out!)
    const uniqueClassIds = Array.from(
      new Set(classIds.filter((id) => typeof id === "string" && id.trim().length > 0))
    );
    const durationSuffix = durationMin > 0 ? ` (${durationMin} min)` : "";
    for (let i = 0; i < uniqueClassIds.length; i += 1) {
      const classId = uniqueClassIds[i]!;
      const className = classNames[i] ?? null;
      rows.push({
        recipient_uid: `class:${classId}`,
        target_role: "student",
        target_class_id: classId,
        event_type: "exam_published",
        title: `New Exam Published: ${titleText}`,
        body: `A new exam "${titleText}"${durationSuffix} has been published for your class. Open Exams to view details.`,
        exam_id: params.examId,
        attempt_id: null,
        violation_id: null,
        student_name: null,
        metadata: {
          examTitle: titleText,
          durationMinutes: durationMin,
          className,
        },
      });
    }

    await insertNotificationRows(rows);
  } catch {
    // Non-blocking
  }
}
