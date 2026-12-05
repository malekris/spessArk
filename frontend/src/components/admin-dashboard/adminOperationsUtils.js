export const countRequiredArchiveGaps = (archives = [], term = "Term 1") => {
  const termNumber = Number(String(term || "").match(/\d+/)?.[0] || 1);
  const requiredPeriods = termNumber >= 3
    ? ["TERM_1", "TERM_2", "END_OF_YEAR"]
    : termNumber === 2
      ? ["TERM_1", "TERM_2"]
      : ["TERM_1"];

  return archives.filter((row) =>
    requiredPeriods.some((period) => (row.missingPeriods || []).includes(period))
  ).length;
};
