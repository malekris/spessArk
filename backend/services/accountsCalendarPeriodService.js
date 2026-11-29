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

export const resolveAccountsCalendarPeriod = (calendar = {}, date = new Date()) => {
  const year = Number(calendar.academicYear ?? calendar.academic_year);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return null;

  const entries = normalizeCalendarEntries(calendar.entries ?? calendar.calendar_json)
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
  if (activeEntry) {
    return {
      year,
      term: activeEntry.term,
      calendar_label: String(activeEntry.label || activeEntry.term),
      calendar_status: String(activeEntry.status || ""),
      from: activeEntry.from,
      to: activeEntry.to,
    };
  }

  const completedEntries = entries.filter((entry) => entry.to < dateKey);
  const fallbackEntry = completedEntries.at(-1) || entries[0];
  return {
    year,
    term: fallbackEntry.term,
    calendar_label: String(fallbackEntry.label || fallbackEntry.term),
    calendar_status: dateKey < entries[0].from ? "Upcoming" : "Outside Published Calendar",
    from: fallbackEntry.from,
    to: fallbackEntry.to,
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

