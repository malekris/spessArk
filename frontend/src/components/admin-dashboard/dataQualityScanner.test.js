import test from "node:test";
import assert from "node:assert/strict";
import { scanAdminDataQuality } from "./dataQualityScanUtils.js";

test("finds incomplete profiles and conservative duplicate learners", () => {
  const scan = scanAdminDataQuality({
    oLevelLearners: [
      { id: 1, name: "Sara Tancredi", gender: "Female", dob: "2010-01-10", class_level: "S3", stream: "North", subjects: ["English"] },
      { id: 2, name: "Sara Tancredi", gender: "Female", dob: "2010-01-10", class_level: "S3", stream: "South", subjects: [] },
    ],
    aLevelLearners: [],
    teachers: [],
  });

  assert.equal(scan.duplicateGroups, 1);
  assert.equal(scan.affectedLearners, 2);
  assert.ok(scan.issues.some((issue) => issue.id === "profile-O-Level-2"));
});

test("flags invalid teacher setup without changing records", () => {
  const scan = scanAdminDataQuality({
    teachers: [{ id: 9, name: "Teacher One", email: "bad-email", subject1: "", subject2: "" }],
  });

  assert.equal(scan.affectedTeachers, 1);
  assert.equal(scan.highPriority, 1);
  assert.match(scan.issues[0].detail, /valid email address/);
});
