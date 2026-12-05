import { useEffect, useMemo, useRef, useState } from "react";
import { filterAdminCommands } from "./adminCommandSearchUtils";
import "./AdminProductivityTools.css";

export default function AdminCommandSearch({ commands = [], onClose }) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const results = useMemo(() => filterAdminCommands(commands, query), [commands, query]);
  const safeActiveIndex = Math.min(activeIndex, Math.max(0, results.length - 1));

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const runCommand = (command) => {
    if (!command) return;
    onClose?.();
    window.requestAnimationFrame(() => command.onRun?.());
  };

  const handleKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose?.();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => Math.min(current + 1, results.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      runCommand(results[safeActiveIndex]);
    }
  };

  return (
    <div className="admin-command-backdrop" onMouseDown={onClose}>
      <section
        className="admin-command-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-command-title"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <header className="admin-command-header">
          <div>
            <span>Global navigation</span>
            <h2 id="admin-command-title">Command Search</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close command search">Close</button>
        </header>
        <label className="admin-command-input-shell">
          <span aria-hidden="true">Search</span>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Open marks, Accounts, teachers, reports..."
            aria-label="Search admin commands"
          />
          <kbd>Esc</kbd>
        </label>

        <div className="admin-command-results" role="listbox" aria-label="Admin commands">
          {results.length ? results.map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={index === safeActiveIndex}
              className={index === safeActiveIndex ? "is-active" : ""}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => runCommand(command)}
            >
              <span className="admin-command-result-copy">
                <strong>{command.label}</strong>
                <small>{command.description}</small>
              </span>
              <span className="admin-command-result-meta">
                {command.badge ? <b>{command.badge}</b> : null}
                <em>{command.group}</em>
              </span>
            </button>
          )) : (
            <div className="admin-command-empty">No admin command matches “{query}”.</div>
          )}
        </div>
        <footer className="admin-command-footer">
          <span>Arrow keys to move</span>
          <span>Enter to open</span>
          <span>Esc to close</span>
        </footer>
      </section>
    </div>
  );
}
