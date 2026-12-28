import type * as React from "react";
import { PortalMaintenanceGate } from "@/components/shared/portal-maintenance-gate";

export default function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PortalMaintenanceGate fallbackPath="/student">
      {children}
    </PortalMaintenanceGate>
  );
}
