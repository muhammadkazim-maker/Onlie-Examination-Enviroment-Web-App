export interface BootstrapGateInput {
  hasAdmin: boolean;
  bootstrapLocked: boolean;
  serverSecretConfigured: boolean;
  secretMatched: boolean;
}

export interface BootstrapGateDecision {
  allowed: boolean;
  status: number;
  reason?: string;
  auditAction?: string;
}

/**
 * Pure one-time admin bootstrap policy evaluator:
 * - Permanently refuses once an active admin exists or bootstrap_locked is true.
 * - Requires constant-time verified ADMIN_BOOTSTRAP_SECRET whenever configured.
 */
export function evaluateAdminBootstrapGate(
  input: BootstrapGateInput
): BootstrapGateDecision {
  if (input.bootstrapLocked || input.hasAdmin) {
    return {
      allowed: false,
      status: 403,
      reason:
        "Administrator bootstrap is permanently locked because an administrator already exists.",
      auditAction: "admin_bootstrap_rejected_locked",
    };
  }

  if (input.serverSecretConfigured && !input.secretMatched) {
    return {
      allowed: false,
      status: 403,
      reason: "Invalid administrator bootstrap credential.",
      auditAction: "admin_bootstrap_failed_secret",
    };
  }

  return {
    allowed: true,
    status: 200,
  };
}
