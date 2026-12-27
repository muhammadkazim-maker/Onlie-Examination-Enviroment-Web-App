export type ReminderIssueKind =
  | "head_turn_moderate"
  | "edge_clip"
  | "low_light"
  | "dark_identity";

export type ReminderStage =
  | "NORMAL"
  | "BLUR_MODAL"
  | "TOP_BANNER_GRACE"
  | "ESCALATED_BLUR_MODAL";

export const REMINDER_CONFIRM_MIN_TICKS = 3;
export const REMINDER_CONFIRM_MIN_MS = 450;
export const REMINDER_HEAD_TURN_CONFIRM_MIN_TICKS = 4;
export const REMINDER_HEAD_TURN_CONFIRM_MIN_MS = 1200;
export const REMINDER_MODAL_AUTO_DISMISS_MS = 1000;
export const REMINDER_BANNER_CLEAR_MS = 1000;
export const REMINDER_ESCALATION_MS = 300_000; // 5 full minutes (5 * 60 * 1000 ms)
export const REMINDER_VIOLATION_ESCALATION_MS = REMINDER_ESCALATION_MS;
export const REMINDER_REBLUR_COOLDOWN_MS = 300_000; // Global 5-minute re-blur cooldown after clicking OK

export const REMINDER_MODAL_MESSAGES: Record<ReminderIssueKind, string> = {
  head_turn_moderate:
    "Please bring your face inside the camera and look straight at the camera.",
  edge_clip:
    "Please keep your face in the center of the camera.",
  low_light:
    "Please keep your face in the light so we can see your face clearly and so you do not receive wrong violations.",
  dark_identity:
    "Please keep your face in the light so we can see your face clearly and so you do not receive wrong violations.",
};

export const REMINDER_BANNER_MESSAGES: Record<ReminderIssueKind, string> = {
  head_turn_moderate:
    "Reminder Not Fulfilled: Please look straight at the camera.",
  edge_clip:
    "Reminder Not Fulfilled: Please keep your face in the center of the camera.",
  low_light:
    "Reminder Not Fulfilled: Please keep your face in clear light so we can see you clearly.",
  dark_identity:
    "Reminder Not Fulfilled: Please keep your face in clear light so we can see you clearly.",
};

export const REMINDER_ESCALATION_TITLE = "Unfulfilled Reminder Violation";
export const REMINDER_ESCALATION_MESSAGE =
  "Condition Not Followed: You have continuously ignored the exam camera/lighting reminder for 5 full minutes. A violation strike has been recorded.";

export const REMINDER_STAGE1_TITLE = "Camera Alignment & Lighting Reminder";
export const REMINDER_PAUSED_BADGE_TEXT =
  "No violation is being counted while this reminder is open. Fix the issue or click OK to return to your exam.";

export type UnfulfilledReminderViolationKind = "lighting" | "head_turn" | "edge_clip";

export interface UnfulfilledReminderViolationPayload {
  kind: UnfulfilledReminderViolationKind;
  category: "identity_mismatch" | "head_pose" | "face_out_of_frame";
  reason: string;
  issues: ReminderIssueKind[];
}

export interface ReminderStateMachineState {
  stage: ReminderStage;
  activeIssues: ReminderIssueKind[];
  pendingIssues: ReminderIssueKind[];
  pendingTicks: number;
  pendingSincePerfMs: number | null;
  issuePendingTicks: Partial<Record<ReminderIssueKind, number>>;
  issuePendingSincePerfMs: Partial<Record<ReminderIssueKind, number>>;
  stableGoodSincePerfMs: number | null;
  graceStartedPerfMs: number | null;
  blurCooldownUntilPerfMs: number | null;
}

export interface ReminderTickInput {
  activeIssues: ReminderIssueKind[];
  frameReady: boolean;
  nowPerfMs: number;
  violationOverlayOpen?: boolean;
  confirmMinTicks?: number;
  confirmMinMs?: number;
  headTurnConfirmMinTicks?: number;
  headTurnConfirmMinMs?: number;
  modalAutoDismissMs?: number;
  bannerClearMs?: number;
  escalationMs?: number;
  reblurCooldownMs?: number;
}

export interface ReminderTickResult {
  nextState: ReminderStateMachineState;
  stage: ReminderStage;
  isBlockingBlurActive: boolean;
  isViolationCountingPaused: boolean;
  activeIssues: ReminderIssueKind[];
  title: string;
  message: string;
  bannerMessage: string;
  graceElapsedMs: number;
  escalationRemainingMs: number;
  countdownLabel: string;
  isReblurCooldownActive: boolean;
  shouldTriggerViolation: boolean;
  violationPayload: UnfulfilledReminderViolationPayload | null;
}

export function formatReminderCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function getUnfulfilledViolationPayload(
  issues: readonly ReminderIssueKind[]
): UnfulfilledReminderViolationPayload {
  const unique = dedupeIssues(issues);
  if (unique.includes("head_turn_moderate")) {
    return {
      kind: "head_turn",
      category: "head_pose",
      reason:
        "Unfulfilled Head Alignment Reminder (5 min): Student continued looking away for 5 continuous minutes despite reminder.",
      issues: unique,
    };
  }
  if (unique.includes("edge_clip")) {
    return {
      kind: "edge_clip",
      category: "face_out_of_frame",
      reason:
        "Unfulfilled Camera Centering Reminder (5 min): Face remained touching/clipped at camera frame edge for 5 continuous minutes despite reminder.",
      issues: unique,
    };
  }
  return {
    kind: "lighting",
    category: "identity_mismatch",
    reason:
      "Unfulfilled Lighting Reminder (5 min): Face remained unclear in poor lighting for 5 continuous minutes despite reminder.",
    issues: unique,
  };
}

function dedupeIssues(issues: readonly ReminderIssueKind[]): ReminderIssueKind[] {
  const seen = new Set<ReminderIssueKind>();
  const out: ReminderIssueKind[] = [];
  const order: ReminderIssueKind[] = [
    "head_turn_moderate",
    "edge_clip",
    "dark_identity",
    "low_light",
  ];
  for (const kind of order) {
    if (issues.includes(kind) && !seen.has(kind)) {
      seen.add(kind);
      out.push(kind);
    }
  }
  return out;
}

export function formatReminderModalMessage(
  issues: readonly ReminderIssueKind[],
  isEscalated: boolean
): string {
  if (isEscalated) return REMINDER_ESCALATION_MESSAGE;
  const unique = dedupeIssues(issues);
  if (unique.length === 0) {
    return REMINDER_MODAL_MESSAGES.edge_clip;
  }
  if (unique.length === 1) {
    return REMINDER_MODAL_MESSAGES[unique[0]!];
  }
  const hasTurn = unique.includes("head_turn_moderate");
  const hasEdge = unique.includes("edge_clip");
  const hasDarkId = unique.includes("dark_identity");
  const hasLowLight = unique.includes("low_light");

  const parts: string[] = [];
  if (hasTurn) parts.push(REMINDER_MODAL_MESSAGES.head_turn_moderate);
  if (hasEdge) parts.push(REMINDER_MODAL_MESSAGES.edge_clip);
  if (hasDarkId) {
    parts.push(REMINDER_MODAL_MESSAGES.dark_identity);
  } else if (hasLowLight) {
    parts.push(REMINDER_MODAL_MESSAGES.low_light);
  }
  return parts.join(" ");
}

export function formatReminderBannerMessage(
  issues: readonly ReminderIssueKind[]
): string {
  const unique = dedupeIssues(issues);
  if (unique.length === 0) return "";
  if (unique.length === 1) {
    return REMINDER_BANNER_MESSAGES[unique[0]!];
  }
  const hasTurn = unique.includes("head_turn_moderate");
  const hasEdge = unique.includes("edge_clip");
  const hasLighting =
    unique.includes("dark_identity") || unique.includes("low_light");

  if (hasTurn && hasEdge && hasLighting) {
    return "Reminder Not Fulfilled: Please look straight at the camera, keep your face in the center, and keep your face in clear light.";
  }
  if (hasTurn && hasEdge) {
    return "Reminder Not Fulfilled: Please look straight at the camera and keep your face in the center of the camera.";
  }
  if (hasTurn && hasLighting) {
    return "Reminder Not Fulfilled: Please look straight at the camera and keep your face in clear light.";
  }
  if (hasEdge && hasLighting) {
    return "Reminder Not Fulfilled: Please keep your face in the center of the camera and in clear light.";
  }
  return REMINDER_BANNER_MESSAGES[unique[0]!];
}

export function createReminderStateMachine(
  blurCooldownUntilPerfMs: number | null = null
): ReminderStateMachineState {
  return {
    stage: "NORMAL",
    activeIssues: [],
    pendingIssues: [],
    pendingTicks: 0,
    pendingSincePerfMs: null,
    issuePendingTicks: {},
    issuePendingSincePerfMs: {},
    stableGoodSincePerfMs: null,
    graceStartedPerfMs: null,
    blurCooldownUntilPerfMs,
  };
}

function buildResult(
  state: ReminderStateMachineState,
  nowPerfMs: number,
  escalationMs: number,
  violationPayload: UnfulfilledReminderViolationPayload | null = null
): ReminderTickResult {
  const isBlockingBlurActive =
    state.stage === "BLUR_MODAL" || state.stage === "ESCALATED_BLUR_MODAL";
  const isEscalated = state.stage === "ESCALATED_BLUR_MODAL";
  const graceElapsedMs =
    state.stage === "TOP_BANNER_GRACE" && state.graceStartedPerfMs !== null
      ? Math.max(0, Math.round(nowPerfMs - state.graceStartedPerfMs))
      : 0;
  const escalationRemainingMs =
    state.stage === "TOP_BANNER_GRACE"
      ? Math.max(0, escalationMs - graceElapsedMs)
      : 0;
  const isReblurCooldownActive =
    state.blurCooldownUntilPerfMs !== null &&
    nowPerfMs < state.blurCooldownUntilPerfMs;

  return {
    nextState: state,
    stage: state.stage,
    isBlockingBlurActive,
    isViolationCountingPaused: isBlockingBlurActive,
    activeIssues: state.activeIssues,
    title: isEscalated ? REMINDER_ESCALATION_TITLE : REMINDER_STAGE1_TITLE,
    message:
      state.stage === "NORMAL"
        ? ""
        : formatReminderModalMessage(state.activeIssues, isEscalated),
    bannerMessage:
      state.stage === "TOP_BANNER_GRACE"
        ? formatReminderBannerMessage(state.activeIssues)
        : "",
    graceElapsedMs,
    escalationRemainingMs,
    countdownLabel:
      state.stage === "TOP_BANNER_GRACE"
        ? formatReminderCountdown(escalationRemainingMs)
        : "",
    isReblurCooldownActive,
    shouldTriggerViolation: violationPayload !== null,
    violationPayload,
  };
}

/**
 * Pure, deterministic 3-stage Reminder State Machine:
 * - Never triggers on unready frames or 1–2 frame camera flickers.
 * - Edge-clip & unreadable-lighting issues confirm at >=3 ticks & >=450ms.
 * - Moderate head-turn issues confirm only when sustained >=4 ticks & >=1,350ms (filters reading glances).
 * - Stage 1 (`BLUR_MODAL`): Blurs & locks exam, pauses violation counting, auto-dismisses after ~1000ms steady fix.
 * - Global 5-Minute Re-Blur Cooldown (`300,000ms`): Clicking "Okay" sets `blurCooldownUntilPerfMs = now + 300,000`.
 *   Any issue that persists OR briefly clears and recurs within those 5 minutes opens ONLY Stage 2 (`TOP_BANNER_GRACE`,
 *   lightweight unblurred top strip) — never spams Blur Modals.
 * - Stage 3 (`ESCALATED_BLUR_MODAL`): Re-opens blocking blur modal ONLY IF continuously uncorrected for 5 full minutes (`300,000ms`).
 */
export function evaluateReminderTick(
  state: ReminderStateMachineState,
  input: ReminderTickInput
): ReminderTickResult {
  const confirmMinTicks = input.confirmMinTicks ?? REMINDER_CONFIRM_MIN_TICKS;
  const confirmMinMs = input.confirmMinMs ?? REMINDER_CONFIRM_MIN_MS;
  const headTurnConfirmMinTicks =
    input.headTurnConfirmMinTicks ?? REMINDER_HEAD_TURN_CONFIRM_MIN_TICKS;
  const headTurnConfirmMinMs =
    input.headTurnConfirmMinMs ?? REMINDER_HEAD_TURN_CONFIRM_MIN_MS;
  const modalAutoDismissMs =
    input.modalAutoDismissMs ?? REMINDER_MODAL_AUTO_DISMISS_MS;
  const bannerClearMs = input.bannerClearMs ?? REMINDER_BANNER_CLEAR_MS;
  const escalationMs = input.escalationMs ?? REMINDER_ESCALATION_MS;

  if (!input.frameReady) {
    return buildResult(state, input.nowPerfMs, escalationMs);
  }

  // Preserve active global 5-minute blur cooldown across resets
  const activeCooldownUntil =
    state.blurCooldownUntilPerfMs !== null &&
    input.nowPerfMs < state.blurCooldownUntilPerfMs
      ? state.blurCooldownUntilPerfMs
      : null;

  // If a real violation overlay is currently open, clear/reset reminder modal cleanly (keeping blur cooldown)
  if (input.violationOverlayOpen) {
    return buildResult(
      createReminderStateMachine(activeCooldownUntil),
      input.nowPerfMs,
      escalationMs
    );
  }

  const issues = dedupeIssues(input.activeIssues);
  const hasIssues = issues.length > 0;

  if (state.stage === "NORMAL") {
    if (!hasIssues) {
      return buildResult(
        createReminderStateMachine(activeCooldownUntil),
        input.nowPerfMs,
        escalationMs
      );
    }

    const nextIssueTicks: Partial<Record<ReminderIssueKind, number>> = {};
    const nextIssueSince: Partial<Record<ReminderIssueKind, number>> = {};
    const confirmedIssues: ReminderIssueKind[] = [];

    for (const kind of issues) {
      const prevTicks = state.issuePendingTicks[kind] ?? 0;
      const prevSince = state.issuePendingSincePerfMs[kind];
      const ticks = prevTicks + 1;
      const since = prevSince !== undefined ? prevSince : input.nowPerfMs;
      nextIssueTicks[kind] = ticks;
      nextIssueSince[kind] = since;

      const reqTicks =
        kind === "head_turn_moderate" ? headTurnConfirmMinTicks : confirmMinTicks;
      const reqMs =
        kind === "head_turn_moderate" ? headTurnConfirmMinMs : confirmMinMs;
      const elapsed = Math.max(0, input.nowPerfMs - since);

      if (ticks >= reqTicks && elapsed >= reqMs) {
        confirmedIssues.push(kind);
      }
    }

    if (confirmedIssues.length > 0) {
      // Global 5-minute blur cooldown active: open ONLY unblurred Stage 2 top banner (never re-blur early!)
      if (activeCooldownUntil !== null) {
        const next: ReminderStateMachineState = {
          stage: "TOP_BANNER_GRACE",
          activeIssues: confirmedIssues,
          pendingIssues: [],
          pendingTicks: 0,
          pendingSincePerfMs: null,
          issuePendingTicks: {},
          issuePendingSincePerfMs: {},
          stableGoodSincePerfMs: null,
          graceStartedPerfMs: input.nowPerfMs,
          blurCooldownUntilPerfMs: activeCooldownUntil,
        };
        return buildResult(next, input.nowPerfMs, escalationMs);
      }

      // No active blur cooldown -> Stage 1 Blocking Blur Modal
      const next: ReminderStateMachineState = {
        stage: "BLUR_MODAL",
        activeIssues: confirmedIssues,
        pendingIssues: [],
        pendingTicks: 0,
        pendingSincePerfMs: null,
        issuePendingTicks: {},
        issuePendingSincePerfMs: {},
        stableGoodSincePerfMs: null,
        graceStartedPerfMs: null,
        blurCooldownUntilPerfMs: null,
      };
      return buildResult(next, input.nowPerfMs, escalationMs);
    }

    const earliestSince = Math.min(...Object.values(nextIssueSince));
    const maxTicks = Math.max(...Object.values(nextIssueTicks));
    return buildResult(
      {
        ...state,
        pendingIssues: issues,
        pendingTicks: maxTicks,
        pendingSincePerfMs: Number.isFinite(earliestSince)
          ? earliestSince
          : input.nowPerfMs,
        issuePendingTicks: nextIssueTicks,
        issuePendingSincePerfMs: nextIssueSince,
        stableGoodSincePerfMs: null,
        blurCooldownUntilPerfMs: activeCooldownUntil,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  if (state.stage === "BLUR_MODAL" || state.stage === "ESCALATED_BLUR_MODAL") {
    if (hasIssues) {
      return buildResult(
        {
          ...state,
          activeIssues: issues,
          stableGoodSincePerfMs: null,
          blurCooldownUntilPerfMs: activeCooldownUntil,
        },
        input.nowPerfMs,
        escalationMs
      );
    }

    // Student appears corrected -> auto-dismiss cleanly once steady for ~1000ms
    const stableGoodSincePerfMs =
      state.stableGoodSincePerfMs !== null
        ? state.stableGoodSincePerfMs
        : input.nowPerfMs;
    if (input.nowPerfMs - stableGoodSincePerfMs >= modalAutoDismissMs) {
      return buildResult(
        createReminderStateMachine(activeCooldownUntil),
        input.nowPerfMs,
        escalationMs
      );
    }
    return buildResult(
      {
        ...state,
        stableGoodSincePerfMs,
        blurCooldownUntilPerfMs: activeCooldownUntil,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  // Stage 2: TOP_BANNER_GRACE (after clicking Okay OR recurring within 5-minute blur cooldown)
  if (!hasIssues) {
    const stableGoodSincePerfMs =
      state.stableGoodSincePerfMs !== null
        ? state.stableGoodSincePerfMs
        : input.nowPerfMs;
    if (input.nowPerfMs - stableGoodSincePerfMs >= bannerClearMs) {
      // Return to NORMAL while PRESERVING global 5-minute blur cooldown so brief flickers cannot spam blur
      return buildResult(
        createReminderStateMachine(activeCooldownUntil),
        input.nowPerfMs,
        escalationMs
      );
    }
    return buildResult(
      {
        ...state,
        stableGoodSincePerfMs,
        blurCooldownUntilPerfMs: activeCooldownUntil,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  // Still uncorrected in TOP_BANNER_GRACE -> fire STRICT VIOLATION after 5 full continuous minutes (300,000ms),
  // keep compact Top Reminder Box open (no popup blur loop), and restart the single shared 5-minute timer cleanly.
  const graceStartedPerfMs =
    state.graceStartedPerfMs !== null ? state.graceStartedPerfMs : input.nowPerfMs;
  const graceElapsed = Math.max(0, input.nowPerfMs - graceStartedPerfMs);

  if (graceElapsed >= escalationMs) {
    const payload = getUnfulfilledViolationPayload(issues);
    const restartedCooldown =
      activeCooldownUntil !== null && activeCooldownUntil > input.nowPerfMs + escalationMs
        ? activeCooldownUntil
        : input.nowPerfMs + escalationMs;
    return buildResult(
      {
        stage: "TOP_BANNER_GRACE",
        activeIssues: issues,
        pendingIssues: [],
        pendingTicks: 0,
        pendingSincePerfMs: null,
        issuePendingTicks: {},
        issuePendingSincePerfMs: {},
        stableGoodSincePerfMs: null,
        graceStartedPerfMs: input.nowPerfMs,
        blurCooldownUntilPerfMs: restartedCooldown,
      },
      input.nowPerfMs,
      escalationMs,
      payload
    );
  }

  return buildResult(
    {
      ...state,
      activeIssues: issues,
      stableGoodSincePerfMs: null,
      graceStartedPerfMs,
      blurCooldownUntilPerfMs: activeCooldownUntil,
    },
    input.nowPerfMs,
    escalationMs
  );
}

/**
 * Student clicked "Okay" on Stage 1 (BLUR_MODAL) or Stage 3 (ESCALATED_BLUR_MODAL):
 * - Immediately removes the blocking exam blur and starts a global 5-minute (300,000ms) re-blur cooldown.
 * - If no active issues remain (already fixed), returns to NORMAL while preserving the 5-minute blur cooldown.
 * - If still misaligned/poorly lit, enters TOP_BANNER_GRACE with a fresh 5-minute (300,000ms) continuous timer.
 */
export function acknowledgeReminderOkay(
  state: ReminderStateMachineState,
  nowPerfMs: number,
  currentIssues?: ReminderIssueKind[],
  escalationMs = REMINDER_ESCALATION_MS,
  reblurCooldownMs = REMINDER_REBLUR_COOLDOWN_MS
): ReminderTickResult {
  const effectiveIssues = dedupeIssues(
    currentIssues !== undefined ? currentIssues : state.activeIssues
  );
  const blurCooldownUntilPerfMs = nowPerfMs + reblurCooldownMs;

  if (effectiveIssues.length === 0) {
    return buildResult(
      createReminderStateMachine(blurCooldownUntilPerfMs),
      nowPerfMs,
      escalationMs
    );
  }

  const next: ReminderStateMachineState = {
    stage: "TOP_BANNER_GRACE",
    activeIssues: effectiveIssues,
    pendingIssues: [],
    pendingTicks: 0,
    pendingSincePerfMs: null,
    issuePendingTicks: {},
    issuePendingSincePerfMs: {},
    stableGoodSincePerfMs: null,
    graceStartedPerfMs: nowPerfMs,
    blurCooldownUntilPerfMs,
  };
  return buildResult(next, nowPerfMs, escalationMs);
}
