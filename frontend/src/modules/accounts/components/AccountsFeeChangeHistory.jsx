import { useEffect, useState } from "react";
import { accountsRequest } from "../api";

const money = new Intl.NumberFormat("en-UG", { style: "currency", currency: "UGX", maximumFractionDigits: 0 });
const formatDate = (value) => new Date(value).toLocaleString("en-GB", { timeZone: "Africa/Kampala", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function AccountsFeeChangeHistory({ refreshKey = 0 }) {
  const [changes, setChanges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    accountsRequest("/fee-change-history").then((body) => { if (active) { setChanges(body.changes || []); setError(""); } }).catch((requestError) => { if (active) setError(requestError.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  return (
    <section className="accounts-tool-panel" id="accounts-fee-history-panel">
      <header className="accounts-tool-header"><div><span>Protected setup history</span><h2>Fee-change History</h2><p>Every initial setup and approved rate change is retained here.</p></div><strong>{changes.length}</strong></header>
      {error ? <div className="accounts-tool-error">{error}</div> : null}
      {loading ? <div className="accounts-empty-state">Loading fee history...</div> : changes.length ? (
        <div className="accounts-fee-history-list">
          {changes.map((change) => {
            const initial = change.previous_day_amount === null && change.previous_boarding_amount === null;
            return <article key={change.id}><div><small>{change.term} {change.academic_year} · {change.class_level} {change.stream}</small><strong>{initial ? "Initial fee setup" : "Fee rates changed"}</strong><span>{formatDate(change.created_at)} · {change.changed_by}</span></div><div className="accounts-fee-history-values"><span>Day <strong>{initial ? money.format(Number(change.new_day_amount || 0)) : `${money.format(Number(change.previous_day_amount || 0))} → ${money.format(Number(change.new_day_amount || 0))}`}</strong></span><span>Hostel <strong>{initial ? money.format(Number(change.new_boarding_amount || 0)) : `${money.format(Number(change.previous_boarding_amount || 0))} → ${money.format(Number(change.new_boarding_amount || 0))}`}</strong></span></div><p>{change.reason}</p></article>;
          })}
        </div>
      ) : <div className="accounts-empty-state">No fee setup history has been recorded yet.</div>}
    </section>
  );
}
