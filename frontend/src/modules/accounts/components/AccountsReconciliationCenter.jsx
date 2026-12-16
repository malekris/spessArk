import { useCallback, useEffect, useState } from "react";
import { accountsRequest } from "../api";
import { formatMoneyInput, normalizeMoneyInput } from "../moneyInput";

const money = new Intl.NumberFormat("en-UG", { style: "currency", currency: "UGX", maximumFractionDigits: 0 });

export default function AccountsReconciliationCenter({ refreshKey = 0, onSaved }) {
  const [data, setData] = useState(null);
  const [actualAmount, setActualAmount] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const body = await accountsRequest("/reconciliation");
      setData(body);
      setActualAmount(body.today_entry?.actual_amount == null ? "" : String(body.today_entry.actual_amount));
      setNote(body.today_entry?.note || "");
      setError("");
    } catch (requestError) {
      setError(requestError.message);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const save = async (event) => {
    event.preventDefault();
    try {
      setSaving(true);
      await accountsRequest("/reconciliation", {
        method: "POST",
        body: JSON.stringify({ date: data.today, actual_amount: actualAmount, note }),
      });
      await load();
      onSaved?.();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };

  const projectedVariance = Number(actualAmount || 0) - Number(data?.system_amount || 0);
  return (
    <section className="accounts-tool-panel" id="accounts-reconciliation-panel">
      <header className="accounts-tool-header"><div><span>Daily control</span><h2>Reconciliation Center</h2><p>Compare posted collections with the money counted by the finance office.</p></div></header>
      {error ? <div className="accounts-tool-error">{error}</div> : null}
      <div className="accounts-tool-stats">
        <article><span>Net posted collections</span><strong>{money.format(Number(data?.system_amount || 0))}</strong><small>{Number(data?.transaction_count || 0)} receipt(s) today, after corrections</small></article>
        <article><span>Counted amount</span><strong>{actualAmount === "" ? "Not entered" : money.format(Number(actualAmount || 0))}</strong><small>{data?.today || "Today"}</small></article>
        <article className={projectedVariance === 0 ? "is-good" : "is-warning"}><span>Projected variance</span><strong>{money.format(projectedVariance)}</strong><small>{projectedVariance === 0 ? "Balanced" : projectedVariance < 0 ? "Shortage" : "Overage"}</small></article>
      </div>
      <form className="accounts-reconciliation-form" onSubmit={save}>
        <label><span>Money counted today</span><div className="accounts-money-input"><b>UGX</b><input type="text" inputMode="numeric" value={formatMoneyInput(actualAmount)} onChange={(event) => setActualAmount(normalizeMoneyInput(event.target.value))} /></div></label>
        <label><span>Reconciliation note</span><textarea rows="2" maxLength="500" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional explanation for a shortage or overage" /></label>
        <button type="submit" disabled={saving || actualAmount === ""}>{saving ? "Saving..." : "Save Reconciliation"}</button>
      </form>
      <div className="accounts-tool-history">
        <h3>Recent closings</h3>
        {(data?.history || []).length ? data.history.map((entry) => (
          <article key={entry.id}><strong>{entry.reconciliation_date}</strong><span>System {money.format(Number(entry.system_amount || 0))} · Counted {money.format(Number(entry.actual_amount || 0))}</span><b className={Number(entry.variance || 0) === 0 ? "is-good" : "is-warning"}>{money.format(Number(entry.variance || 0))}</b><small>{entry.reconciled_by}{entry.note ? ` · ${entry.note}` : ""}</small></article>
        )) : <div className="accounts-empty-state">No reconciliation has been saved this term.</div>}
      </div>
    </section>
  );
}
