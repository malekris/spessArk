const PORTAL_VIEWS = [
  {
    id: "quick-entry",
    eyebrow: "Daily work",
    title: "Quick Entry",
    description: "Find learners and record term payments.",
  },
  {
    id: "insights",
    eyebrow: "Financial intelligence",
    title: "Insights",
    description: "Review collections, balances and staff activity.",
  },
  {
    id: "receipts",
    eyebrow: "Payment documents",
    title: "Receipts",
    description: "Search and print posted payment receipts.",
  },
  {
    id: "reconciliation",
    eyebrow: "Daily control",
    title: "Reconciliation",
    description: "Balance posted collections against money counted.",
    ownerOnly: true,
  },
  {
    id: "corrections",
    eyebrow: "Owner review",
    title: "Correction Inbox",
    description: "Review every reduced or cleared payment.",
    ownerOnly: true,
  },
  {
    id: "arrears",
    eyebrow: "Debt aging",
    title: "Arrears Aging",
    description: "See balances by how many terms they have remained.",
    ownerOnly: true,
  },
  {
    id: "tracker",
    eyebrow: "Owner oversight",
    title: "Fees Tracker",
    description: "Track updated and untouched learners by class.",
    ownerOnly: true,
  },
  {
    id: "closing",
    eyebrow: "Rollover control",
    title: "Term Close",
    description: "Check balances, untouched learners and calendar readiness.",
    ownerOnly: true,
  },
  {
    id: "fee-history",
    eyebrow: "Rate controls",
    title: "Fee History",
    description: "Review protected fee setup changes.",
    ownerOnly: true,
  },
  {
    id: "team",
    eyebrow: "Finance security",
    title: "Team & Access",
    description: "Approve and manage bursar accounts.",
    ownerOnly: true,
  },
  {
    id: "audit",
    eyebrow: "Account history",
    title: "Audit",
    description: "Review sign-ins and saved financial actions.",
    ownerOnly: true,
  },
];

export default function AccountsPortalNav({ activeView, canAudit, onChange }) {
  const visibleViews = PORTAL_VIEWS.filter((view) => {
    return !view.ownerOnly || canAudit;
  });

  return (
    <nav className="accounts-portal-nav" aria-label="SPESS Accounts sections">
      {visibleViews.map((view, index) => {
        const active = activeView === view.id;
        return (
          <button
            key={view.id}
            type="button"
            className={`accounts-portal-card is-${view.id} ${active ? "is-active" : ""}`}
            aria-expanded={active}
            aria-controls={`accounts-${view.id}-panel`}
            onClick={() => onChange(active ? null : view.id)}
          >
            <span className="accounts-portal-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
            <span className="accounts-portal-copy">
              <small>{view.eyebrow}</small>
              <strong>{view.title}</strong>
              <span>{view.description}</span>
            </span>
            <span className="accounts-portal-arrow" aria-hidden="true">{active ? "−" : "+"}</span>
          </button>
        );
      })}
    </nav>
  );
}
