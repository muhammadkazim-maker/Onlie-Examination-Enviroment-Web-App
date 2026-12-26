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
export const REMINDER_MODAL_AUTO_DISMISS_MS = 1000;
export const REMINDER_BANNER_CLEAR_MS = 800;
export const REMINDER_ESCALATION_MS = 10_000;

export const REMINDER_MODAL_MESSAGES: Record<ReminderIssueKind, string> = {
  head_turn_moderate:
    "Please keep your face straight inside the camera and don't look anywhere else.",
  edge_clip:
    "Please adjust your camera so your full face stays clearly visible inside the frame.",
  low_light:
    "Lighting Reminder: Your face is hard to see due to low light or bright light behind you. Please move to a well-lit area so your face is clearly visible.",
  dark_identity:
    "Lighting Reminder: Your face cannot be clearly verified due to low light or backlight. Please move to a well-lit area so your face is clearly visible.",
};

export const REMINDER_BANNER_MESSAGES: Record<ReminderIssueKind, string> = {
  head_turn_moderate:
    "Reminder: You are still looking away from the camera. Please look straight at your exam screen.",
  edge_clip:
    "Reminder: Your face is still partially outside the camera edge. Please center your full face inside the frame.",
  low_light:
    "Lighting Reminder: Your face is still hard to see due to low light or bright light behind you. Please move to a well-lit area.",
  dark_identity:
    "Lighting Reminder: Your face still cannot be clearly verified due to low light or backlight. Please move to a well-lit area.",
};

export const REMINDER_ESCALATION_TITLE = "Condition Not Followed";
export const REMINDER_ESCALATION_MESSAGE =
  "Condition Not Followed: You have still not followed our exam camera/lighting instructions. Please follow all exam conditions now (look straight at the screen and keep your full face clearly visible in good light), then click Okay to continue.";

export const REMINDER_STAGE1_TITLE = "Camera Alignment & Lighting Reminder";
export const REMINDER_PAUSED_BADGE_TEXT =
  "No violation is being counted while this reminder is open.";

export interface ReminderStateMachineState {
  stage: ReminderStage;
  activeIssues: ReminderIssueKind[];
  pendingIssues: ReminderIssueKind[];
  pendingTicks: number;
  pendingSincePerfMs: number | null;
  stableGoodSincePerfMs: number | null;
  graceStartedPerfMs: number | null;
}

export interface ReminderTickInput {
  activeIssues: ReminderIssueKind[];
  frameReady: boolean;
  nowPerfMs: number;
  violationOverlayOpen?: boolean;
  confirmMinTicks?: number;
  confirmMinMs?: number;
  modalAutoDismissMs?: number;
  bannerClearMs?: number;
  escalationMs?: number;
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
  // Combine lighting variants if both present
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
    return "Reminder: Please look straight at your exam screen, keep your full face centered in the camera, and improve your lighting.";
  }
  if (hasTurn && hasEdge) {
    return "Reminder: Please look straight at your exam screen and keep your full face centered inside the camera frame.";
  }
  if (hasTurn && hasLighting) {
    return "Reminder: You are still looking away and lighting is low. Please look straight at your screen in a well-lit area.";
  }
  if (hasEdge && hasLighting) {
    return "Reminder: Please center your full face inside the frame and move to a well-lit area away from bright light behind you.";
  }
  return REMINDER_BANNER_MESSAGES[unique[0]!];
}

export function createReminderStateMachine(): ReminderStateMachineState {
  return {
    stage: "NORMAL",
    activeIssues: [],
    pendingIssues: [],
    pendingTicks: 0,
    pendingSincePerfMs: null,
    stableGoodSincePerfMs: null,
    graceStartedPerfMs: null,
  };
}

function buildResult(
  state: ReminderStateMachineState,
  nowPerfMs: number,
  escalationMs: number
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
  };
}

/**
 * Pure, deterministic 3-stage Reminder State Machine:
 * - Never triggers on unready frames or 1–2 frame camera flickers (requires >=3 live frames & >=450ms).
 * - Stage 1 (`BLUR_MODAL`): Blurs & locks exam, pauses violation counting, auto-dismisses after ~1000ms of steady fix.
 * - Stage 2 (`TOP_BANNER_GRACE`): Entered immediately when student clicks "Okay" while still misaligned (NO instant re-blur).
 *   Shows lightweight unblurred top banner; clears after ~800ms of steady fix, OR escalates after 10,000ms continuous noncompliance.
 * - Stage 3 (`ESCALATED_BLUR_MODAL`): Re-opens blocking blur modal ("Condition Not Followed"), pauses violation counting.
 */
export function evaluateReminderTick(
  state: ReminderStateMachineState,
  input: ReminderTickInput
): ReminderTickResult {
  const confirmMinTicks = input.confirmMinTicks ?? REMINDER_CONFIRM_MIN_TICKS;
  const confirmMinMs = input.confirmMinMs ?? REMINDER_CONFIRM_MIN_MS;
  const modalAutoDismissMs =
    input.modalAutoDismissMs ?? REMINDER_MODAL_AUTO_DISMISS_MS;
  const bannerClearMs = input.bannerClearMs ?? REMINDER_BANNER_CLEAR_MS;
  const escalationMs = input.escalationMs ?? REMINDER_ESCALATION_MS;

  if (!input.frameReady) {
    return buildResult(state, input.nowPerfMs, escalationMs);
  }

  // If a real violation overlay is currently open, clear/reset reminder state cleanly
  if (input.violationOverlayOpen) {
    return buildResult(createReminderStateMachine(), input.nowPerfMs, escalationMs);
  }

  const issues = dedupeIssues(input.activeIssues);
  const hasIssues = issues.length > 0;

  if (state.stage === "NORMAL") {
    if (!hasIssues) {
      return buildResult(
        createReminderStateMachine(),
        input.nowPerfMs,
        escalationMs
      );
    }

    const pendingTicks = state.pendingTicks + 1;
    const pendingSincePerfMs =
      state.pendingSincePerfMs !== null
        ? state.pendingSincePerfMs
        : input.nowPerfMs;
    const elapsedMs = Math.max(0, input.nowPerfMs - pendingSincePerfMs);

    if (pendingTicks >= confirmMinTicks && elapsedMs >= confirmMinMs) {
      const next: ReminderStateMachineState = {
        stage: "BLUR_MODAL",
        activeIssues: issues,
        pendingIssues: [],
        pendingTicks: 0,
        pendingSincePerfMs: null,
        stableGoodSincePerfMs: null,
        graceStartedPerfMs: null,
      };
      return buildResult(next, input.nowPerfMs, escalationMs);
    }

    return buildResult(
      {
        ...state,
        pendingIssues: issues,
        pendingTicks,
        pendingSincePerfMs,
        stableGoodSincePerfMs: null,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  if (state.stage === "BLUR_MODAL" || state.stage === "ESCALATED_BLUR_MODAL") {
    if (hasIssues) {
      // Keep modal open and update active issues smoothly
      return buildResult(
        {
          ...state,
          activeIssues: issues,
          stableGoodSincePerfMs: null,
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
        createReminderStateMachine(),
        input.nowPerfMs,
        escalationMs
      );
    }
    return buildResult(
      {
        ...state,
        stableGoodSincePerfMs,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  // Stage 2: TOP_BANNER_GRACE (after clicking Okay, unblurred top strip)
  if (!hasIssues) {
    const stableGoodSincePerfMs =
      state.stableGoodSincePerfMs !== null
        ? state.stableGoodSincePerfMs
        : input.nowPerfMs;
    if (input.nowPerfMs - stableGoodSincePerfMs >= bannerClearMs) {
      return buildResult(
        createReminderStateMachine(),
        input.nowPerfMs,
        escalationMs
      );
    }
    return buildResult(
      {
        ...state,
        stableGoodSincePerfMs,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  // Still uncorrected in TOP_BANNER_GRACE -> check 10 continuous seconds escalation
  const graceStartedPerfMs =
    state.graceStartedPerfMs !== null ? state.graceStartedPerfMs : input.nowPerfMs;
  const graceElapsed = Math.max(0, input.nowPerfMs - graceStartedPerfMs);

  if (graceElapsed >= escalationMs) {
    return buildResult(
      {
        stage: "ESCALATED_BLUR_MODAL",
        activeIssues: issues,
        pendingIssues: [],
        pendingTicks: 0,
        pendingSincePerfMs: null,
        stableGoodSincePerfMs: null,
        graceStartedPerfMs: null,
      },
      input.nowPerfMs,
      escalationMs
    );
  }

  return buildResult(
    {
      ...state,
      activeIssues: issues,
      stableGoodSincePerfMs: null,
      graceStartedPerfMs,
    },
    input.nowPerfMs,
    escalationMs
  );
}

/**
 * Student clicked "Okay" on Stage 1 (BLUR_MODAL) or Stage 3 (ESCALATED_BLUR_MODAL):
 * - Immediately removes the blocking exam blur (never re-blurs immediately).
 * - If no active issues remain (already fixed), returns directly to NORMAL.
 * - If still misaligned/poorly lit, enters TOP_BANNER_GRACE with a fresh 10-second continuous timer.
 */
export function acknowledgeReminderOkay(
  state: ReminderStateMachineState,
  nowPerfMs: number,
  currentIssues?: ReminderIssueKind[],
  escalationMs = REMINDER_ESCALATION_MS
): ReminderTickResult {
  const effectiveIssues = dedupeIssues(
    currentIssues !== undefined ? currentIssues : state.activeIssues
  );

  if (effectiveIssues.length === 0) {
    return buildResult(createReminderStateMachine(), nowPerfMs, escalationMs);
  }

  const next: ReminderStateMachineState = {
    stage: "TOP_BANNER_GRACE",
    activeIssues: effectiveIssues,
    pendingIssues: [],
    pendingTicks: 0,
    pendingSincePerfMs: null,
    stableGoodSincePerfMs: null,
    graceStartedPerfMs: nowPerfMs,
  };
  return buildResult(next, nowPerfMs, escalationMs);
}
