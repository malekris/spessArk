import "./AdminWorkspaceTools.css";

export default function RecoveryCenter({
  restorableMarks = 0,
  retiredTeachers = 0,
  archiveGaps = 0,
  backupStatus,
  onOpenMarks,
  onOpenTeachers,
  onOpenPromotions,
  onOpenLibrary,
}) {
  const recoveryItems = [
    {
      title: "Deleted marks recovery",
      count: restorableMarks,
      detail: restorableMarks ? `${restorableMarks} archived mark sets can be reviewed for restoration.` : "No restorable mark sets are waiting.",
      action: "Open marks recovery",
      onClick: onOpenMarks,
      tone: restorableMarks ? "attention" : "clear",
    },
    {
      title: "Retired teacher accounts",
      count: retiredTeachers,
      detail: retiredTeachers ? `${retiredTeachers} retired accounts remain preserved for handover or cleanup.` : "No retired teacher accounts are waiting.",
      action: "Review retired teachers",
      onClick: onOpenTeachers,
      tone: retiredTeachers ? "watch" : "clear",
    },
    {
      title: "Promotion rollback",
      count: null,
      detail: "Preview and reverse a selected class and stream promotion from the guarded promotion workflow.",
      action: "Open rollback tools",
      onClick: onOpenPromotions,
      tone: "protected",
    },
    {
      title: "Forever Library preservation",
      count: archiveGaps,
      detail: archiveGaps ? `${archiveGaps} streams still have required report archive gaps.` : "Required report shelves are preserved through the current term.",
      action: "Open Forever Library",
      onClick: onOpenLibrary,
      tone: archiveGaps ? "attention" : "clear",
    },
  ];

  return (
    <div className="recovery-center">
      <div className="recovery-center-status">
        <div>
          <span>Protected backup path</span>
          <strong>{backupStatus?.backgroundJobEnabled ? "Scheduled worker active" : "Resilient manual mode"}</strong>
        </div>
        <p>Recovery actions remain inside their original modules, with previews and password confirmation preserved.</p>
      </div>
      <div className="recovery-center-list">
        {recoveryItems.map((item) => (
          <div className={`recovery-center-row is-${item.tone}`} key={item.title}>
            <span className="recovery-center-marker" aria-hidden="true" />
            <div>
              <strong>{item.title}</strong>
              <small>{item.detail}</small>
            </div>
            {item.count !== null && <b>{item.count}</b>}
            <button type="button" onClick={item.onClick}>{item.action}</button>
          </div>
        ))}
      </div>
    </div>
  );
}
