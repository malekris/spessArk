import { countRequiredArchiveGaps } from "./adminOperationsUtils";
import "./AdminOperationsCenter.css";

const money = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

const getTermNumber = (term) => Number(String(term || "").match(/\d+/)?.[0] || 1);

export default function TermClosingControlRoom({
  term,
  year,
  assessmentCompliance,
  reportReadiness,
  operations,
  loading = false,
  onOpenSection,
  onOpenAccounts,
  expectedArchiveCount = 0,
}) {
  const accounts = operations?.accounts;
  const archives = Array.isArray(operations?.archives) ? operations.archives : [];
  const termNumber = getTermNumber(term);
  const archiveGapCount = countRequiredArchiveGaps(archives, term);
  const archiveMissingShelfCount = Math.max(0, expectedArchiveCount - archives.length);
  const assessmentTotal = Number(assessmentCompliance?.oLevelTotal || 0) +
    Number(assessmentCompliance?.aLevelTotal || 0);
  const assessmentPending = Number(assessmentCompliance?.oLevelPending || 0) +
    Number(assessmentCompliance?.aLevelPending || 0);
  const scoreTotal = Number(reportReadiness?.combined?.totalLearners || 0);
  const scoreIncomplete = Number(reportReadiness?.combined?.incompleteLearners || 0);
  const accountsTotal = Number(accounts?.summary?.total_learners || 0);
  const accountsUntouched = Number(accounts?.summary?.untouched_learners || 0);
  const calendarReady = Boolean(accounts?.current_period?.readiness?.ready);
  const archivesReady = expectedArchiveCount > 0 && archiveMissingShelfCount === 0 && archiveGapCount === 0;

  const baseChecks = [
    {
      key: "submissions",
      label: "Assessment submissions",
      status: assessmentTotal > 0 && assessmentPending === 0 ? "ready" : "blocked",
      detail: assessmentTotal === 0
        ? "No active assessment assignments were found."
        : assessmentPending
          ? `${assessmentPending} assignments or papers still need submissions.`
          : `All ${assessmentTotal} tracked assignments have submitted marks.`,
      action: "Submission tracker",
      onClick: () => onOpenSection?.("Assessment Submission Tracker"),
    },
    {
      key: "coverage",
      label: "Learner score coverage",
      status: scoreTotal > 0 && scoreIncomplete === 0 ? "ready" : "blocked",
      detail: scoreIncomplete
        ? `${scoreIncomplete} learners still have no score for ${term}.`
        : scoreTotal > 0
          ? `All ${scoreTotal} active learners have score coverage.`
          : "Learner score readiness has not loaded.",
      action: "Review marks",
      onClick: () => onOpenSection?.("Download Marks"),
    },
    {
      key: "accounts",
      label: "Accounts capture",
      status: accountsTotal > 0 && accountsUntouched === 0 ? "ready" : "blocked",
      detail: !accounts?.configured
        ? accounts?.message || "The Accounts ledger is not initialized."
        : accountsUntouched
          ? `${accountsUntouched} learners still need Paid or Not Paid recorded.`
          : `All ${accountsTotal} learners have a term entry.`,
      action: "Open Accounts",
      onClick: onOpenAccounts,
    },
    {
      key: "archives",
      label: "Forever Library",
      status: archivesReady ? "ready" : "blocked",
      detail: archivesReady
        ? `Every O-Level stream has the required archive periods through ${term}.`
        : `${archiveGapCount + archiveMissingShelfCount} streams still have required report archive gaps.`,
      action: "Open library",
      onClick: () => onOpenSection?.("Forever Library"),
    },
    {
      key: "calendar",
      label: "Calendar rollover",
      status: calendarReady ? "ready" : "blocked",
      detail: calendarReady
        ? `${accounts.current_period.next_period.term} ${accounts.current_period.next_period.year} is configured.`
        : accounts?.current_period?.readiness?.warnings?.[0] || "The next calendar period is not configured.",
      action: "Open calendar",
      onClick: () => onOpenSection?.("School Calendar"),
    },
  ];

  const baseReady = baseChecks.every((check) => check.status === "ready");
  const checks = [
    ...baseChecks,
    {
      key: "promotion",
      label: "Promotion gate",
      status: termNumber === 3 ? (baseReady ? "ready" : "blocked") : "not-due",
      detail: termNumber === 3
        ? baseReady
          ? "Operational checkpoints are clear. Promotion preview can proceed."
          : "Promotion should wait until the blocked closing checkpoints are resolved."
        : "Learner promotion is only required after Term 3.",
      action: termNumber === 3 ? "Open promotion" : "View calendar",
      onClick: () => onOpenSection?.(termNumber === 3 ? "Learner Promotion" : "School Calendar"),
    },
  ];

  const activeChecks = checks.filter((check) => check.status !== "not-due");
  const readyCount = activeChecks.filter((check) => check.status === "ready").length;
  const completion = activeChecks.length ? Math.round((readyCount / activeChecks.length) * 100) : 0;

  return (
    <section className="term-closing-room" aria-labelledby="term-closing-title">
      <header className="admin-operations-header term-closing-header">
        <div>
          <span className="admin-operations-eyebrow">Calendar-driven handover</span>
          <h2 id="term-closing-title">Term Closing Control Room</h2>
          <p>{term} {year}: close the academic, financial, archive, and rollover work in the right order.</p>
        </div>
        <div className="term-closing-progress-copy">
          <strong>{loading ? "-" : `${completion}%`}</strong>
          <span>{readyCount} of {activeChecks.length} active checkpoints ready</span>
        </div>
      </header>

      <div className="term-closing-progress" aria-label={`${completion}% term closing readiness`}>
        <span style={{ width: `${completion}%` }} />
      </div>

      <div className="term-closing-layout">
        <div className="term-closing-checklist">
          {checks.map((check, index) => (
            <div className={`term-closing-check is-${check.status}`} key={check.key}>
              <span className="term-closing-index">{String(index + 1).padStart(2, "0")}</span>
              <span className="term-closing-check-copy">
                <strong>{check.label}</strong>
                <small>{check.detail}</small>
              </span>
              <span className="term-closing-state">
                {check.status === "ready" ? "Ready" : check.status === "not-due" ? "Not due" : "Action"}
              </span>
              <button type="button" onClick={check.onClick}>{check.action}</button>
            </div>
          ))}
        </div>

        <aside className="term-closing-finance" aria-label="Term financial closing summary">
          <span>SPESS Accounts snapshot</span>
          <strong>{accounts?.current_period?.term || term} {accounts?.current_period?.year || year}</strong>
          <div>
            <span>Collections</span>
            <strong>{money.format(Number(accounts?.summary?.collections || 0))}</strong>
          </div>
          <div>
            <span>Outstanding</span>
            <strong>{money.format(Number(accounts?.summary?.outstanding_balance || 0))}</strong>
          </div>
          <div>
            <span>Untouched learners</span>
            <strong>{accountsUntouched.toLocaleString("en-UG")}</strong>
          </div>
          <small>
            {accounts?.current_period?.is_read_only
              ? "This Accounts period is now read-only."
              : "This Accounts period remains open for entry."}
          </small>
        </aside>
      </div>
    </section>
  );
}
