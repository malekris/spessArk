import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFeesUpdateTracker,
  buildAccountsArrearsAging,
  buildPaymentTransaction,
  getAccountsOverpayment,
  getLearnerLevelForClass,
  isAccountsRowVersionStale,
  isValidAccountsEmail,
  isValidAccountsPassword,
  isValidAccountsReason,
  normalizeAccountsClass,
  normalizeAccountsEmail,
  normalizeAccountsLoginLocation,
  normalizeAccountsReason,
  normalizeAccountsTerm,
  normalizeResidenceType,
  parseMoneyAmount,
  safeCredentialEquals,
} from "./accounts.service.js";

test("normalizes Accounts selectors", () => {
  assert.equal(normalizeAccountsClass(" s5 "), "S5");
  assert.equal(normalizeAccountsTerm("Term 2"), "Term 2");
  assert.equal(normalizeAccountsTerm("Holiday"), "");
  assert.equal(normalizeResidenceType("boarding"), "Boarding");
});

test("normalizes and validates bursar credentials", () => {
  assert.equal(normalizeAccountsEmail(" Bursar@School.UG "), "bursar@school.ug");
  assert.equal(isValidAccountsEmail("bursar@school.ug"), true);
  assert.equal(isValidAccountsEmail("bursar"), false);
  assert.equal(isValidAccountsPassword("twelve-chars"), true);
  assert.equal(isValidAccountsPassword("short"), false);
});

test("normalizes optional Accounts login coordinates", () => {
  assert.deepEqual(normalizeAccountsLoginLocation({
    latitude: "0.123456789",
    longitude: 32.987654321,
    accuracy: 18.456,
  }), {
    latitude: 0.1234568,
    longitude: 32.9876543,
    accuracyMeters: 18.46,
  });
  assert.equal(normalizeAccountsLoginLocation({ latitude: 91, longitude: 32 }), null);
  assert.equal(normalizeAccountsLoginLocation(null), null);
  assert.equal(normalizeAccountsLoginLocation({ latitude: null, longitude: 32 }), null);
  assert.equal(normalizeAccountsLoginLocation({ latitude: "", longitude: 32 }), null);
  assert.deepEqual(normalizeAccountsLoginLocation({ latitude: 0, longitude: 0 }), {
    latitude: 0, longitude: 0, accuracyMeters: null,
  });
});

test("validates money without floating-point drift", () => {
  assert.equal(parseMoneyAmount("1250000"), 1_250_000);
  assert.equal(parseMoneyAmount("1200.456"), 1200.46);
  assert.equal(parseMoneyAmount("0", { nullable: true }), 0);
  assert.equal(parseMoneyAmount("", { nullable: true }), null);
  assert.equal(parseMoneyAmount("-1"), null);
});

test("describes payment changes for the transaction ledger", () => {
  assert.deepEqual(buildPaymentTransaction(null, 50_000), {
    type: "payment_added",
    amountChange: 50_000,
  });
  assert.deepEqual(buildPaymentTransaction(50_000, 80_000), {
    type: "payment_added",
    amountChange: 30_000,
  });
  assert.deepEqual(buildPaymentTransaction(80_000, 50_000), {
    type: "payment_corrected",
    amountChange: -30_000,
  });
  assert.deepEqual(buildPaymentTransaction(null, 0), {
    type: "not_paid",
    amountChange: 0,
  });
  assert.deepEqual(buildPaymentTransaction(50_000, null), {
    type: "payment_cleared",
    amountChange: -50_000,
  });
  assert.equal(buildPaymentTransaction(50_000, 50_000), null);
});

test("validates protected Accounts changes", () => {
  assert.equal(normalizeAccountsReason("  Cash   receipt corrected  "), "Cash receipt corrected");
  assert.equal(isValidAccountsReason("valid reason"), true);
  assert.equal(isValidAccountsReason("no"), false);
  assert.equal(isAccountsRowVersionStale(4, 4), false);
  assert.equal(isAccountsRowVersionStale(3, 4), true);
  assert.equal(isAccountsRowVersionStale(undefined, 4), true);
  assert.equal(getAccountsOverpayment(130_000, 130_000), 0);
  assert.equal(getAccountsOverpayment(150_000, 130_000), 20_000);
});

test("ages arrears with oldest fees cleared first", () => {
  const result = buildAccountsArrearsAging([
    { learner_level: "O_LEVEL", learner_id: 1, learner_name_snapshot: "Sara", class_level_snapshot: "S2", stream_snapshot: "North", residence_type: "Day", academic_year: 2026, term: "Term 1", opening_balance_snapshot: 0, expected_amount_snapshot: 100, amount_paid: 40 },
    { learner_level: "O_LEVEL", learner_id: 1, learner_name_snapshot: "Sara", class_level_snapshot: "S2", stream_snapshot: "North", residence_type: "Day", academic_year: 2026, term: "Term 2", opening_balance_snapshot: 60, expected_amount_snapshot: 100, amount_paid: 80 },
    { learner_level: "O_LEVEL", learner_id: 1, learner_name_snapshot: "Sara", class_level_snapshot: "S2", stream_snapshot: "North", residence_type: "Day", academic_year: 2026, term: "Term 3", opening_balance_snapshot: 80, expected_amount_snapshot: 100, amount_paid: 50 },
  ], { year: 2026, term: "Term 3" });

  assert.equal(result.summary.total, 130);
  assert.equal(result.summary.two_terms, 0);
  assert.equal(result.summary.one_term, 30);
  assert.equal(result.summary.current, 100);
  assert.equal(result.learners[0].learner_name, "Sara");
});

test("groups fee updates by class and keeps Not Paid learners updated", () => {
  const tracker = buildFeesUpdateTracker([
    { learner_level: "O_LEVEL", learner_id: 1, learner_name: "A", class_level: "S1", stream: "North", is_updated: 1, amount_paid: 0 },
    { learner_level: "O_LEVEL", learner_id: 2, learner_name: "B", class_level: "S1", stream: "North", is_updated: 0, amount_paid: null },
    { learner_level: "A_LEVEL", learner_id: 3, learner_name: "C", class_level: "S5", stream: "Arts", is_updated: 0, amount_paid: null },
  ]);

  assert.deepEqual(tracker.summary, {
    total_classes: 2,
    complete_classes: 0,
    in_progress_classes: 1,
    untouched_classes: 1,
    total_learners: 3,
    updated_learners: 1,
    untouched_learners: 2,
    completion_percent: 33,
  });
  assert.equal(tracker.classes[0].status, "in_progress");
  assert.equal(tracker.classes[0].streams[0].learners[0].updated, true);
  assert.equal(tracker.classes[1].status, "untouched");
});

test("resolves learner level and compares credentials safely", () => {
  assert.equal(getLearnerLevelForClass("S4"), "O_LEVEL");
  assert.equal(getLearnerLevelForClass("S6"), "A_LEVEL");
  assert.equal(safeCredentialEquals("bursar-user", "bursar-user"), true);
  assert.equal(safeCredentialEquals("bursar", "bursar-user"), false);
});
