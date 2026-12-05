export default function GlobalCommandSearchCard({ commands = [], shortcut, onOpen }) {
  const workspaceCount = new Set(commands.map((command) => command.group).filter(Boolean)).size;

  return (
    <article className="admin-ops-card admin-ops-card-utility admin-ops-command-card">
      <div className="admin-ops-card-head">
        <div>
          <h3>Global Command Search</h3>
          <p>One command surface for dashboard tools, portals, reports, settings, and operational actions.</p>
        </div>
        <span className="admin-ops-badge admin-ops-badge-green">Ready</span>
      </div>

      <div className="admin-ops-utility-hero">
        <div className="admin-ops-utility-icon admin-ops-utility-icon-database" aria-hidden="true">CMD</div>
        <div className="admin-ops-utility-copy">
          <strong>Admin Command Palette</strong>
          <span>Search by tool name, workflow, portal, or operational keyword.</span>
        </div>
      </div>

      <div className="admin-ops-kpi-grid admin-ops-utility-kpis">
        <div className="admin-ops-kpi admin-ops-utility-kpi">
          <span>Commands</span>
          <strong>{commands.length}</strong>
          <small>Live indexed actions</small>
        </div>
        <div className="admin-ops-kpi admin-ops-utility-kpi">
          <span>Workspaces</span>
          <strong>{workspaceCount}</strong>
          <small>Grouped destinations</small>
        </div>
        <div className="admin-ops-kpi admin-ops-utility-kpi">
          <span>Shortcut</span>
          <strong>{shortcut}</strong>
          <small>Available anywhere here</small>
        </div>
      </div>

      <div className="admin-ops-actions admin-ops-utility-actions">
        <button type="button" className="primary-btn" onClick={onOpen}>
          Open Command Search
        </button>
      </div>
    </article>
  );
}
