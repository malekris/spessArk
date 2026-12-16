import { useCallback, useEffect, useState } from "react";
import { accountsRequest } from "../api";

const money = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

const formatDate = (value) => {
  if (!value) return "Not configured";
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00+03:00`);
  if (Number.isNaN(date.getTime())) return "Not configured";
  return date.toLocaleDateString("en-GB", {
    timeZone: "Africa/Kampala",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};

const formatTimestamp = (value) => {
  if (!value) return "No activity yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No activity yet";
  return date.toLocaleString("en-GB", {
    timeZone: "Africa/Kampala",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function AccountsTermClosingSummary({ refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadSummary = useCallback(async () => {
    try {
      setLoading(true);
      const body = await accountsRequest("/term-closing-summary");
      setData(body);
      setError("");
    } catch (requestError) {
      setError(requestError.message || "The term closing summary is unavailable.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary, refreshKey]);

  const period = data?.current_period;
  const summary = data?.summary || {};
  const readiness = period?.readiness;
  const nextPeriod = period?.next_period;
  const completion = Number(summary.total_learners || 0) > 0
    ? Math.round((Number(summary.updated_learners || 0) / Number(summary.total_learners || 0)) * 100)
    : 0;

  return (
    <section className="accounts-closing-panel" id="accounts-closing-panel" aria-labelledby="accounts-closing-title">
      <header className="accounts-closing-header">
        <div>
          <span>Owner Control</span>
          <h2 id="accounts-closing-title">Term Closing Summary</h2>
          <p>Review the live ledger before the school calendar rolls Accounts into its next period.</p>
        </div>
        <button type="button" onClick={loadSummary} disabled={loading}>{loading ? "Refreshing..." : "Refresh"}</button>
      </header>

      {error ? <div className="accounts-closing-error" role="alert">{error}</div> : null}

      <div className={`accounts-calendar-readiness ${readiness?.ready ? "is-ready" : "is-warning"}`}>
        <div className="accounts-readiness-status" aria-hidden="true">{readiness?.ready ? "Ready" : "Action"}</div>
        <div>
          <span>Calendar readiness</span>
          <strong>
            {readiness?.ready
              ? `${nextPeriod?.term || "Next term"} ${nextPeriod?.year || ""} is configured`
              : "The next Accounts period needs calendar dates"}
          </strong>
          {readiness?.warnings?.length ? (
            <ul>{readiness.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          ) : (
            <p>{formatDate(nextPeriod?.from)} to {formatDate(nextPeriod?.to)}</p>
          )}
        </div>
      </div>

      <div className="accounts-closing-period">
        <div>
          <span>Closing period</span>
          <strong>{period ? `${period.term} ${period.year}` : "Loading period"}</strong>
          <small>{period?.is_read_only ? "Closed · Owner override available in Quick Entry" : `${period?.days_remaining || 0} calendar day(s) remaining`}</small>
        </div>
        <div className="accounts-closing-progress">
          <span><strong>{completion}%</strong> learners updated</span>
          <div><i style={{ width: `${Math.min(100, completion)}%` }} /></div>
        </div>
      </div>

      <div className="accounts-closing-stats" aria-busy={loading}>
        <article className="is-collected"><span>Collections</span><strong>{loading ? "Loading..." : money.format(Number(summary.collections || 0))}</strong><small>Recorded in this term</small></article>
        <article className="is-balance"><span>Outstanding Balance</span><strong>{loading ? "-" : money.format(Number(summary.outstanding_balance || 0))}</strong><small>Automatically carries forward</small></article>
        <article className="is-carried"><span>Carried Into Term</span><strong>{loading ? "-" : money.format(Number(summary.carried_in || 0))}</strong><small>Previous unpaid balances</small></article>
        <article className="is-untouched"><span>Untouched Learners</span><strong>{loading ? "-" : Number(summary.untouched_learners || 0).toLocaleString("en-UG")}</strong><small>Of {Number(summary.total_learners || 0).toLocaleString("en-UG")} active learners</small></article>
        <article className="is-updated"><span>Updated Learners</span><strong>{loading ? "-" : Number(summary.updated_learners || 0).toLocaleString("en-UG")}</strong><small>Amount or Not Paid recorded</small></article>
      </div>

      <section className="accounts-closing-activity">
        <div className="accounts-closing-section-title">
          <div><span>Finance Team</span><h3>Bursar Activity This Term</h3></div>
          <strong>{data?.bursar_activity?.length || 0}</strong>
        </div>
        {loading ? <div className="accounts-closing-state">Loading bursar activity...</div> : data?.bursar_activity?.length ? (
          <div className="accounts-closing-activity-list">
            {data.bursar_activity.map((staff) => (
              <article key={staff.recorded_by_name}>
                <div className="accounts-closing-avatar" aria-hidden="true">{String(staff.recorded_by_name || "B").trim().slice(0, 1).toUpperCase()}</div>
                <div><strong>{staff.recorded_by_name}</strong><span>{Number(staff.transaction_count || 0)} transaction(s) · {Number(staff.corrections || 0)} correction(s)</span></div>
                <div><strong>{money.format(Number(staff.collected || 0))}</strong><small>{formatTimestamp(staff.last_activity_at)}</small></div>
              </article>
            ))}
          </div>
        ) : <div className="accounts-closing-state">No bursar transactions have been recorded in this term.</div>}
      </section>

      <div className="accounts-rollover-note">
        <strong>Automatic rollover</strong>
        <p>When the Admin Dashboard calendar opens the next term, every remaining learner balance becomes that learner&apos;s opening balance once. The completed term remains available for review and cannot be edited.</p>
      </div>
    </section>
  );
}
