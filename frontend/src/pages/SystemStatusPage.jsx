import { useCallback, useEffect, useMemo, useState } from "react";
import badge from "../assets/badge.png";
import "./SystemStatusPage.css";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const REFRESH_INTERVAL_MS = 60_000;

const STATUS_LABELS = {
  operational: "Operational",
  degraded: "Degraded",
  maintenance: "Maintenance",
  outage: "Outage",
  unknown: "Unknown",
};

const OVERALL_COPY = {
  operational: {
    title: "All systems operational",
    detail: "SPESS digital services are available.",
  },
  degraded: {
    title: "Some systems need attention",
    detail: "Core services are responding, but one or more portals have limited availability.",
  },
  maintenance: {
    title: "Planned maintenance is active",
    detail: "One service is intentionally paused while the rest of the platform remains available.",
  },
  outage: {
    title: "Service interruption detected",
    detail: "One or more shared services are currently unavailable.",
  },
  unknown: {
    title: "Status could not be confirmed",
    detail: "The public status service did not respond. Please try again shortly.",
  },
};

const PORTAL_LINKS = {
  ark: "/ark",
  vine: "/vine/enter",
  boarding: "/ark/boarding-login",
  accounts: "/ark/accounts-login",
};

const MONOGRAMS = {
  ark: "AR",
  vine: "VI",
  boarding: "BO",
  accounts: "AC",
};

const formatCheckedAt = (value) => {
  if (!value) return "Awaiting first check";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Recently checked";
  return new Intl.DateTimeFormat("en-UG", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
};

function StatusBadge({ status = "unknown" }) {
  const safeStatus = STATUS_LABELS[status] ? status : "unknown";
  return (
    <span className={`system-status-badge is-${safeStatus}`}>
      <span aria-hidden="true" />
      {STATUS_LABELS[safeStatus]}
    </span>
  );
}

export default function SystemStatusPage() {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const loadStatus = useCallback(async ({ background = false } = {}) => {
    if (background) setRefreshing(true);
    else setLoading(true);

    try {
      const response = await fetch(`${API_BASE}/api/status`, { cache: "no-store" });
      if (!response.ok) throw new Error("Status service unavailable");
      const data = await response.json();
      setSnapshot(data);
      setError("");
    } catch (requestError) {
      setError(requestError?.message || "Status service unavailable");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    document.title = "SPESS System Status";
    loadStatus();
    const refreshTimer = window.setInterval(
      () => loadStatus({ background: true }),
      REFRESH_INTERVAL_MS
    );
    return () => window.clearInterval(refreshTimer);
  }, [loadStatus]);

  const overallStatus = snapshot?.overall || "unknown";
  const overallCopy = OVERALL_COPY[overallStatus] || OVERALL_COPY.unknown;
  const activeNotices = useMemo(
    () =>
      (snapshot?.services || []).filter(
        (service) => service.status !== "operational"
      ),
    [snapshot]
  );

  return (
    <main className="system-status-page">
      <header className="system-status-nav">
        <a href="/" className="system-status-brand" aria-label="St. Phillip's homepage">
          <img src={badge} alt="" />
          <span>
            <strong>SPESS Status</strong>
            <small>Public service health</small>
          </span>
        </a>
        <a href="/" className="system-status-home-link">Homepage</a>
      </header>

      <div className="system-status-shell">
        <section className={`system-status-summary is-${overallStatus}`} aria-live="polite">
          <div className="system-status-summary-copy">
            <StatusBadge status={overallStatus} />
            <h1>{loading && !snapshot ? "Checking SPESS systems" : overallCopy.title}</h1>
            <p>{loading && !snapshot ? "Running a live availability check." : overallCopy.detail}</p>
          </div>
          <div className="system-status-summary-meta">
            <span>Last checked</span>
            <strong>{formatCheckedAt(snapshot?.checkedAt)}</strong>
            <button
              type="button"
              onClick={() => loadStatus({ background: true })}
              disabled={loading || refreshing}
            >
              {refreshing ? "Checking..." : "Refresh status"}
            </button>
          </div>
        </section>

        {error && (
          <div className="system-status-error" role="alert">
            Live checks could not be refreshed. The last available result is shown where possible.
          </div>
        )}

        <section className="system-status-section" aria-labelledby="service-status-title">
          <div className="system-status-section-head">
            <div>
              <span>Service availability</span>
              <h2 id="service-status-title">School platforms</h2>
            </div>
            <p>Automatic checks run every minute.</p>
          </div>

          <div className="system-status-grid">
            {(snapshot?.services || []).map((service) => (
              <article className="system-status-card" key={service.id}>
                <div className={`system-status-monogram is-${service.status}`} aria-hidden="true">
                  {MONOGRAMS[service.id] || "SP"}
                </div>
                <div className="system-status-card-copy">
                  <h3>{service.name}</h3>
                  <p>{service.detail}</p>
                </div>
                <StatusBadge status={service.status} />
                {PORTAL_LINKS[service.id] && (
                  <a href={PORTAL_LINKS[service.id]}>Open portal</a>
                )}
              </article>
            ))}

            {!snapshot && ["ark", "vine", "boarding", "accounts"].map((id) => (
              <article className="system-status-card" key={id}>
                <div className="system-status-monogram is-unknown" aria-hidden="true">
                  {MONOGRAMS[id]}
                </div>
                <div className="system-status-card-copy">
                  <h3>{id === "ark" ? "SPESS ARK" : id === "vine" ? "SPESS VINE" : id === "boarding" ? "Boarding Portal" : "SPESS Accounts"}</h3>
                  <p>{loading ? "Checking live status" : "Live status unavailable"}</p>
                </div>
                <StatusBadge status="unknown" />
              </article>
            ))}
          </div>
        </section>

        {activeNotices.length > 0 && (
          <section className="system-status-notices" aria-labelledby="status-notices-title">
            <div className="system-status-section-head">
              <div>
                <span>Current notices</span>
                <h2 id="status-notices-title">Service attention</h2>
              </div>
            </div>
            {activeNotices.map((notice) => (
              <div className={`system-status-notice is-${notice.status}`} key={notice.id}>
                <strong>{notice.name}</strong>
                <span>{notice.detail}</span>
              </div>
            ))}
          </section>
        )}

        <section className="system-status-infrastructure" aria-labelledby="infrastructure-title">
          <div className="system-status-section-head">
            <div>
              <span>Infrastructure</span>
              <h2 id="infrastructure-title">Core connectivity</h2>
            </div>
            {snapshot && <p>API response: {snapshot.responseTimeMs} ms</p>}
          </div>
          <div className="system-status-infrastructure-list">
            {(snapshot?.infrastructure || []).map((service) => (
              <div key={service.id}>
                <span>{service.name}</span>
                <StatusBadge status={service.status} />
              </div>
            ))}
          </div>
        </section>
      </div>

      <footer className="system-status-footer">
        <span>St. Phillip&apos;s Equatorial Secondary School</span>
        <span>No sign-in is required to view this page.</span>
      </footer>
    </main>
  );
}
