import assert from "node:assert/strict";
import { validateProfileSelfPatch } from "../lib/profile-guard";
import {
  filterSchoolClasses,
  formatCalendarDate,
  inferPhoneCountryAndLocal,
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "../lib/validation";

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("normalizeSubjectList deduplicates case-insensitively and collapses whitespace", () => {
    const out = normalizeSubjectList([
      "  Physics ",
      "physics",
      "Computer   Science",
      "computer science",
      "",
      "   ",
      "Islamic Studies",
    ]);
    assert.deepEqual(out, ["Physics", "Computer Science", "Islamic Studies"]);
  });

  check("normalizePhoneToE164 & inferPhoneCountryAndLocal validate international E.164 numbers", () => {
    const pk = normalizePhoneToE164("03001234567", "PK");
    assert.equal(pk.valid, true);
    assert.equal(pk.e164, "+923001234567");

    const uk = normalizePhoneToE164("+44 20 7946 0123", "PK");
    assert.equal(uk.valid, true);
    assert.equal(uk.e164, "+442079460123");

    const bad = normalizePhoneToE164("12345", "PK");
    assert.equal(bad.valid, false);
    assert.equal(bad.e164, null);

    const inferredUk = inferPhoneCountryAndLocal("+442079460123", "PK");
    assert.equal(inferredUk.country, "GB");
    assert.equal(inferredUk.value, "2079460123");

    const inferredEmpty = inferPhoneCountryAndLocal("", "PK");
    assert.deepEqual(inferredEmpty, { country: "PK", value: "" });
  });

  check("validateDateOfBirth & formatCalendarDate prevent future dates, invalid leap dates, and TZ drift", () => {
    const refNow = new Date("2026-06-15T23:55:00.000Z");

    const ok = validateDateOfBirth("2008-02-29", refNow);
    assert.equal(ok.valid, true);
    assert.equal(ok.isoDate, "2008-02-29");
    assert.equal(formatCalendarDate("2008-02-29"), "29 Feb 2008");

    const badLeap = validateDateOfBirth("2009-02-29", refNow);
    assert.equal(badLeap.valid, false);

    const future = validateDateOfBirth("2028-01-01", refNow);
    assert.equal(future.valid, false);

    const tooYoung = validateDateOfBirth("2025-01-01", refNow);
    assert.equal(tooYoung.valid, false);
  });

  check("filterSchoolClasses matches by name, section, and academic year", () => {
    const sample = [
      { id: "c1", name: "Grade 9", section: "Alpha", academicYear: "2026-2027" },
      { id: "c2", name: "Grade 10", section: "Beta", academicYear: "2026-2027" },
      { id: "c3", name: "O-Level CS", section: "Evening", academicYear: "2025-2026" },
    ];

    assert.equal(filterSchoolClasses(sample, "").length, 3);
    assert.deepEqual(
      filterSchoolClasses(sample, "beta").map((c) => c.id),
      ["c2"]
    );
    assert.deepEqual(
      filterSchoolClasses(sample, "2025-2026").map((c) => c.id),
      ["c3"]
    );
    assert.deepEqual(
      filterSchoolClasses(sample, "Grade 9").map((c) => c.id),
      ["c1"]
    );
  });

  check("validateProfileSelfPatch blocks protected fields and validates avatar uploads", () => {
    for (const protectedField of [
      "uid",
      "role",
      "approvalStatus",
      "authorizedClassIds",
      "classId",
      "className",
      "studentCode",
      "phoneVerified",
      "fatherPhoneVerified",
      "emailVerified",
    ]) {
      const res = validateProfileSelfPatch({ [protectedField]: "tamper" });
      assert.equal(res.allowed, false, `${protectedField} must be rejected`);
      assert.equal(res.status, 403);
    }

    const svgReject = validateProfileSelfPatch({
      photoUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    });
    assert.equal(svgReject.allowed, false);
    assert.equal(svgReject.status, 400);

    const oversized = validateProfileSelfPatch({
      photoUrl: `data:image/jpeg;base64,${"A".repeat(185_000)}`,
    });
    assert.equal(oversized.allowed, false);
    assert.equal(oversized.status, 400);

    const validPatch = validateProfileSelfPatch({
      name: "Ayesha Khan",
      email: "ayesha@school.edu",
      phone: "03001234567",
      photoUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/",
    });
    assert.equal(validPatch.allowed, true);
  });

  console.log(`\nAll ${passed} Phase 2 registration & profile checks passed.`);
}

run();
