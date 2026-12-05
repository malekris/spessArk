import { useEffect, useId, useRef } from "react";
import "./InAppConfirmationDialog.css";

export default function InAppConfirmationDialog({
  open,
  title,
  message,
  details = [],
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  onConfirm,
  onCancel,
}) {
  const titleId = useId();
  const messageId = useId();
  const cancelButtonRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    cancelButtonRef.current?.focus();
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, open]);

  if (!open) return null;

  return (
    <div className="in-app-confirm-backdrop" onMouseDown={onCancel}>
      <section
        className={`in-app-confirm-dialog is-${tone}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <span className="in-app-confirm-eyebrow">Confirmation required</span>
        <h2 id={titleId}>{title}</h2>
        <p id={messageId}>{message}</p>
        {details.length > 0 && (
          <dl className="in-app-confirm-details">
            {details.map((detail) => (
              <div key={`${detail.label}-${detail.value}`}>
                <dt>{detail.label}</dt>
                <dd>{detail.value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="in-app-confirm-actions">
          <button ref={cancelButtonRef} type="button" className="in-app-confirm-cancel" onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className="in-app-confirm-submit" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}
