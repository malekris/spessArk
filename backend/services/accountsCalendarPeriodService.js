const TERM_BY_KEY = new Map([
  ["term1", "Term 1"],
  ["holiday1", "Term 1"],
  ["term2", "Term 2"],
  ["holiday2", "Term 2"],
  ["term3", "Term 3"],
  ["holiday3", "Term 3"],
]);

const toKampalaDateKey = (date = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Kampala",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const normalizeEntryTerm = (entry = {}) => {
  const key = String(entry.key || "").trim().toLowerCase();
  if (TERM_BY_KEY.has(key)) return TERM_BY_KEY.get(key);

  const label = String(entry.label || "").trim().toLowerCase();
  if (/\b(term\s*(3|iii)|holiday.*(3|iii))\b/.test(label)) return "Term 3";
  if (/\b(term\s*(2|ii)|holiday.*(2|ii))\b/.test(label)) return "Term 2";
  if (/\b(term\s*(1|i)|holiday.*(1|i))\b/.test(label)) return "Term 1";
  return "";
};

const normalizeCalendarEntries = (value) => {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const getInclusiveDays = (from, to) => {
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.max(0, Math.floor((toMs - fromMs) / 86_400_000) + 1);
};

const getNextTermNumber = (term) => {
  const number = Number(String(term || "").match(/\d+/)?.[0] || 0);
  return number >= 1 && number < 3 ? number + 1 : 1;
};

export const resolveAccountsCalendarPeriod = (calendar = {}, date = new Date()) => {
  const year = Number(calendar.academicYear ?? calendar.academic_year);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return null;

  const rawEntries = normalizeCalendarEntries(calendar.entries ?? calendar.calendar_json);
  const entries = rawEntries
    .map((entry) => ({
      ...entry,
      from: String(entry?.from || "").slice(0, 10),
      to: String(entry?.to || "").slice(0, 10),
      term: normalizeEntryTerm(entry),
    }))
    .filter((entry) => entry.term && /^\d{4}-\d{2}-\d{2}$/.test(entry.from) && /^\d{4}-\d{2}-\d{2}$/.test(entry.to))
    .sort((left, right) => left.from.localeCompare(right.from));

  if (!entries.length) return null;

  const dateKey = toKampalaDateKey(date);
  const activeEntry = entries.find((entry) => dateKey >= entry.from && dateKey <= entry.to);
  const completedEntries = entries.filter((entry) => entry.to < dateKey);
  const resolvedEntry = activeEntry || completedEntries.at(-1) || entries[0];
  const isActiveTerm = Boolean(activeEntry && activeEntry.status === "In Session");
  const nextTermNumber = getNextTermNumber(resolvedEntry.term);
  const nextTerm = `Term ${nextTermNumber}`;
  const nextYear = resolvedEntry.term === "Term 3" ? year + 1 : year;
  const nextTermEntry = entries.find((entry) => (
    entry.term === nextTerm &&
    entry.status === "In Session" &&
    entry.from > resolvedEntry.to
  ));
  const expectedNextKey = nextYear === year ? `term${nextTermNumber}` : "term1";
  const rawNextEntry = rawEntries.find(
    (entry) => String(entry?.key || "").trim().toLowerCase() === expectedNextKey
  );
  const nextCalendarReady = nextYear === year && Boolean(nextTermEntry);
  const warnings = [];

  if (nextYear > year) {
    warnings.push(`Academic Year ${nextYear} calendar has not been published yet.`);
  } else if (!rawNextEntry?.from || !rawNextEntry?.to || !nextTermEntry) {
    warnings.push(`${nextTerm} dates are missing from the Admin Dashboard calendar.`);
  }

  return {
    year,
    term: resolvedEntry.term,
    calendar_label: String(resolvedEntry.label || resolvedEntry.term),
    calendar_status: activeEntry
      ? String(activeEntry.status || "")
      : dateKey < entries[0].from
        ? "Upcoming"
        : "Outside Published Calendar",
    from: resolvedEntry.from,
    to: resolvedEntry.to,
    is_read_only: !isActiveTerm,
    days_remaining: activeEntry ? getInclusiveDays(dateKey, activeEntry.to) : 0,
    next_period: {
      year: nextYear,
      term: nextTerm,
      configured: nextCalendarReady,
      from: nextTermEntry?.from || null,
      to: nextTermEntry?.to || null,
    },
    readiness: {
      ready: warnings.length === 0,
      warnings,
    },
  };
};

export const readAccountsCalendarPeriod = async (connection, date = new Date()) => {
  const [[calendar]] = await connection.query(
    `SELECT academic_year, calendar_json
     FROM school_calendar_settings
     WHERE id = 1
     LIMIT 1`
  );
  return resolveAccountsCalendarPeriod(calendar || {}, date);
};

