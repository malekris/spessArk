import { useMemo, useState } from "react";
import "./AdminProductivityTools.css";

const FILTERS = [
  { value: "all", label: "All issues" },
  { value: "learner", label: "Learners" },
  { value: "teacher", label: "Teachers" },
  { value: "duplicate", label: "Duplicates" },
];

export default function DataQualityScanner({ scan, onReviewTarget }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const issues = useMemo(() => Array.isArray(scan?.issues) ? scan.issues : [], [scan]);

  const visibleIssues = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return issues.filter((issue) => {
      const categoryMatches = filter === "all" || issue.category === filter;
      const queryMatches = !normalizedQuery || [issue.title, issue.label, issue.detail]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
      return categoryMatches && queryMatches;
    });
  }, [filter, issues, query]);

  return (
    <div className="data-quality-scanner">
      <div className="data-quality-summary">
        <div className="data-quality-score">
          <span>Register quality</span>
          <strong>{scan?.score ?? 0}%</strong>
          <small>{scan?.totalAffected || 0} of {scan?.totalRecords || 0} live records need review</small>
        </div>
        <div className="data-quality-stat is-danger">
          <span>High priority</span>
          <strong>{scan?.highPriority || 0}</strong>
        </div>
        <div className="data-quality-stat">
          <span>Learners affected</span>
          <strong>{scan?.affectedLearners || 0}</strong>
        </div>
        <div className="data-quality-stat">
          <span>Teachers affected</span>
          <strong>{scan?.affectedTeachers || 0}</strong>
        </div>
        <div className="data-quality-stat is-warning">
          <span>Duplicate groups</span>
          <strong>{scan?.duplicateGroups || 0}</strong>
        </div>
      </div>

      <div className="data-quality-toolbar">
        <div className="data-quality-filters" aria-label="Data quality issue filters">
          {FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={filter === option.value ? "is-active" : ""}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <label className="data-quality-search">
          <span>Search issues</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Learner, teacher, field..."
          />
        </label>
      </div>

      <div className="data-quality-list">
        {visibleIssues.length ? visibleIssues.map((issue) => (
          <div className={`data-quality-row is-${issue.severity}`} key={issue.id}>
            <span className="data-quality-marker" aria-hidden="true" />
            <div className="data-quality-copy">
              <div>
                <strong>{issue.title}</strong>
                <span>{issue.label}</span>
              </div>
              <small>{issue.detail}</small>
            </div>
            <button type="button" onClick={() => onReviewTarget?.(issue.target)}>
              Review record
            </button>
          </div>
        )) : (
          <div className="data-quality-empty">
            {issues.length ? "No issues match this filter." : "No data quality issues were found in the live registers."}
          </div>
        )}
      </div>
    </div>
  );
}
