import { useCallback, useEffect, useRef, useState } from "react";

export default function useInAppConfirmation() {
  const [request, setRequest] = useState(null);
  const resolverRef = useRef(null);

  const finish = useCallback((approved) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setRequest(null);
    resolve?.(approved);
  }, []);

  const requestConfirmation = useCallback((options = {}) => new Promise((resolve) => {
    resolverRef.current?.(false);
    resolverRef.current = resolve;
    setRequest({
      title: options.title || "Confirm this action",
      message: options.message || "Review the details before continuing.",
      details: Array.isArray(options.details) ? options.details : [],
      confirmLabel: options.confirmLabel || "Confirm",
      cancelLabel: options.cancelLabel || "Cancel",
      tone: options.tone || "danger",
    });
  }), []);

  useEffect(() => () => resolverRef.current?.(false), []);

  return {
    requestConfirmation,
    confirmationProps: {
      open: Boolean(request),
      ...request,
      onConfirm: () => finish(true),
      onCancel: () => finish(false),
    },
  };
}
