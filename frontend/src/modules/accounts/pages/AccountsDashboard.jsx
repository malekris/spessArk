import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ACCOUNTS_IDLE_EXPIRY_KEY,
  ACCOUNTS_LOGOUT_SIGNAL_KEY,
  accountsRequest,
  clearAccountsAuth,
  getAccountsToken,
  getAccountsUser,
  readAccountsIdleExpiry,
  setAccountsUser,
  writeAccountsIdleExpiry,
} from "../api";
import useIdleSessionPrompt from "../../../hooks/useIdleSessionPrompt";
import { isMobileSessionDevice } from "../../../utils/deviceSession";
import AccountsAuditPanel from "../components/AccountsAuditPanel";
import AccountsBursarActivitySummary from "../components/AccountsBursarActivitySummary";
import AccountsCorrectionAlerts from "../components/AccountsCorrectionAlerts";
import AccountsFundsSummary from "../components/AccountsFundsSummary";
import AccountsFeesUpdateTracker from "../components/AccountsFeesUpdateTracker";
import AccountsIdleWarning from "../components/AccountsIdleWarning";
import AccountsLearnerHistoryModal from "../components/AccountsLearnerHistoryModal";
import AccountsOutstandingBalances from "../components/AccountsOutstandingBalances";
import AccountsPortalNav from "../components/AccountsPortalNav";
import AccountsRecentTransactions from "../components/AccountsRecentTransactions";
import AccountsRegisterPdfButton from "../components/AccountsRegisterPdfButton";
import AccountsSettingsDrawer from "../components/AccountsSettingsDrawer";
import AccountsTermClosingSummary from "../components/AccountsTermClosingSummary";
import AccountsTodayCollections from "../components/AccountsTodayCollections";
import AccountsTransactionSearch from "../components/AccountsTransactionSearch";
import { matchesLearnerSearch } from "../learnerSearch";
import { formatMoneyInput, normalizeMoneyInput } from "../moneyInput";
import "../AccountsPortal.css";

const moneyFormatter = new Intl.NumberFormat("en-UG", {
  style: "currency",
  currency: "UGX",
  maximumFractionDigits: 0,
});

const formatMoney = (value) => moneyFormatter.format(Number(value || 0));
const ACCOUNTS_THEME_KEY = "spessAccountsTheme";
const ACCOUNTS_DESKTOP_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const ACCOUNTS_MOBILE_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ACCOUNTS_IDLE_WARNING_MS = 60 * 1000;
const ignoreAccountsSessionSignal = () => {};
const getInitialAccountsTheme = () => {
  const savedTheme = window.localStorage.getItem(ACCOUNTS_THEME_KEY);
  if (["light", "dark"].includes(savedTheme)) return savedTheme;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};
const formatSavedAt = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GB", {
    timeZone: "Africa/Kampala",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function AccountsDashboard() {
  const navigate = useNavigate();
  const accountsIdleTimeoutMs = isMobileSessionDevice()
    ? ACCOUNTS_MOBILE_IDLE_TIMEOUT_MS
    : ACCOUNTS_DESKTOP_IDLE_TIMEOUT_MS;
  const handleIdleTimeout = useCallback(() => {
    clearAccountsAuth();
    navigate("/ark/accounts-login?reason=idle-timeout", { replace: true });
  }, [navigate]);
  const { promptVisible, secondsRemaining, renewSession, logoutNow } = useIdleSessionPrompt({
    onTimeout: handleIdleTimeout,
    idleMs: accountsIdleTimeoutMs,
    warningMs: ACCOUNTS_IDLE_WARNING_MS,
    idleExpiryKey: ACCOUNTS_IDLE_EXPIRY_KEY,
    logoutSignalKey: ACCOUNTS_LOGOUT_SIGNAL_KEY,
    readIdleExpiry: readAccountsIdleExpiry,
    writeIdleExpiry: writeAccountsIdleExpiry,
    notifySessionExpired: ignoreAccountsSessionSignal,
    suspendWhenHiddenOnMobile: false,
  });
  const [user, setUser] = useState(() => getAccountsUser());
  const isOwner = ["accounts_owner", "accounts_admin"].includes(user?.role);
  const isBursar = user?.role === "accounts_bursar";
  const firstName = String(user?.name || "Bursar").trim().split(/\s+/)[0] || "Bursar";
  const initials = String(user?.name || "Bursar")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.slice(0, 1).toUpperCase())
    .join("") || "B";
  const [meta, setMeta] = useState({ classes: [], terms: ["Term 1", "Term 2", "Term 3"] });
  const [filters, setFilters] = useState({ classLevel: "", stream: "", term: "", year: "" });
  const [calendarPeriod, setCalendarPeriod] = useState(null);
  const activePeriodKeyRef = useRef("");
  const [rows, setRows] = useState([]);
  const [feeForm, setFeeForm] = useState({ day: "", boarding: "" });
  const [feeConfigured, setFeeConfigured] = useState(false);
  const [dirtyIds, setDirtyIds] = useState([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [loadingRegister, setLoadingRegister] = useState(false);
  const [savingFees, setSavingFees] = useState(false);
  const [savingPayments, setSavingPayments] = useState(false);
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);
  const [learnerQuery, setLearnerQuery] = useState("");
  const [activeView, setActiveView] = useState(null);
  const [selectedLearner, setSelectedLearner] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState(getInitialAccountsTheme);
  const [notice, setNotice] = useState({ type: "", text: "" });
  const accountsReadOnly = Boolean(calendarPeriod?.is_read_only);

  useEffect(() => {
    document.title = "SPESS Accounts";
    if (!getAccountsToken()) navigate("/ark/accounts-login", { replace: true });
  }, [navigate]);

  const loadMeta = useCallback(async ({ announcePeriodChange = true } = {}) => {
    try {
      const body = await accountsRequest("/meta");
      const nextPeriod = body.current_period;
      if (!nextPeriod?.term || !nextPeriod?.year) {
        throw new Error("The Admin Dashboard school calendar is not ready.");
      }

      const nextPeriodKey = `${nextPeriod.year}|${nextPeriod.term}`;
      const previousPeriodKey = activePeriodKeyRef.current;
      activePeriodKeyRef.current = nextPeriodKey;
      setMeta(body);
      setCalendarPeriod(nextPeriod);
      setFilters((current) => {
        const firstClass = body.classes?.[0];
        const selectedClass = body.classes?.find((item) => item.class_level === current.classLevel);
        const classLevel = selectedClass?.class_level || firstClass?.class_level || "";
        const streams = selectedClass?.streams || firstClass?.streams || [];
        const stream = streams.includes(current.stream) ? current.stream : streams[0] || "";
        if (
          current.classLevel === classLevel &&
          current.stream === stream &&
          current.term === nextPeriod.term &&
          Number(current.year) === Number(nextPeriod.year)
        ) {
          return current;
        }
        return {
          ...current,
          classLevel,
          stream,
          term: nextPeriod.term,
          year: Number(nextPeriod.year),
        };
      });

      if (previousPeriodKey && previousPeriodKey !== nextPeriodKey) {
        setRows([]);
        setDirtyIds([]);
        setFeeForm({ day: "", boarding: "" });
        setFeeConfigured(false);
        setSummaryRefreshKey((current) => current + 1);
        if (announcePeriodChange) {
          setNotice({
            type: "info",
            text: `The school calendar moved to ${nextPeriod.term} ${nextPeriod.year}. A new Accounts ledger is now open.`,
          });
        }
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearAccountsAuth();
        navigate("/ark/accounts-login", { replace: true });
        return;
      }
      setNotice({ type: "error", text: error.message });
    } finally {
      setLoadingMeta(false);
    }
  }, [navigate]);

  useEffect(() => {
    loadMeta({ announcePeriodChange: false });
    const intervalId = window.setInterval(loadMeta, 60_000);
    window.addEventListener("focus", loadMeta);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", loadMeta);
    };
  }, [loadMeta]);

  const classStreams = useMemo(
    () => meta.classes.find((item) => item.class_level === filters.classLevel)?.streams || [],
    [filters.classLevel, meta.classes]
  );

  const loadRegister = useCallback(async () => {
    if (!filters.classLevel || !filters.stream || !filters.term || !filters.year) return;
    try {
      setLoadingRegister(true);
      setNotice({ type: "", text: "" });
      const params = new URLSearchParams({
        class_level: filters.classLevel,
        stream: filters.stream,
        term: filters.term,
        year: String(filters.year),
      });
      const body = await accountsRequest(`/learners?${params.toString()}`);
      setRows((body.learners || []).map((row) => ({
        ...row,
        residence_type: row.residence_type || "Day",
        amount_paid: row.amount_paid === null || row.amount_paid === undefined ? "" : String(row.amount_paid),
      })));
      setFeeConfigured(Boolean(body.fee_setting));
      setFeeForm({
        day: body.fee_setting?.day_amount == null ? "" : String(body.fee_setting.day_amount),
        boarding: body.fee_setting?.boarding_amount == null ? "" : String(body.fee_setting.boarding_amount),
      });
      setDirtyIds([]);
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearAccountsAuth();
        navigate("/ark/accounts-login", { replace: true });
        return;
      }
      setNotice({ type: "error", text: error.message });
      setRows([]);
    } finally {
      setLoadingRegister(false);
    }
  }, [filters, navigate]);

  useEffect(() => {
    loadRegister();
  }, [loadRegister, calendarPeriod?.is_read_only]);

  const updateFilter = (key, value) => {
    setFilters((current) => {
      if (key === "classLevel") {
        const streams = meta.classes.find((item) => item.class_level === value)?.streams || [];
        return { ...current, classLevel: value, stream: streams[0] || "" };
      }
      return { ...current, [key]: value };
    });
  };

  const markDirty = (learnerId) => {
    setDirtyIds((current) => current.includes(learnerId) ? current : [...current, learnerId]);
  };

  const updateRow = (learnerId, patch) => {
    if (accountsReadOnly) return;
    setRows((current) => current.map((row) => Number(row.id) === Number(learnerId) ? { ...row, ...patch } : row));
    markDirty(Number(learnerId));
  };

  const handleCalendarWriteError = async (error) => {
    if (["ACCOUNTS_PERIOD_CHANGED", "ACCOUNTS_PERIOD_CLOSED"].includes(error.code)) {
      await loadMeta();
      setNotice({
        type: error.code === "ACCOUNTS_PERIOD_CLOSED" ? "info" : "error",
        text: error.message,
      });
      return true;
    }
    return false;
  };

  const saveFees = async () => {
    try {
      setSavingFees(true);
      setNotice({ type: "", text: "" });
      await accountsRequest("/fee-settings", {
        method: "PUT",
        body: JSON.stringify({
          class_level: filters.classLevel,
          stream: filters.stream,
          term: filters.term,
          year: Number(filters.year),
          day_amount: feeForm.day,
          boarding_amount: feeForm.boarding,
        }),
      });
      setFeeConfigured(true);
      setNotice({ type: "success", text: `${filters.classLevel} ${filters.stream} fee setup saved.` });
    } catch (error) {
      if (await handleCalendarWriteError(error)) return;
      setNotice({ type: "error", text: error.message });
    } finally {
      setSavingFees(false);
    }
  };

  const savePayments = async () => {
    const dirtyRows = rows.filter((row) => dirtyIds.includes(Number(row.id)));
    if (!dirtyRows.length) {
      setNotice({ type: "info", text: "No learner account changes are waiting to be saved." });
      return;
    }
    try {
      setSavingPayments(true);
      setNotice({ type: "", text: "" });
      const body = await accountsRequest("/payments/batch", {
        method: "PUT",
        body: JSON.stringify({
          class_level: filters.classLevel,
          stream: filters.stream,
          term: filters.term,
          year: Number(filters.year),
          rows: dirtyRows.map((row) => ({
            learner_id: row.id,
            residence_type: row.residence_type,
            amount_paid: row.amount_paid,
          })),
        }),
      });
      setNotice({ type: "success", text: `${body.saved} learner account row${body.saved === 1 ? "" : "s"} saved.` });
      await loadRegister();
      setSummaryRefreshKey((current) => current + 1);
    } catch (error) {
      if (await handleCalendarWriteError(error)) return;
      setNotice({ type: "error", text: error.message });
    } finally {
      setSavingPayments(false);
    }
  };

  const totals = useMemo(() => ({
    learners: rows.length,
    recorded: rows.filter((row) => row.amount_paid !== "").length,
    paid: rows.reduce((sum, row) => sum + Number(row.amount_paid || 0), 0),
  }), [rows]);

  const visibleRows = useMemo(() => {
    return rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => matchesLearnerSearch(row.learner_name, learnerQuery));
  }, [learnerQuery, rows]);

  const latestPaymentSave = useMemo(() => rows.reduce((latest, row) => {
    if (!row.payment_updated_at || !row.payment_updated_by) return latest;
    const timestamp = new Date(row.payment_updated_at).getTime();
    if (!Number.isFinite(timestamp) || timestamp <= Number(latest?.timestamp || 0)) return latest;
    return {
      timestamp,
      savedBy: row.payment_updated_by,
      savedAt: row.payment_updated_at,
    };
  }, null), [rows]);

  const expectedFor = (row) => Number(row.residence_type === "Boarding" ? feeForm.boarding : feeForm.day) || 0;
  const openingBalanceFor = (row) => Math.max(0, Number(row.opening_balance || 0));
  const totalDueFor = (row) => openingBalanceFor(row) + expectedFor(row);

  const changePortalView = (nextView) => {
    if (activeView === "quick-entry" && nextView !== "quick-entry" && dirtyIds.length) {
      setNotice({
        type: "info",
        text: "Save the pending learner changes before closing Quick Entry.",
      });
      return;
    }
    setActiveView(nextView);
  };

  const updateProfile = (nextUser) => {
    setUser(nextUser);
    setAccountsUser(nextUser);
  };

  const changeTheme = (nextTheme) => {
    setTheme(nextTheme);
    window.localStorage.setItem(ACCOUNTS_THEME_KEY, nextTheme);
  };

  return (
    <main className={`accounts-app theme-${theme}`}>
      <header className="accounts-app-header">
        <div className="accounts-app-brand">
          <div className="accounts-brand-mark" aria-hidden="true">SA</div>
          <div><strong>SPESS Accounts</strong><small>{user?.name || "Bursar Portal"}</small></div>
        </div>
        <div className="accounts-header-actions">
          <button type="button" className="accounts-settings-button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>Settings</button>
          <button type="button" className="accounts-logout-button" onClick={() => {
            clearAccountsAuth();
            navigate("/ark/accounts-login", { replace: true });
          }}>Logout</button>
        </div>
      </header>

      <div className="accounts-workspace">
        <section className="accounts-title-row">
          <div className="accounts-title-copy">
            <span>Finance Office</span>
            {isBursar ? (
              <div className="accounts-welcome-row">
                <div className="accounts-profile-avatar">
                  {user?.avatar_url ? <img src={user.avatar_url} alt="" /> : <span>{initials}</span>}
                </div>
                <p>Hello, <strong>{firstName}</strong></p>
              </div>
            ) : null}
            <h1>Accounts Workspace</h1>
          </div>
          <div className="accounts-period-chip">
            {activeView === "quick-entry"
              ? `${filters.term} - ${filters.year}`
              : activeView === "insights"
                ? "Financial intelligence"
              : activeView === "tracker"
                ? `${filters.term} ${filters.year} tracker`
              : activeView === "closing"
                ? `${filters.term} ${filters.year} close`
              : activeView === "audit"
                ? "Activity log"
                : calendarPeriod
                  ? `${calendarPeriod.term} ${calendarPeriod.year}`
                  : "Loading calendar"}
          </div>
        </section>

        <AccountsFundsSummary
          term={filters.term}
          year={filters.year}
          refreshKey={summaryRefreshKey}
        />

        <AccountsRecentTransactions
          term={filters.term}
          year={filters.year}
          refreshKey={summaryRefreshKey}
        />

        <AccountsPortalNav
          activeView={activeView}
          canAudit={isOwner}
          onChange={changePortalView}
        />

        {activeView === "quick-entry" ? (
          <div className="accounts-view-panel" id="accounts-quick-entry-panel">
            <p className="accounts-register-source-note">
              Learner names come directly from the active O-Level and A-Level registers. Enrollment details are read-only in SPESS Accounts.
            </p>

            <section className="accounts-filter-band" aria-label="Register filters">
              <label><span>Class</span><select value={filters.classLevel} disabled={loadingMeta} onChange={(e) => updateFilter("classLevel", e.target.value)}>
                {meta.classes.map((item) => <option key={item.class_level} value={item.class_level}>{item.class_level}</option>)}
              </select></label>
              <label><span>Stream</span><select value={filters.stream} disabled={!classStreams.length} onChange={(e) => updateFilter("stream", e.target.value)}>
                {classStreams.map((stream) => <option key={stream} value={stream}>{stream}</option>)}
              </select></label>
              <div className="accounts-calendar-scope">
                <span>School calendar</span>
                <strong>{filters.term || "Loading"} {filters.year || ""}</strong>
                <small>{calendarPeriod?.calendar_status || "Calendar controlled"}</small>
              </div>
            </section>

            {notice.text ? <div className={`accounts-notice is-${notice.type}`} role="status">{notice.text}</div> : null}

            {accountsReadOnly ? (
              <div className="accounts-closed-period-notice" role="status">
                <strong>{filters.term} {filters.year} is closed</strong>
                <span>This ledger is read-only. Payments, residence sections and fee settings can still be reviewed.</span>
              </div>
            ) : null}

            <section className={`accounts-fee-panel ${isOwner && !accountsReadOnly ? "" : "is-read-only"}`}>
              <div className="accounts-section-heading">
                <div><span>{isOwner ? "Stream Setup" : "Owner Fee Setup"}</span><h2>{filters.classLevel} {filters.stream}</h2></div>
                <span className={`accounts-state-pill ${feeConfigured ? "is-ready" : ""}`}>{accountsReadOnly ? "Read only" : feeConfigured ? "Configured" : "Setup required"}</span>
              </div>
              {isOwner ? (
                <div className="accounts-fee-grid">
                  <label><span>Day learner - Term amount</span><div className="accounts-money-input"><b>UGX</b><input type="number" min="0" step="1000" value={feeForm.day} disabled={accountsReadOnly} onChange={(e) => setFeeForm((current) => ({ ...current, day: e.target.value }))} /></div></label>
                  <label><span>Boarding learner - Term amount</span><div className="accounts-money-input"><b>UGX</b><input type="number" min="0" step="1000" value={feeForm.boarding} disabled={accountsReadOnly} onChange={(e) => setFeeForm((current) => ({ ...current, boarding: e.target.value }))} /></div></label>
                  <button type="button" className="accounts-secondary-button" onClick={saveFees} disabled={accountsReadOnly || savingFees || !filters.stream}>{savingFees ? "Saving..." : accountsReadOnly ? "Term Closed" : "Save Fee Setup"}</button>
                </div>
              ) : (
                <div className="accounts-fee-rates" aria-label="Owner configured fee rates">
                  <div><span>Day learner</span><strong>{feeConfigured ? formatMoney(feeForm.day) : "Not configured"}</strong></div>
                  <div><span>Boarding learner</span><strong>{feeConfigured ? formatMoney(feeForm.boarding) : "Not configured"}</strong></div>
                </div>
              )}
            </section>

            <section className="accounts-metrics" aria-label="Register summary">
              <div><span>Learners</span><strong>{totals.learners}</strong></div>
              <div><span>Amounts Entered</span><strong>{totals.recorded}</strong></div>
              <div><span>Stream Total</span><strong>{formatMoney(totals.paid)}</strong></div>
              <div><span>Unsaved Rows</span><strong>{dirtyIds.length}</strong></div>
            </section>

            <AccountsRegisterPdfButton
              rows={rows}
              filters={filters}
              feeAmounts={feeForm}
              feeConfigured={feeConfigured}
              hasUnsavedChanges={dirtyIds.length > 0}
            />

            <section className="accounts-register-panel">
              <div className="accounts-section-heading">
                <div>
                  <span>Quick Entry</span>
                  <h2>{filters.classLevel} {filters.stream} Register</h2>
                  {latestPaymentSave ? (
                    <p className="accounts-register-last-save">
                      Last saved by <strong>{latestPaymentSave.savedBy}</strong> · {formatSavedAt(latestPaymentSave.savedAt)}
                    </p>
                  ) : null}
                </div>
                <span className="accounts-register-count">{visibleRows.length} of {rows.length}</span>
              </div>

              <div className="accounts-register-tools">
                <div className="accounts-learner-search">
                  <label className="accounts-visually-hidden" htmlFor="accounts-learner-search">Find a learner</label>
                  <input
                    id="accounts-learner-search"
                    type="search"
                    value={learnerQuery}
                    placeholder="Find learner by name"
                    onChange={(event) => setLearnerQuery(event.target.value)}
                  />
                  {learnerQuery ? (
                    <button type="button" title="Clear learner search" onClick={() => setLearnerQuery("")}>×</button>
                  ) : null}
                </div>
                <button type="button" className="accounts-refresh-button" onClick={loadRegister} disabled={loadingRegister}>Refresh</button>
              </div>

              {loadingRegister ? <div className="accounts-empty-state">Loading learner register...</div> : rows.length ? (
                <div className="accounts-ledger">
                  <div className="accounts-ledger-head" aria-hidden="true"><span>#</span><span>Learner</span><span>Residence</span><span>Total Due</span><span>Paid This Term</span><span>Balance</span></div>
                  {visibleRows.map(({ row, index }) => {
                    const expected = expectedFor(row);
                    const openingBalance = openingBalanceFor(row);
                    const totalDue = totalDueFor(row);
                    const paid = Number(row.amount_paid || 0);
                    const balance = Math.max(0, totalDue - paid);
                    const isDirty = dirtyIds.includes(Number(row.id));
                    const hasPaymentEntry = row.amount_paid !== "";
                    const isNotPaid = hasPaymentEntry && paid === 0;
                    return (
                      <article key={`${row.learner_level}-${row.id}`} className={`accounts-ledger-row ${isDirty ? "is-dirty" : ""}`}>
                        <span className="accounts-row-number">{index + 1}</span>
                        <div className="accounts-learner-cell">
                          <button
                            type="button"
                            className="accounts-learner-name-button"
                            onClick={() => setSelectedLearner(row)}
                          >
                            {row.learner_name}
                          </button>
                          <small>{row.gender || "-"} - ID {row.id}</small>
                          {row.payment_updated_by && row.payment_updated_at ? (
                            <small className="accounts-last-saved">
                              Last saved by <b>{row.payment_updated_by}</b> · {formatSavedAt(row.payment_updated_at)}
                            </small>
                          ) : null}
                        </div>
                        <div className="accounts-residence-toggle" role="group" aria-label={`${row.learner_name} residence`}>
                          {['Day', 'Boarding'].map((type) => <button key={type} type="button" disabled={accountsReadOnly} className={row.residence_type === type ? "is-active" : ""} onClick={() => updateRow(row.id, { residence_type: type })}>{type}</button>)}
                        </div>
                        <div className="accounts-expected-cell">
                          <strong>{feeConfigured ? formatMoney(totalDue) : openingBalance > 0 ? formatMoney(openingBalance) : "Not set"}</strong>
                          {openingBalance > 0 ? <small>{formatMoney(openingBalance)} carried in</small> : <small>{feeConfigured ? `${formatMoney(expected)} term fee` : "Fee setup required"}</small>}
                        </div>
                        <div className="accounts-payment-cell">
                          <span>Payment</span>
                          <div className="accounts-payment-mode" role="group" aria-label={`${row.learner_name} payment entry mode`}>
                            <button
                              type="button"
                              disabled={accountsReadOnly}
                              className={!isNotPaid ? "is-active" : ""}
                              onClick={() => isNotPaid && updateRow(row.id, { amount_paid: "" })}
                            >Amount</button>
                            <button
                              type="button"
                              disabled={accountsReadOnly}
                              className={isNotPaid ? "is-active is-not-paid" : ""}
                              onClick={() => updateRow(row.id, { amount_paid: "0" })}
                            >Not Paid</button>
                          </div>
                          {isNotPaid ? (
                            <div className="accounts-not-paid-value">Not Paid</div>
                          ) : (
                            <div className="accounts-money-input">
                              <b>UGX</b>
                              <input
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9,]*"
                                autoComplete="off"
                                disabled={accountsReadOnly}
                                aria-label={`${row.learner_name} amount paid this term`}
                                value={formatMoneyInput(row.amount_paid)}
                                onChange={(e) => updateRow(row.id, {
                                  amount_paid: normalizeMoneyInput(e.target.value),
                                })}
                              />
                            </div>
                          )}
                        </div>
                        <span className={`accounts-balance-cell ${balance === 0 && totalDue > 0 ? "is-cleared" : ""}`}>{feeConfigured || openingBalance > 0 ? formatMoney(balance) : "-"}</span>
                      </article>
                    );
                  })}
                  {!visibleRows.length ? (
                    <div className="accounts-empty-state accounts-search-empty">
                      No learner matches “{learnerQuery.trim()}”.
                    </div>
                  ) : null}
                </div>
              ) : <div className="accounts-empty-state">No active learners were found in this class and stream.</div>}
            </section>
          </div>
        ) : activeView === "closing" && isOwner ? (
          <AccountsTermClosingSummary refreshKey={summaryRefreshKey} />
        ) : activeView === "tracker" && isOwner ? (
          <AccountsFeesUpdateTracker
            filters={filters}
            refreshKey={summaryRefreshKey}
            onSelectLearner={setSelectedLearner}
          />
        ) : activeView === "insights" ? (
          <div className="accounts-insights-panel" id="accounts-insights-panel">
            <div className="accounts-insights-heading">
              <span>Accounts Intelligence</span>
              <h2>{filters.term} {filters.year}</h2>
              <p>Live collections, balances, corrections and finance-team activity in one place.</p>
            </div>
            <div className="accounts-insights-grid">
              <AccountsTodayCollections filters={filters} refreshKey={summaryRefreshKey} />
              <AccountsBursarActivitySummary filters={filters} refreshKey={summaryRefreshKey} />
              <AccountsOutstandingBalances
                filters={filters}
                refreshKey={summaryRefreshKey}
                onSelectLearner={setSelectedLearner}
              />
              <AccountsCorrectionAlerts
                filters={filters}
                refreshKey={summaryRefreshKey}
                onSelectLearner={(learner) => setSelectedLearner({ ...learner, id: learner.learner_id })}
              />
              <AccountsTransactionSearch
                filters={filters}
                refreshKey={summaryRefreshKey}
                onSelectLearner={setSelectedLearner}
              />
            </div>
          </div>
        ) : activeView === "audit" && isOwner ? (
          <div id="accounts-audit-panel"><AccountsAuditPanel isOwner={isOwner} /></div>
        ) : null}
      </div>

      {activeView === "quick-entry" ? (
        <div className={`accounts-save-dock ${accountsReadOnly ? "is-read-only" : ""}`}>
          <span>{accountsReadOnly ? "Closed ledger · review only" : dirtyIds.length ? `${dirtyIds.length} unsaved row${dirtyIds.length === 1 ? "" : "s"}` : "Register saved"}</span>
          <button type="button" className="accounts-primary-button" onClick={savePayments} disabled={accountsReadOnly || savingPayments || !feeConfigured || !dirtyIds.length}>{accountsReadOnly ? "Read Only" : savingPayments ? "Saving..." : "Save Accounts"}</button>
        </div>
      ) : null}

      {selectedLearner ? (
        <AccountsLearnerHistoryModal
          learner={selectedLearner}
          onClose={() => setSelectedLearner(null)}
        />
      ) : null}

      {settingsOpen ? (
        <AccountsSettingsDrawer
          user={user}
          isBursar={isBursar}
          theme={theme}
          onThemeChange={changeTheme}
          onProfileChange={updateProfile}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}

      {promptVisible ? (
        <AccountsIdleWarning
          secondsRemaining={secondsRemaining}
          onLogout={logoutNow}
          onRenew={renewSession}
        />
      ) : null}
    </main>
  );
}
