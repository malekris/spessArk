import "./AdminWorkspaceTools.css";

const ToolList = ({ title, empty, tools, pinnedIds, onOpen, onTogglePin }) => (
  <section className="admin-tool-shelf-section" aria-label={title}>
    <header>
      <h3>{title}</h3>
      <span>{tools.length}</span>
    </header>
    {tools.length ? (
      <div className="admin-tool-shelf-list">
        {tools.map((tool) => {
          const pinned = pinnedIds.includes(tool.title);
          return (
            <div className="admin-tool-shelf-row" key={`${title}-${tool.title}`}>
              <button type="button" className="admin-tool-shelf-open" onClick={() => onOpen(tool)}>
                <strong>{tool.title}</strong>
                <small>{tool.subtitle}</small>
              </button>
              <button
                type="button"
                className={`admin-tool-pin ${pinned ? "is-pinned" : ""}`}
                onClick={() => onTogglePin(tool.title)}
                aria-label={`${pinned ? "Unpin" : "Pin"} ${tool.title}`}
                title={`${pinned ? "Unpin" : "Pin"} ${tool.title}`}
              >
                {pinned ? "Pinned" : "Pin"}
              </button>
            </div>
          );
        })}
      </div>
    ) : (
      <p className="admin-tool-shelf-empty">{empty}</p>
    )}
  </section>
);

export default function PinnedRecentTools({ pinnedTools, recentTools, pinnedIds, onOpen, onTogglePin }) {
  return (
    <div className="admin-tool-shelf">
      <ToolList
        title="Pinned Tools"
        empty="Pin frequently used tools from the dashboard cards below."
        tools={pinnedTools}
        pinnedIds={pinnedIds}
        onOpen={onOpen}
        onTogglePin={onTogglePin}
      />
      <ToolList
        title="Recent Tools"
        empty="Tools you open will appear here automatically."
        tools={recentTools}
        pinnedIds={pinnedIds}
        onOpen={onOpen}
        onTogglePin={onTogglePin}
      />
    </div>
  );
}
