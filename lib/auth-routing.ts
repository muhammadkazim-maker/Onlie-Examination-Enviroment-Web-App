import type { UserProfile } from "@/types/exam";

/**
 * Authoritative post-authentication destination resolver based strictly on the
 * persisted user profile record (never URL query parameters or localStorage).
 */
export function getPostAuthDestination(profile: UserProfile): string {
  if (
    profile.approvalStatus === "pending_approval" ||
    profile.approvalStatus === "rejected" ||
    profile.approvalStatus === "suspended"
  ) {
    return "/pending-approval";
  }
  if (profile.mustChangePassword) {
    return "/force-password-change";
  }
  if (profile.role === "admin") {
    return "/admin";
  }
  if (profile.role === "teacher") {
    return "/teacher";
  }
  return "/student";
}
