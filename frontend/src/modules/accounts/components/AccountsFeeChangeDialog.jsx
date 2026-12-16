import { useEffect, useRef, useState } from "react";

const money = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

export default function AccountsFeeChangeDialog({ details, saving, onCancel, onConfirm }) {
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
      <form className="accounts-action-dialog is-warning" role="alertdialog" aria-modal="true" aria-labelledby="accounts-fee-change-title" onSubmit={(event) => {
        event.preventDefault();
        if (validReason && !saving) onConfirm(reason.trim());
      }}>
        <header>
          <div><span>Protected Fee Setup</span><h2 id="accounts-fee-change-title">Confirm fee change</h2></div>
          <button type="button" aria-label="Close fee change confirmation" disabled={saving} onClick={onCancel}>×</button>
        </header>
        <p className="accounts-action-lead">Changing an existing rate will recalculate learner balances and invalidate any open Quick Entry screens.</p>
        <div className="accounts-fee-change-preview">
          <div><span>Day learners</span><strong>{money.format(Number(details.previous_day_amount || 0))} → {money.format(Number(details.new_day_amount || 0))}</strong></div>
          <div><span>Hostel learners</span><strong>{money.format(Number(details.previous_boarding_amount || 0))} → {money.format(Number(details.new_boarding_amount || 0))}</strong></div>
          <small>{Number(details.recorded_learners || 0)} recorded learner account(s) · {Number(details.affected_learners || 0)} learner balance(s) affected</small>
        </div>
        <label className="accounts-action-field">
          <span>Reason for changing the fees</span>
          <textarea ref={inputRef} rows="3" maxLength="500" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Enter the approved reason for this rate change" />
          <small>{reason.trim().length}/500 · minimum 5 characters</small>
        </label>
        <footer>
          <button type="button" className="accounts-action-cancel" disabled={saving} onClick={onCancel}>Cancel</button>
          <button type="submit" className="accounts-action-danger" disabled={!validReason || saving}>{saving ? "Updating Fees..." : "Confirm Fee Change"}</button>
        </footer>
      </form>
    </div>
  );
}
