import test from "node:test";
import assert from "node:assert/strict";
import { resolveAccountsCalendarPeriod } from "./accountsCalendarPeriodService.js";

const calendar = {
  academic_year: 2027,
  calendar_json: JSON.stringify([
    { key: "term1", label: "Term I", status: "In Session", from: "2027-02-01", to: "2027-05-07" },
    { key: "holiday1", label: "Holiday After Term I", status: "Holiday Break", from: "2027-05-08", to: "2027-05-30" },
    { key: "term2", label: "Term II", status: "In Session", from: "2027-05-31", to: "2027-08-20" },
    { key: "holiday2", label: "Holiday After Term II", status: "Holiday Break", from: "2027-08-21", to: "2027-09-12" },
    { key: "term3", label: "Term III", status: "In Session", from: "2027-09-13", to: "2027-12-03" },
    { key: "holiday3", label: "Holiday After Term III", status: "Holiday Break", from: "2027-12-04", to: "2028-01-30" },
  ]),
};

test("resolves the active Accounts term from the school calendar", () => {
  assert.deepEqual(
    resolveAccountsCalendarPeriod(calendar, new Date("2027-06-15T09:00:00+03:00")),
    {
      year: 2027,
      term: "Term 2",
      calendar_label: "Term II",
      calendar_status: "In Session",
      from: "2027-05-31",
      to: "2027-08-20",
      is_read_only: false,
      days_remaining: 67,
      next_period: {
        year: 2027,
        term: "Term 3",
        configured: true,
        from: "2027-09-13",
        to: "2027-12-03",
      },
      readiness: { ready: true, warnings: [] },
    }
  );
});

test("keeps Accounts on the completed term during its holiday", () => {
  const period = resolveAccountsCalendarPeriod(calendar, new Date("2027-08-29T09:00:00+03:00"));
  assert.equal(period.term, "Term 2");
  assert.equal(period.calendar_status, "Holiday Break");
  assert.equal(period.is_read_only, true);
});

test("opens the new clean term on its first calendar day", () => {
  const before = resolveAccountsCalendarPeriod(calendar, new Date("2027-09-12T20:00:00+03:00"));
  const after = resolveAccountsCalendarPeriod(calendar, new Date("2027-09-13T00:01:00+03:00"));
  assert.equal(before.term, "Term 2");
  assert.equal(after.term, "Term 3");
  assert.equal(after.is_read_only, false);
  assert.equal(after.readiness.ready, false);
  assert.match(after.readiness.warnings[0], /2028/);
});

test("uses Term 1 when a new academic calendar is published before opening day", () => {
  const period = resolveAccountsCalendarPeriod(calendar, new Date("2027-01-15T09:00:00+03:00"));
  assert.equal(period.year, 2027);
  assert.equal(period.term, "Term 1");
  assert.equal(period.calendar_status, "Upcoming");
  assert.equal(period.is_read_only, true);
});

test("warns when the next term dates are missing", () => {
  const incomplete = {
    academic_year: 2027,
    calendar_json: JSON.stringify([
      { key: "term1", label: "Term I", status: "In Session", from: "2027-02-01", to: "2027-05-07" },
      { key: "term2", label: "Term II", status: "In Session", from: "", to: "" },
    ]),
  };
  const period = resolveAccountsCalendarPeriod(incomplete, new Date("2027-03-01T09:00:00+03:00"));
  assert.equal(period.readiness.ready, false);
  assert.match(period.readiness.warnings[0], /Term 2 dates are missing/);
});

