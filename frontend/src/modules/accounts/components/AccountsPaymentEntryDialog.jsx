import { useEffect, useRef, useState } from "react";
import { formatMoneyInput, normalizeMoneyInput } from "../moneyInput";

const money = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

export default function AccountsPaymentEntryDialog({
  learner,
  currentPaid,
  totalDue,
  onApply,
  onClose,
}) {
  const inputRef = useRef(null);
  const [installment, setInstallment] = useState("");
  const amount = Number(installment || 0);
  const nextTotal = Number(currentPaid || 0) + amount;
  const remaining = Math.max(0, Number(totalDue || 0) - nextTotal);
  const overpayment = Math.max(0, nextTotal - Number(totalDue || 0));

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    const onKeyDown = (event) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const submit = (event) => {
    event.preventDefault();
    if (amount <= 0 || overpayment > 0) return;
    onApply(String(nextTotal));
  };

  return (
    <div className="accounts-action-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="accounts-action-dialog" role="dialog" aria-modal="true" aria-labelledby="accounts-payment-entry-title" onSubmit={submit}>
        <header>
          <div><span>Payment Posting</span><h2 id="accounts-payment-entry-title">Add installment</h2></div>
          <button type="button" aria-label="Close payment entry" onClick={onClose}>×</button>
        </header>

        <div className="accounts-action-learner">
          <strong>{learner.learner_name}</strong>
          <span>{learner.class_level} {learner.stream} · {learner.residence_type === "Boarding" ? "Hostel" : "Day"}</span>
        </div>

        <div className="accounts-action-summary">
          <div><span>Current term total</span><strong>{money.format(Number(currentPaid || 0))}</strong></div>
          <div><span>Total due</span><strong>{money.format(Number(totalDue || 0))}</strong></div>
        </div>

        <label className="accounts-action-field">
          <span>Amount received now</span>
          <div className="accounts-money-input">
            <b>UGX</b>
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9,]*"
              autoComplete="off"
              value={formatMoneyInput(installment)}
              onChange={(event) => setInstallment(normalizeMoneyInput(event.target.value))}
            />
          </div>
        </label>

        <div className={`accounts-action-result ${overpayment > 0 ? "is-error" : ""}`}>
          <div><span>New term total</span><strong>{money.format(nextTotal)}</strong></div>
          <div><span>{overpayment > 0 ? "Above amount due" : "Balance after payment"}</span><strong>{money.format(overpayment || remaining)}</strong></div>
        </div>

        {overpayment > 0 ? <p className="accounts-action-warning">This installment is higher than the learner&apos;s remaining balance.</p> : null}
        <p className="accounts-action-note">The installment is added to the current term total. Save Accounts afterward to post it to the ledger.</p>

        <footer>
          <button type="button" className="accounts-action-cancel" onClick={onClose}>Cancel</button>
          <button type="submit" className="accounts-action-confirm" disabled={amount <= 0 || overpayment > 0}>Add Payment</button>
        </footer>
      </form>
    </div>
  );
}
