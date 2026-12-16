import { useEffect, useMemo, useState } from "react";
import { accountsRequest } from "../api";

const money = new Intl.NumberFormat("en-UG", { style: "currency", currency: "UGX", maximumFractionDigits: 0 });

export default function AccountsArrearsAging({ refreshKey = 0, onSelectLearner }) {
  const [data, setData] = useState({ summary: {}, learners: [] });
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    accountsRequest("/arrears-aging").then((body) => { if (active) { setData(body); setError(""); } }).catch((requestError) => { if (active) setError(requestError.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  const learners = useMemo(() => data.learners.filter((learner) => learner.learner_name.toLowerCase().includes(query.trim().toLowerCase())), [data.learners, query]);
  const summary = data.summary || {};
  return (
    <section className="accounts-tool-panel" id="accounts-arrears-panel">
      <header className="accounts-tool-header"><div><span>Outstanding debt</span><h2>Arrears Aging</h2><p>Balances are aged by term, with each payment clearing the oldest fee first.</p></div><strong>{Number(summary.learners || 0)}</strong></header>
      <div className="accounts-aging-grid">
        <article><span>Total arrears</span><strong>{money.format(Number(summary.total || 0))}</strong></article>
        <article className="is-current"><span>Current term</span><strong>{money.format(Number(summary.current || 0))}</strong></article>
        <article className="is-one"><span>1 term old</span><strong>{money.format(Number(summary.one_term || 0))}</strong></article>
        <article className="is-two"><span>2 terms old</span><strong>{money.format(Number(summary.two_terms || 0))}</strong></article>
        <article className="is-three"><span>3+ terms old</span><strong>{money.format(Number(summary.three_plus_terms || 0))}</strong></article>
      </div>
      <div className="accounts-tool-search"><input type="search" value={query} placeholder="Find learner with arrears" onChange={(event) => setQuery(event.target.value)} /></div>
      {error ? <div className="accounts-tool-error">{error}</div> : null}
      {loading ? <div className="accounts-empty-state">Calculating arrears...</div> : learners.length ? (
        <div className="accounts-aging-list">
          {learners.map((learner) => <button type="button" key={`${learner.learner_level}-${learner.learner_id}`} onClick={() => onSelectLearner?.({ ...learner, id: learner.learner_id })}><span><strong>{learner.learner_name}</strong><small>{learner.class_level} {learner.stream} · {learner.residence_type === "Boarding" ? "Hostel" : "Day"}</small></span><span><strong>{money.format(Number(learner.total || 0))}</strong><small>{Number(learner.three_plus_terms || 0) > 0 ? "Includes 3+ term arrears" : Number(learner.two_terms || 0) > 0 ? "Includes 2-term arrears" : "Recent balance"}</small></span></button>)}
        </div>
      ) : <div className="accounts-empty-state">No arrears match this view.</div>}
    </section>
  );
}
