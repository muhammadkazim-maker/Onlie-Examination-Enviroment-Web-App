import type * as React from "react";
import { PortalMaintenanceGate } from "@/components/shared/portal-maintenance-gate";

export default function TeacherLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PortalMaintenanceGate fallbackPath="/teacher">
      {children}
    </PortalMaintenanceGate>
  );
}
