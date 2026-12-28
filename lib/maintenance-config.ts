/**
 * Single-flag static maintenance toggle for Teacher & Student portals.
 *
 * Flip `PORTAL_MAINTENANCE_MODE` to `false` to immediately restore 100% of
 * Teacher and Student portal access with zero code rewiring.
 *
 * Zero database, network, or browser API calls (0 bytes egress).
 */
export const PORTAL_MAINTENANCE_MODE = true;

export const MAINTENANCE_COPY = {
  badge: "Scheduled Maintenance",
  title: "System Under Maintenance",
  headline:
    "The HES Examination Portal is temporarily closed for scheduled system maintenance and performance upgrades.",
  body: "We are actively working to improve your experience and will be back online shortly. Please rest assured that all your exams, scores, and academic records are 100% safe and untouched. Thank you for your patience and cooperation.",
  signature: "By HESDT",
  helplineLabel: "HESDT Helpline",
  helplineNumber: "03209761440",
  helplineTelUrl: "tel:03209761440",
  helplineWhatsappUrl: "https://wa.me/923209761440",
} as const;

/**
 * Pure route + role predicate controlling whether the Maintenance Mode screen
 * replaces the portal subtree. Always returns `false` when disabled or for admins.
 */
export function shouldShowMaintenanceGate(
  pathname: string,
  role?: string | null,
  enabled: boolean = PORTAL_MAINTENANCE_MODE
): boolean {
  if (!enabled) {
    return false;
  }

  const normalizedPath = (pathname || "").trim();
  const normalizedRole = (role || "").trim().toLowerCase();

  if (
    normalizedRole === "admin" ||
    normalizedPath === "/admin" ||
    normalizedPath.startsWith("/admin/")
  ) {
    return false;
  }

  return (
    normalizedPath === "/teacher" ||
    normalizedPath.startsWith("/teacher/") ||
    normalizedPath === "/student" ||
    normalizedPath.startsWith("/student/")
  );
}
