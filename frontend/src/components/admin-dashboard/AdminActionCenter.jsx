import "./AdminOperationsCenter.css";
import { countRequiredArchiveGaps } from "./adminOperationsUtils";

const PRIORITY_WEIGHT = { critical: 0, attention: 1, watch: 2, clear: 3 };

export default function AdminActionCenter({
  term,
  year,
  assessmentCompliance,
  reportReadiness,
  operations,
  loading = false,
  error = "",
  onOpenSection,
  onOpenAccounts,
  onRefresh,
  expectedArchiveCount = 0,
}) {
  const accounts = operations?.accounts;
  const parents = operations?.parents;
  const archives = Array.isArray(operations?.archives) ? operations.archives : [];
  const archiveGapCount = countRequiredArchiveGaps(archives, term);
  const archiveIssueCount = archiveGapCount + Math.max(0, expectedArchiveCount - archives.length);
  const assessmentPending = Number(assessmentCompliance?.oLevelPending || 0) +
    Number(assessmentCompliance?.aLevelPending || 0);
  const incompleteLearners = Number(reportReadiness?.combined?.incompleteLearners || 0);
  const untouchedAccounts = Number(accounts?.summary?.untouched_learners || 0);
  const pendingParents = Number(parents?.counts?.pending || 0);
  const calendarWarnings = accounts?.current_period?.readiness?.warnings || [];

  const actions = [
    {
      key: "assessment",
      priority: assessmentPending > 0 ? "critical" : "clear",
      title: assessmentPending > 0 ? `${assessmentPending} assessment submissions pending` : "Assessment submissions are current",
      detail: assessmentPending > 0
        ? `${assessmentCompliance?.oLevelPending || 0} O-Level assignments and ${assessmentCompliance?.aLevelPending || 0} A-Level papers still need marks.`
        : `No missing assignment submissions detected for ${term} ${year}.`,
      action: assessmentPending > 0 ? "Open tracker" : "Review tracker",
      onClick: () => onOpenSection?.("Assessment Submission Tracker"),
    },
    {
      key: "coverage",
      priority: incompleteLearners > 0 ? "attention" : "clear",
      title: incompleteLearners > 0 ? `${incompleteLearners} learners have no submitted scores` : "Learner score coverage is complete",
      detail: incompleteLearners > 0
        ? "These learners can produce incomplete report records unless their marks are reviewed."
        : "Every active learner has at least one score in the selected term.",
      action: "Open marks",
      onClick: () => onOpenSection?.("Download Marks"),
    },
    {
      key: "accounts",
      priority: loading && !accounts ? "watch" : !accounts?.configured ? "attention" : untouchedAccounts > 0 ? "critical" : "clear",
      title: loading && !accounts
        ? "Checking SPESS Accounts coverage"
        : !accounts?.configured
        ? "SPESS Accounts ledger needs attention"
        : untouchedAccounts > 0
          ? `${untouchedAccounts} learners have no fees update`
          : "Fees updates cover every learner",
      detail: loading && !accounts
        ? "Reading the current calendar-driven Accounts period."
        : !accounts?.configured
        ? accounts?.message || "The current term ledger is not initialized."
        : `${accounts.summary?.updated_learners || 0} of ${accounts.summary?.total_learners || 0} learners have a recorded term entry.`,
      action: "Open Accounts",
      onClick: onOpenAccounts,
    },
    {
      key: "parents",
      priority: loading && !parents ? "watch" : parents?.unavailable ? "attention" : pendingParents > 0 ? "attention" : "clear",
      title: loading && !parents
        ? "Checking parent approvals"
        : parents?.unavailable
          ? "Parent approvals could not be checked"
          : pendingParents > 0
            ? `${pendingParents} parent registrations await approval`
            : "No parent approvals are waiting",
      detail: loading && !parents
        ? "Reading the current SPESS Parents registration queue."
        : parents?.unavailable
          ? "Refresh the Action Center to retry this operational check."
          : pendingParents > 0
        ? "Review identity and learner matching before granting portal access."
        : `${parents?.counts?.active || 0} parent accounts are currently active.`,
      action: "Open parents",
      onClick: () => onOpenSection?.("SPESS Parents"),
    },
    {
      key: "archives",
      priority: loading && !archives.length ? "watch" : archiveIssueCount > 0 ? "attention" : "clear",
      title: loading && !archives.length
        ? "Checking Forever Library coverage"
        : archiveIssueCount > 0
          ? `${archiveIssueCount} streams have report archive gaps`
          : "Required report archives are preserved",
      detail: loading && !archives.length
        ? `Checking all ${expectedArchiveCount || "configured"} O-Level class and stream shelves.`
        : archiveIssueCount > 0
        ? `Forever Library is missing one or more required ${term} periods for these streams.`
        : `Required archive periods through ${term} are present for all O-Level streams.`,
      action: "Open library",
      onClick: () => onOpenSection?.("Forever Library"),
    },
    {
      key: "calendar",
      priority: calendarWarnings.length > 0 ? "watch" : "clear",
      title: calendarWarnings.length > 0 ? "Next calendar period is incomplete" : "Calendar rollover is configured",
      detail: calendarWarnings[0] || "The next term dates are available to calendar-driven portals.",
      action: "Open calendar",
      onClick: () => onOpenSection?.("School Calendar"),
    },
  ].sort((left, right) => PRIORITY_WEIGHT[left.priority] - PRIORITY_WEIGHT[right.priority]);

  const openCount = actions.filter((item) => item.priority !== "clear").length;

  return (
    <section className="admin-action-center" aria-labelledby="admin-action-center-title">
      <header className="admin-operations-header">
        <div>
          <span className="admin-operations-eyebrow">Live operations</span>
          <h2 id="admin-action-center-title">Admin Action Centre</h2>
          <p>One queue for the work that can block reports, Accounts, access, or term closure.</p>
        </div>
        <div className="admin-operations-header-actions">
          <span className={`admin-operations-status ${openCount ? "is-attention" : "is-clear"}`}>
            {loading ? "Checking" : openCount ? `${openCount} need action` : "All clear"}
          </span>
          <button type="button" className="admin-operations-refresh" onClick={onRefresh} disabled={loading} aria-label="Refresh action center">
            {loading ? "Refreshing" : "Refresh"}
          </button>
        </div>
      </header>

      {error && <div className="admin-operations-error">{error}</div>}

      <div className="admin-action-list">
        {actions.map((item) => (
          <button type="button" className={`admin-action-row is-${item.priority}`} key={item.key} onClick={item.onClick}>
            <span className="admin-action-priority" aria-hidden="true" />
            <span className="admin-action-copy">
              <strong>{item.title}</strong>
              <small>{item.detail}</small>
            </span>
            <span className="admin-action-command">{item.action}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
