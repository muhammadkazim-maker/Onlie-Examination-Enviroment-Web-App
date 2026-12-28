"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { PortalMaintenanceScreen } from "@/components/shared/portal-maintenance-screen";
import {
  PORTAL_MAINTENANCE_MODE,
  shouldShowMaintenanceGate,
} from "@/lib/maintenance-config";

/**
 * Outer gate component that keeps React hooks 100% unconditional regardless of
 * `PORTAL_MAINTENANCE_MODE`. While maintenance is enabled for non-admins, child
 * portal subtrees (shells, notifications, SWR, War Room, camera/proctoring) are
 * never mounted (zero egress, zero hooks conflicts on toggle restore).
 */
export function PortalMaintenanceGate({
  fallbackPath,
  children,
}: {
  fallbackPath: "/teacher" | "/student";
  children: React.ReactNode;
}) {
  const pathname = usePathname() || fallbackPath;
  const { profile, loading, isConfigured } = useAuth();

  const gateAppliesToPath = shouldShowMaintenanceGate(
    pathname,
    null,
    PORTAL_MAINTENANCE_MODE
  );

  if (!PORTAL_MAINTENANCE_MODE || !gateAppliesToPath) {
    return <>{children}</>;
  }

  // Wait for auth/role resolution before deciding so admins pass through cleanly
  // without flashing the maintenance screen, and child hooks never mount prematurely.
  if (isConfigured && loading) {
    return (
      <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const showMaintenance = shouldShowMaintenanceGate(
    pathname,
    profile?.role,
    PORTAL_MAINTENANCE_MODE
  );

  if (showMaintenance) {
    return <PortalMaintenanceScreen />;
  }

  return <>{children}</>;
}
