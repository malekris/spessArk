import test from "node:test";
import assert from "node:assert/strict";
import { countRequiredArchiveGaps } from "./adminOperationsUtils.js";

const archives = [
  { missingPeriods: ["TERM_2", "END_OF_YEAR"] },
  { missingPeriods: ["END_OF_YEAR"] },
  { missingPeriods: [] },
];

test("counts only archive gaps required through the active term", () => {
  assert.equal(countRequiredArchiveGaps(archives, "Term 1"), 0);
  assert.equal(countRequiredArchiveGaps(archives, "Term 2"), 1);
  assert.equal(countRequiredArchiveGaps(archives, "Term 3"), 2);
});
