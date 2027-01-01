import test from "node:test";
import assert from "node:assert/strict";

import { deriveOperationalTerm } from "./adminYearSnapshotService.js";

const calendar2027 = {
  academicYear: "2027",
  entries: [
    { key: "term1", from: "2027-02-01", to: "2027-04-30" },
    { key: "holiday1", from: "2027-05-01", to: "2027-05-23" },
    { key: "term2", from: "2027-05-24", to: "2027-08-20" },
    { key: "holiday2", from: "2027-08-21", to: "2027-09-12" },
    { key: "term3", from: "2027-09-13", to: "2027-12-03" },
    { key: "holiday3", from: "2027-12-04", to: "2028-01-30" },
  ],
};

test("uses Term 1 before the first term of a new academic year begins", () => {
  assert.equal(
    deriveOperationalTerm(calendar2027, new Date("2027-01-01T12:00:00")),
    "Term 1"
  );
});

test("keeps the active term during a holiday after that term", () => {
  assert.equal(
    deriveOperationalTerm(calendar2027, new Date("2027-05-10T12:00:00")),
    "Term 1"
  );
});
