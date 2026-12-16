import { useEffect, useRef, useState } from "react";

const money = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

export default function AccountsCorrectionConfirmDialog({ rows, saving, onCancel, onConfirm }) {
  const inputRef = useRef(null);
  const [reason, setReason] = useState("");
  const validReason = reason.trim().length >= 5;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    const onKeyDown = (event) => event.key === "Escape" && !saving && onCancel();
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onCancel, saving]);

  return (
    <div className="accounts-action-overlay" role="presentation">
      <form className="accounts-action-dialog is-warning" role="alertdialog" aria-modal="true" aria-labelledby="accounts-correction-title" onSubmit={(event) => {
        event.preventDefault();
        if (validReason && !saving) onConfirm(reason.trim());
      }}>
        <header>
          <div><span>Owner Approval</span><h2 id="accounts-correction-title">Confirm payment correction</h2></div>
          <button type="button" aria-label="Close correction confirmation" disabled={saving} onClick={onCancel}>×</button>
        </header>
        <p className="accounts-action-lead">This will lower or clear a recorded learner payment. The reason will be attached permanently to the transaction history.</p>
        <div className="accounts-correction-preview">
          {rows.slice(0, 5).map((row) => (
            <div key={`${row.learner_level}-${row.id}`}>
              <strong>{row.learner_name}</strong>
              <span>{money.format(Number(row.original_amount_paid || 0))} → {row.amount_paid === "" ? "Cleared" : money.format(Number(row.amount_paid || 0))}</span>
            </div>
          ))}
          {rows.length > 5 ? <small>And {rows.length - 5} more correction(s)</small> : null}
        </div>
        <label className="accounts-action-field">
          <span>Correction reason</span>
          <textarea ref={inputRef} rows="3" maxLength="500" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain why the recorded total is being changed" />
          <small>{reason.trim().length}/500 · minimum 5 characters</small>
        </label>
        <footer>
          <button type="button" className="accounts-action-cancel" disabled={saving} onClick={onCancel}>Keep Existing Amount</button>
          <button type="submit" className="accounts-action-danger" disabled={!validReason || saving}>{saving ? "Saving Correction..." : "Approve Correction"}</button>
        </footer>
      </form>
    </div>
  );
}
