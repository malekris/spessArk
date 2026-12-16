import { useCallback, useEffect, useState } from "react";
import { accountsRequest } from "../api";

const money = new Intl.NumberFormat("en-UG", { style: "currency", currency: "UGX", maximumFractionDigits: 0 });
const formatDate = (value) => new Date(value).toLocaleString("en-GB", { timeZone: "Africa/Kampala", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function AccountsCorrectionInbox({ refreshKey = 0, onReviewed }) {
  const [status, setStatus] = useState("open");
  const [corrections, setCorrections] = useState([]);
  const [reviewing, setReviewing] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const body = await accountsRequest(`/correction-inbox?status=${status}`);
      setCorrections(body.corrections || []);
      setError("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const markReviewed = async (entry) => {
    try {
      setSavingId(entry.id);
      await accountsRequest(`/correction-inbox/${entry.id}/review`, {
        method: "PATCH",
        body: JSON.stringify({ note: reviewing === entry.id ? note : "" }),
      });
      setNote("");
      setReviewing(null);
      await load();
      setSavingId(null);
      onReviewed?.();
    } catch (requestError) {
      setError(requestError.message);
      setSavingId(null);
    }
  };

  return (
    <section className="accounts-tool-panel" id="accounts-corrections-panel">
      <header className="accounts-tool-header"><div><span>Owner review</span><h2>Correction Inbox</h2><p>Every reduced or cleared payment remains here until the Owner reviews it.</p></div><strong>{corrections.length}</strong></header>
      <div className="accounts-segmented-control" role="group" aria-label="Correction status">
        {["open", "reviewed", "all"].map((option) => <button key={option} type="button" className={status === option ? "is-active" : ""} onClick={() => setStatus(option)}>{option === "all" ? "All" : option === "open" ? "Needs Review" : "Reviewed"}</button>)}
      </div>
      {error ? <div className="accounts-tool-error">{error}</div> : null}
      {loading ? <div className="accounts-empty-state">Loading corrections...</div> : corrections.length ? (
        <div className="accounts-correction-inbox-list">
          {corrections.map((entry) => (
            <article key={entry.id} className={entry.review_status === "reviewed" ? "is-reviewed" : ""}>
              <div className="accounts-correction-title"><div><small>{entry.class_level} {entry.stream}</small><strong>{entry.learner_name}</strong><span>{formatDate(entry.created_at)} · {entry.recorded_by_name}</span></div><b>{entry.transaction_type === "payment_cleared" ? "Cleared" : `${money.format(Math.abs(Number(entry.amount_change || 0)))} reduction`}</b></div>
              <p><strong>Reason:</strong> {entry.reason || "No reason recorded"}</p>
              {entry.review_status === "reviewed" ? <small>Reviewed by {entry.reviewed_by} · {formatDate(entry.reviewed_at)}{entry.review_note ? ` · ${entry.review_note}` : ""}</small> : (
                <div className="accounts-correction-review"><input type="text" maxLength="500" value={reviewing === entry.id ? note : ""} placeholder="Optional review note" onFocus={() => { if (reviewing !== entry.id) setNote(""); setReviewing(entry.id); }} onChange={(event) => { setReviewing(entry.id); setNote(event.target.value); }} /><button type="button" disabled={savingId === entry.id} onClick={() => markReviewed(entry)}>{savingId === entry.id ? "Saving..." : "Mark Reviewed"}</button></div>
              )}
            </article>
          ))}
        </div>
      ) : <div className="accounts-empty-state">No corrections are waiting in this view.</div>}
    </section>
  );
}
