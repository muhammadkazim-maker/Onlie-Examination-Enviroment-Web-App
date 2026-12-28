import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAINTENANCE_COPY,
  PORTAL_MAINTENANCE_MODE,
  shouldShowMaintenanceGate,
} from "../maintenance-config";

test("maintenance flag defaults to enabled for Teacher and Student portals", () => {
  assert.equal(PORTAL_MAINTENANCE_MODE, true);
});

test("shouldShowMaintenanceGate blocks Teacher and Student routes when enabled", () => {
  assert.equal(shouldShowMaintenanceGate("/teacher", "teacher", true), true);
  assert.equal(
    shouldShowMaintenanceGate("/teacher/exams/123", "teacher", true),
    true
  );
  assert.equal(shouldShowMaintenanceGate("/teacher/war-room", "teacher", true), true);

  assert.equal(shouldShowMaintenanceGate("/student", "student", true), true);
  assert.equal(
    shouldShowMaintenanceGate("/student/exam/123", "student", true),
    true
  );
  assert.equal(
    shouldShowMaintenanceGate("/student/exams/123", "student", true),
    true
  );
});

test("shouldShowMaintenanceGate never blocks Admin routes or admin role", () => {
  assert.equal(shouldShowMaintenanceGate("/admin", "admin", true), false);
  assert.equal(
    shouldShowMaintenanceGate("/admin/exams/123", "admin", true),
    false
  );
  assert.equal(shouldShowMaintenanceGate("/teacher", "admin", true), false);
  assert.equal(shouldShowMaintenanceGate("/student", "admin", true), false);
  assert.equal(shouldShowMaintenanceGate("/admin/students", "teacher", true), false);
});

test("shouldShowMaintenanceGate restores all portals immediately when disabled", () => {
  assert.equal(shouldShowMaintenanceGate("/teacher", "teacher", false), false);
  assert.equal(
    shouldShowMaintenanceGate("/teacher/exams/123", "teacher", false),
    false
  );
  assert.equal(shouldShowMaintenanceGate("/student", "student", false), false);
  assert.equal(
    shouldShowMaintenanceGate("/student/exam/123", "student", false),
    false
  );
});

test("shouldShowMaintenanceGate leaves public sign-in routes unlocked", () => {
  assert.equal(shouldShowMaintenanceGate("/", null, true), false);
  assert.equal(shouldShowMaintenanceGate("/pending-approval", "teacher", true), false);
  assert.equal(
    shouldShowMaintenanceGate("/force-password-change", "teacher", true),
    false
  );
});

test("maintenance copy uses exact HESDT branding and helpline number with no space in HESDT", () => {
  assert.equal(MAINTENANCE_COPY.signature, "By HESDT");
  assert.equal(MAINTENANCE_COPY.signature.includes("HES DT"), false);
  assert.equal(MAINTENANCE_COPY.helplineLabel, "HESDT Helpline");
  assert.equal(MAINTENANCE_COPY.helplineLabel.includes("HES DT"), false);
  assert.equal(MAINTENANCE_COPY.helplineNumber, "03209761440");
  assert.equal(MAINTENANCE_COPY.helplineTelUrl, "tel:03209761440");
  assert.equal(
    MAINTENANCE_COPY.helplineWhatsappUrl,
    "https://wa.me/923209761440"
  );
  assert.equal(MAINTENANCE_COPY.title, "System Under Maintenance");
});
