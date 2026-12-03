import React, { useEffect, useMemo, useState } from "react";
import { adminFetch } from "../lib/api";
import GraduatedLearnersPdfButton from "./admin-dashboard/GraduatedLearnersPdfButton";

const CLASS_OPTIONS = ["S1", "S2", "S3", "S4"];
const STREAM_OPTIONS = ["North", "South"];

const formatDateTime = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
};

const defaultAcademicYear = String(new Date().getFullYear());

export default function PromotionPanel({ onPromotionComplete, requestAdminReauth }) {
  const [tab, setTab] = useState("promote");

  const [form, setForm] = useState({
    classLevel: "S1",
    stream: "North",
    academicYear: defaultAcademicYear,
    notes: "",
  });

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewData, setPreviewData] = useState(null);
  const [archiveReadiness, setArchiveReadiness] = useState(null);
  const [subjectSelections, setSubjectSelections] = useState({});

  const [executeLoading, setExecuteLoading] = useState(false);
  const [executeResult, setExecuteResult] = useState(null);
  const [executeError, setExecuteError] = useState("");

  const [historyYear, setHistoryYear] = useState(defaultAcademicYear);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLimit, setHistoryLimit] = useState(25);
  const [historyRows, setHistoryRows] = useState([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  const [rollbackForm, setRollbackForm] = useState({
    classLevel: "S1",
    stream: "North",
    academicYear: defaultAcademicYear,
  });
  const [rollbackPreview, setRollbackPreview] = useState(null);
  const [rollbackLoading, setRollbackLoading] = useState(false);
  const [rollbackError, setRollbackError] = useState("");
  const [rollbackNotice, setRollbackNotice] = useState("");
  const [pendingConfirmation, setPendingConfirmation] = useState(null);

  const [graduatedSearch, setGraduatedSearch] = useState("");
  const [graduatedYear, setGraduatedYear] = useState(defaultAcademicYear);
  const [graduatedPage, setGraduatedPage] = useState(1);
  const [graduatedLimit, setGraduatedLimit] = useState(25);
  const [graduatedRows, setGraduatedRows] = useState([]);
  const [graduatedTotal, setGraduatedTotal] = useState(0);
  const [graduatedLoading, setGraduatedLoading] = useState(false);
  const [graduatedError, setGraduatedError] = useState("");

  const historyTotalPages = useMemo(
    () => Math.max(1, Math.ceil(historyTotal / Math.max(1, historyLimit))),
    [historyTotal, historyLimit]
  );
  const graduatedTotalPages = useMemo(
    () => Math.max(1, Math.ceil(graduatedTotal / Math.max(1, graduatedLimit))),
    [graduatedTotal, graduatedLimit]
  );

  const isS2Transition = form.classLevel === "S2";
  const promotionLearners = Array.isArray(previewData?.learners) ? previewData.learners : [];
  const configuredS2Count = isS2Transition
    ? promotionLearners.filter(
        (learner) => (subjectSelections[String(learner.id)] || []).length === 2
      ).length
    : 0;
  const s2SelectionsReady =
    !isS2Transition ||
    (promotionLearners.length > 0 && configuredS2Count === promotionLearners.length);

  const updatePromotionForm = (field, value) => {
    setForm((previous) => ({ ...previous, [field]: value }));
    if (field === "classLevel" || field === "stream" || field === "academicYear") {
      setPreviewData(null);
      setArchiveReadiness(null);
      setExecuteResult(null);
      setSubjectSelections({});
      setPreviewError("");
      setExecuteError("");
    }
  };

  const toggleRetainedSubject = (learnerId, subject) => {
    const key = String(learnerId);
    const currentSelection = subjectSelections[key] || [];
    if (!currentSelection.includes(subject) && currentSelection.length >= 2) {
      setExecuteError("Each S2 learner can retain exactly two optional subjects. Deselect one first.");
      return;
    }
    setExecuteError("");
    setSubjectSelections((previous) => {
      const selected = previous[key] || [];
      if (selected.includes(subject)) {
        return { ...previous, [key]: selected.filter((item) => item !== subject) };
      }
      return { ...previous, [key]: [...selected, subject] };
    });
  };

  const handlePreview = async () => {
    setPreviewLoading(true);
    setPreviewError("");
    setExecuteError("");
    try {
      const params = new URLSearchParams({
        classLevel: form.classLevel,
        stream: form.stream,
        academicYear: form.academicYear.trim(),
      });
      const data = await adminFetch(`/api/admin/promotions/preview?${params.toString()}`);
      setPreviewData(data);
      const archiveParams = new URLSearchParams({
        year: form.academicYear.trim(),
        classLevel: form.classLevel,
        stream: form.stream,
      });
      const readiness = await adminFetch(
        `/api/admin/report-archives/readiness?${archiveParams.toString()}`
      ).catch((archiveError) => ({
        complete: false,
        missingPeriods: ["TERM_1", "TERM_2", "END_OF_YEAR"],
        message: archiveError.message || "Forever Library readiness could not be checked.",
      }));
      setArchiveReadiness(readiness);
      const initialSelections = {};
      if (form.classLevel === "S2") {
        (data?.learners || []).forEach((learner) => {
          const optionals = Array.isArray(learner.availableOptionalSubjects)
            ? learner.availableOptionalSubjects
            : [];
          initialSelections[String(learner.id)] = optionals.length === 2 ? optionals : [];
        });
      }
      setSubjectSelections(initialSelections);
    } catch (err) {
      console.error("Promotion preview error:", err);
      setPreviewData(null);
      setArchiveReadiness(null);
      setPreviewError(err.message || "Failed to load preview.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleExecute = async () => {
    setExecuteLoading(true);
    setExecuteError("");
    try {
      const payload = {
        classLevel: form.classLevel,
        stream: form.stream,
        academicYear: form.academicYear.trim(),
        notes: form.notes.trim(),
        subjectSelections: isS2Transition
          ? promotionLearners.map((learner) => ({
              studentId: learner.id,
              keptSubjects: subjectSelections[String(learner.id)] || [],
            }))
          : [],
      };
      const data = await adminFetch("/api/admin/promotions/execute", {
        method: "POST",
        body: payload,
      });
      setExecuteResult(data);
      if (Number(data?.processedCount || 0) > 0 && onPromotionComplete) {
        try {
          await onPromotionComplete(data);
        } catch (refreshError) {
          // Graduation has already succeeded; a dashboard refresh failure must not
          // misreport the database transaction as failed.
          console.warn("Dashboard refresh after promotion failed:", refreshError);
        }
      }
      await handlePreview();
      if (tab === "history") {
        await fetchHistory();
      }
      if (tab === "graduated") {
        await fetchGraduated();
      }
    } catch (err) {
      console.error("Promotion execute error:", err);
      setExecuteError(err.message || "Failed to execute promotions.");
    } finally {
      setExecuteLoading(false);
    }
  };

  const fetchHistory = async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const params = new URLSearchParams({
        page: String(historyPage),
        limit: String(historyLimit),
      });
      if (historyYear.trim()) params.set("academicYear", historyYear.trim());

      const data = await adminFetch(`/api/admin/promotions/history?${params.toString()}`);
      setHistoryRows(Array.isArray(data?.rows) ? data.rows : []);
      setHistoryTotal(Number(data?.total || 0));
    } catch (err) {
      console.error("Promotion history error:", err);
      setHistoryRows([]);
      setHistoryTotal(0);
      setHistoryError(err.message || "Failed to load promotion history.");
    } finally {
      setHistoryLoading(false);
    }
  };

  const updateRollbackForm = (field, value) => {
    setRollbackForm((previous) => ({ ...previous, [field]: value }));
    setRollbackPreview(null);
    setRollbackError("");
    setRollbackNotice("");
  };

  const handleRollbackPreview = async () => {
    setRollbackLoading(true);
    setRollbackError("");
    setRollbackNotice("");
    try {
      const params = new URLSearchParams({
        classLevel: rollbackForm.classLevel,
        stream: rollbackForm.stream,
        academicYear: rollbackForm.academicYear.trim(),
      });
      const data = await adminFetch(
        `/api/admin/promotions/rollback/preview?${params.toString()}`
      );
      setRollbackPreview(data);
    } catch (err) {
      console.error("Promotion rollback preview error:", err);
      setRollbackPreview(null);
      setRollbackError(err.message || "Failed to preview the promotion rollback.");
    } finally {
      setRollbackLoading(false);
    }
  };

  const executeRollback = async () => {
    const promotionIds = Array.isArray(rollbackPreview?.promotionIds)
      ? rollbackPreview.promotionIds
      : [];
    if (promotionIds.length === 0) return;

    setRollbackLoading(true);
    setRollbackError("");
    setRollbackNotice("");
    try {
      const data = await adminFetch("/api/admin/promotions/rollback/execute", {
        method: "POST",
        body: {
          classLevel: rollbackForm.classLevel,
          stream: rollbackForm.stream,
          academicYear: rollbackForm.academicYear.trim(),
          promotionIds,
        },
      });
      setRollbackPreview(null);
      setRollbackNotice(data.message || "The promotion batch was restored safely.");
      await fetchHistory();
      if (onPromotionComplete) {
        try {
          await onPromotionComplete(data);
        } catch (refreshError) {
          console.warn("Dashboard refresh after promotion rollback failed:", refreshError);
        }
      }
    } catch (err) {
      console.error("Promotion rollback error:", err);
      const message = err.message || "Failed to restore the promotion batch.";
      await handleRollbackPreview();
      setRollbackError(message);
    } finally {
      setRollbackLoading(false);
    }
  };

  const handleRollbackRequest = () => {
    const eligibleCount = Number(rollbackPreview?.eligibleCount || 0);
    if (eligibleCount <= 0 || typeof requestAdminReauth !== "function") return;
    setPendingConfirmation({
      type: "rollback",
      title: "Restore this promotion batch?",
      description: `${eligibleCount} learners will return to ${rollbackForm.classLevel} ${rollbackForm.stream}. Other classes and all marks remain untouched.`,
      confirmLabel: `Restore ${eligibleCount} Learners`,
    });
  };

  const handlePromotionRequest = () => {
    const transitionMessage = isS2Transition
      ? `Promote ${promotionLearners.length} learners to S3 with their selected nine-subject profiles.`
      : `Promote ${promotionLearners.length} learners from ${form.classLevel} ${form.stream}.`;
    const archiveMessage = archiveReadiness?.complete
      ? "Forever Library is complete for this stream."
      : `Forever Library is incomplete. Missing: ${(archiveReadiness?.missingPeriods || [])
          .map((period) => period === "END_OF_YEAR" ? "End of Year" : period.replace("_", " "))
          .join(", ") || "archive status unavailable"}.`;
    setPendingConfirmation({
      type: "promotion",
      title: "Execute this promotion?",
      description: `${transitionMessage} ${archiveMessage}`,
      confirmLabel: "Execute Promotion",
    });
  };

  const confirmPendingAction = () => {
    const action = pendingConfirmation?.type;
    setPendingConfirmation(null);
    if (action === "promotion") {
      handleExecute();
      return;
    }
    if (action === "rollback") {
      const eligibleCount = Number(rollbackPreview?.eligibleCount || 0);
      requestAdminReauth({
        title: "Confirm Promotion Rollback",
        description: `Re-enter your admin password to restore ${eligibleCount} learners to ${rollbackForm.classLevel} ${rollbackForm.stream}.`,
        onApproved: executeRollback,
      });
    }
  };

  const fetchGraduated = async () => {
    setGraduatedLoading(true);
    setGraduatedError("");
    try {
      const params = new URLSearchParams({
        page: String(graduatedPage),
        limit: String(graduatedLimit),
      });
      if (graduatedSearch.trim()) params.set("search", graduatedSearch.trim());
      if (graduatedYear.trim()) params.set("academicYear", graduatedYear.trim());
      const data = await adminFetch(`/api/admin/graduated?${params.toString()}`);
      setGraduatedRows(Array.isArray(data?.students) ? data.students : []);
      setGraduatedTotal(Number(data?.total || 0));
    } catch (err) {
      console.error("Graduated learners error:", err);
      setGraduatedRows([]);
      setGraduatedTotal(0);
      setGraduatedError(err.message || "Failed to load graduated learners.");
    } finally {
      setGraduatedLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "promote" && !previewData) {
      handlePreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (tab === "history") fetchHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, historyPage, historyLimit]);

  useEffect(() => {
    if (tab === "graduated") fetchGraduated();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, graduatedPage, graduatedLimit]);

  return (
    <div className="panel-card promotion-panel-card">
      <div className="promotion-tabs" role="tablist" aria-label="Learner promotion views">
        <button type="button" role="tab" aria-selected={tab === "promote"} className={`promotion-tab ${tab === "promote" ? "is-active" : ""}`} onClick={() => setTab("promote")}>
          Promote
        </button>
        <button type="button" role="tab" aria-selected={tab === "history"} className={`promotion-tab ${tab === "history" ? "is-active" : ""}`} onClick={() => setTab("history")}>
          History
        </button>
        <button type="button" role="tab" aria-selected={tab === "graduated"} className={`promotion-tab ${tab === "graduated" ? "is-active" : ""}`} onClick={() => setTab("graduated")}>
          Graduated
        </button>
      </div>

      {tab === "promote" && (
        <>
          <div className="promotion-control-surface">
            <div className="promotion-filter-grid">
              <label className="promotion-field">
                <span>Current class</span>
                <select
                  className="promotion-control promotion-select"
                  value={form.classLevel}
                  onChange={(e) => updatePromotionForm("classLevel", e.target.value)}
                >
                  {CLASS_OPTIONS.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="promotion-field">
                <span>Stream</span>
                <select
                  className="promotion-control promotion-select"
                  value={form.stream}
                  onChange={(e) => updatePromotionForm("stream", e.target.value)}
                >
                  {STREAM_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label className="promotion-field">
                <span>Academic year</span>
                <input
                  className="promotion-control"
                  type="text"
                  inputMode="numeric"
                  placeholder="e.g. 2026"
                  value={form.academicYear}
                  onChange={(e) => updatePromotionForm("academicYear", e.target.value)}
                />
              </label>
              <label className="promotion-field promotion-notes-field">
                <span>Batch note <small>Optional</small></span>
                <input
                  className="promotion-control"
                  type="text"
                  placeholder="Add a short note for the audit trail"
                  value={form.notes}
                  onChange={(e) => updatePromotionForm("notes", e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="promotion-action-row">
            <button type="button" className="ghost-btn promotion-preview-btn" onClick={handlePreview} disabled={previewLoading || executeLoading}>
              {previewLoading ? "Loading Preview…" : "Preview"}
            </button>
            <button
              type="button"
              className="primary-btn promotion-execute-btn"
              onClick={handlePromotionRequest}
              disabled={
                executeLoading ||
                previewLoading ||
                !previewData ||
                promotionLearners.length === 0 ||
                !s2SelectionsReady
              }
            >
              {executeLoading ? "Executing…" : "Execute Promotion"}
            </button>
          </div>

          {previewError && <div className="panel-alert panel-alert-error">{previewError}</div>}
          {executeError && <div className="panel-alert panel-alert-error">{executeError}</div>}

          {previewData && archiveReadiness && (
            <div className={`promotion-archive-readiness ${archiveReadiness.complete ? "is-complete" : "is-incomplete"}`}>
              <div>
                <strong>{archiveReadiness.complete ? "Forever Library complete" : "Archive before promotion"}</strong>
                <span>
                  {archiveReadiness.complete
                    ? "Term 1, Term 2 and End-of-Year PDFs are preserved for this stream."
                    : `Missing: ${(archiveReadiness.missingPeriods || [])
                        .map((period) => period === "END_OF_YEAR" ? "End of Year" : period.replace("_", " "))
                        .join(", ") || "readiness unavailable"}.`}
                </span>
              </div>
              <b>{archiveReadiness.archivedCount || 0} / {archiveReadiness.expectedCount || 3}</b>
            </div>
          )}

          {executeResult && (
            <div className="promotion-result-banner">
              Processed: <strong>{executeResult.processedCount || 0}</strong> | Promoted:{" "}
              <strong>{executeResult.promotedCount || 0}</strong> | Graduated:{" "}
              <strong>{executeResult.graduatedCount || 0}</strong> | Marks Preserved:{" "}
              <strong>{executeResult.preservedMarksCount || 0}</strong>
              {Number(executeResult.subjectProfilesUpdated || 0) > 0 && (
                <> | S3 Profiles Updated: <strong>{executeResult.subjectProfilesUpdated}</strong></>
              )}
            </div>
          )}

          {previewData && (
            <>
              <div className="promotion-preview-metrics">
                <div><span>Candidates</span><strong>{previewData.totalCandidates || 0}</strong></div>
                <div><span>Eligible</span><strong>{previewData.eligibleCount || 0}</strong></div>
                <div><span>Non-active</span><strong>{previewData?.skipped?.nonActive || 0}</strong></div>
                <div><span>Already promoted</span><strong>{previewData?.skipped?.alreadyPromoted || 0}</strong></div>
              </div>
              {isS2Transition && promotionLearners.length > 0 && (
                <div className="promotion-transition-banner">
                  <div>
                    <span className="promotion-transition-eyebrow">S2 to S3 subject transition</span>
                    <strong>Choose exactly two optional subjects for every learner.</strong>
                    <p>The seven core subjects remain automatically, producing the required nine-subject S3 profile.</p>
                  </div>
                  <div className={s2SelectionsReady ? "is-ready" : ""}>
                    <strong>{configuredS2Count} / {promotionLearners.length}</strong>
                    <span>profiles ready</span>
                  </div>
                </div>
              )}
              {Array.isArray(previewData.learners) && previewData.learners.length > 0 ? (
                <div className="teachers-table-wrapper">
                  <table className={`teachers-table ${isS2Transition ? "promotion-transition-table" : ""}`}>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>From Class</th>
                        <th>From Stream</th>
                        <th>To Class</th>
                        <th>To Stream</th>
                        {isS2Transition ? <th>Optional Subjects to Keep</th> : <th>Type</th>}
                        {isS2Transition && <th>Dropped After Promotion</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {previewData.learners.map((learner) => {
                        const selection = subjectSelections[String(learner.id)] || [];
                        const optionalSubjects = learner.availableOptionalSubjects || [];
                        const droppedSubjects = optionalSubjects.filter(
                          (subject) => !selection.includes(subject)
                        );
                        return (
                          <tr key={learner.id}>
                            <td>
                              <strong>{learner.name}</strong>
                              {isS2Transition && (
                                <span className={`promotion-selection-count ${selection.length === 2 ? "is-ready" : ""}`}>
                                  {selection.length} of 2 retained
                                </span>
                              )}
                            </td>
                            <td>{learner.fromClassLevel}</td>
                            <td>{learner.fromStream}</td>
                            <td>{learner.toClassLevel}</td>
                            <td>{learner.toStream}</td>
                            {isS2Transition ? (
                              <>
                                <td>
                                  {optionalSubjects.length > 0 ? (
                                    <div className="promotion-subject-picker">
                                      {optionalSubjects.map((subject) => (
                                        <label key={subject} className={selection.includes(subject) ? "is-selected" : ""}>
                                          <input
                                            type="checkbox"
                                            checked={selection.includes(subject)}
                                            onChange={() => toggleRetainedSubject(learner.id, subject)}
                                          />
                                          <span>{subject}</span>
                                        </label>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="promotion-selection-warning">No optional subjects registered</span>
                                  )}
                                </td>
                                <td>
                                  <span className="promotion-dropped-subjects">
                                    {droppedSubjects.length > 0 ? droppedSubjects.join(", ") : "None"}
                                  </span>
                                </td>
                              </>
                            ) : (
                              <td>{learner.promotionType}</td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted-text">No eligible learners for this selection.</p>
              )}
            </>
          )}
        </>
      )}

      {tab === "history" && (
        <>
          <section className="promotion-rollback-card" aria-labelledby="promotion-rollback-title">
            <div className="promotion-rollback-header">
              <div>
                <span className="promotion-transition-eyebrow">Recovery</span>
                <h3 id="promotion-rollback-title">Undo a class promotion</h3>
                <p>Choose the original class and stream. Preview verifies every learner before restoration.</p>
              </div>
              <span className="promotion-rollback-lock">Admin confirmation required</span>
            </div>

            <div className="promotion-secondary-filters promotion-rollback-filters">
              <label className="promotion-field">
                <span>Original class</span>
                <select
                  className="promotion-control promotion-select"
                  value={rollbackForm.classLevel}
                  onChange={(event) => updateRollbackForm("classLevel", event.target.value)}
                >
                  {CLASS_OPTIONS.map((classLevel) => (
                    <option key={classLevel} value={classLevel}>{classLevel}</option>
                  ))}
                </select>
              </label>
              <label className="promotion-field">
                <span>Original stream</span>
                <select
                  className="promotion-control promotion-select"
                  value={rollbackForm.stream}
                  onChange={(event) => updateRollbackForm("stream", event.target.value)}
                >
                  {STREAM_OPTIONS.map((stream) => (
                    <option key={stream} value={stream}>{stream}</option>
                  ))}
                </select>
              </label>
              <label className="promotion-field">
                <span>Promotion year</span>
                <input
                  className="promotion-control"
                  type="text"
                  inputMode="numeric"
                  value={rollbackForm.academicYear}
                  onChange={(event) => updateRollbackForm("academicYear", event.target.value)}
                />
              </label>
              <button
                type="button"
                className="ghost-btn"
                onClick={handleRollbackPreview}
                disabled={rollbackLoading || !rollbackForm.academicYear.trim()}
              >
                {rollbackLoading ? "Checking…" : "Preview Rollback"}
              </button>
            </div>

            {rollbackError && <div className="panel-alert panel-alert-error">{rollbackError}</div>}
            {rollbackNotice && <div className="panel-alert panel-alert-success">{rollbackNotice}</div>}

            {rollbackPreview && (
              <div className="promotion-rollback-preview">
                <div className="promotion-preview-metrics">
                  <div><span>Matching records</span><strong>{rollbackPreview.total || 0}</strong></div>
                  <div><span>Safe to restore</span><strong>{rollbackPreview.eligibleCount || 0}</strong></div>
                  <div><span>Blocked changes</span><strong>{rollbackPreview.blockedCount || 0}</strong></div>
                </div>

                {Array.isArray(rollbackPreview.learners) && rollbackPreview.learners.length > 0 ? (
                  <div className="teachers-table-wrapper promotion-rollback-table">
                    <table className="teachers-table">
                      <thead>
                        <tr>
                          <th>Learner</th>
                          <th>Promotion</th>
                          <th>Current record</th>
                          <th>Recovery</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rollbackPreview.learners.map((learner) => (
                          <tr key={learner.promotionId}>
                            <td><strong>{learner.studentName}</strong></td>
                            <td>{learner.fromClassLevel} {learner.fromStream} → {learner.toClassLevel} {learner.toStream}</td>
                            <td>{learner.currentClassLevel} {learner.currentStream}</td>
                            <td>
                              <span className={learner.eligible ? "rollback-ready" : "rollback-blocked"}>
                                {learner.eligible ? "Ready" : learner.blockedReason}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted-text">No matching promotion records were found.</p>
                )}

                {Number(rollbackPreview.eligibleCount || 0) > 0 && (
                  <button
                    type="button"
                    className="danger-btn promotion-rollback-action"
                    onClick={handleRollbackRequest}
                    disabled={rollbackLoading}
                  >
                    {rollbackLoading
                      ? "Restoring…"
                      : `Restore ${rollbackPreview.eligibleCount} Learners to ${rollbackForm.classLevel}`}
                  </button>
                )}
              </div>
            )}
          </section>

          <div className="promotion-secondary-filters">
            <label className="promotion-field">
              <span>Academic year</span>
              <input
                className="promotion-control"
                type="text"
                inputMode="numeric"
                placeholder="All years"
                value={historyYear}
                onChange={(e) => setHistoryYear(e.target.value)}
              />
            </label>
            <button type="button" className="ghost-btn" onClick={() => { setHistoryPage(1); fetchHistory(); }} disabled={historyLoading}>
              {historyLoading ? "Loading…" : "Apply"}
            </button>
          </div>
          {historyError && <div className="panel-alert panel-alert-error">{historyError}</div>}
          {historyLoading && historyRows.length === 0 ? (
            <p className="muted-text">Loading history…</p>
          ) : historyRows.length === 0 ? (
            <p className="muted-text">No promotion history found.</p>
          ) : (
            <div className="teachers-table-wrapper">
              <table className="teachers-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Learner</th>
                    <th>From</th>
                    <th>To</th>
                    <th>Type</th>
                    <th>Year</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {historyRows.map((r) => (
                    <tr key={r.id}>
                      <td>{formatDateTime(r.promotedAt)}</td>
                      <td>{r.studentName}</td>
                      <td>{r.fromClassLevel} {r.fromStream}</td>
                      <td>{r.toClassLevel} {r.toStream}</td>
                      <td>{r.promotionType}</td>
                      <td>{r.academicYear}</td>
                      <td>{r.promotedBy ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ marginTop: "0.7rem", display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
            <div className="muted-text">Page {historyPage} / {historyTotalPages}</div>
            <select className="promotion-control promotion-select promotion-limit-select" aria-label="Promotion history rows per page" value={historyLimit} onChange={(e) => { setHistoryLimit(Number(e.target.value)); setHistoryPage(1); }}>
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
            <button type="button" className="ghost-btn" onClick={() => setHistoryPage((p) => Math.max(1, p - 1))} disabled={historyPage <= 1 || historyLoading}>
              Prev
            </button>
            <button type="button" className="ghost-btn" onClick={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))} disabled={historyPage >= historyTotalPages || historyLoading}>
              Next
            </button>
          </div>
        </>
      )}

      {tab === "graduated" && (
        <>
          <div className="promotion-secondary-filters">
            <label className="promotion-field">
              <span>Find learner</span>
              <input
                className="promotion-control"
                type="search"
                placeholder="Search by name or ID"
                value={graduatedSearch}
                onChange={(e) => setGraduatedSearch(e.target.value)}
              />
            </label>
            <label className="promotion-field">
              <span>Academic year</span>
              <input
                className="promotion-control"
                type="text"
                inputMode="numeric"
                placeholder="All years"
                value={graduatedYear}
                onChange={(e) => setGraduatedYear(e.target.value)}
              />
            </label>
            <button type="button" className="ghost-btn" onClick={() => { setGraduatedPage(1); fetchGraduated(); }} disabled={graduatedLoading}>
              {graduatedLoading ? "Loading…" : "Apply"}
            </button>
            <GraduatedLearnersPdfButton
              academicYear={graduatedYear}
              search={graduatedSearch}
            />
          </div>
          {graduatedError && <div className="panel-alert panel-alert-error">{graduatedError}</div>}
          {graduatedLoading && graduatedRows.length === 0 ? (
            <p className="muted-text">Loading graduated learners…</p>
          ) : graduatedRows.length === 0 ? (
            <p className="muted-text">No graduated learners found.</p>
          ) : (
            <div className="teachers-table-wrapper">
              <table className="teachers-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Gender</th>
                    <th>Former Class</th>
                    <th>Former Stream</th>
                    <th>Status</th>
                    <th>Graduated At</th>
                    <th>Academic Year</th>
                  </tr>
                </thead>
                <tbody>
                  {graduatedRows.map((s) => (
                    <tr key={s.id}>
                      <td>{s.name}</td>
                      <td>{s.gender}</td>
                      <td>{s.graduatedFromClassLevel || s.class_level}</td>
                      <td>{s.graduatedFromStream || s.stream}</td>
                      <td>{s.status}</td>
                      <td>{formatDateTime(s.graduatedAt)}</td>
                      <td>{s.graduatedAcademicYear || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ marginTop: "0.7rem", display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
            <div className="muted-text">Page {graduatedPage} / {graduatedTotalPages}</div>
            <select className="promotion-control promotion-select promotion-limit-select" aria-label="Graduated learner rows per page" value={graduatedLimit} onChange={(e) => { setGraduatedLimit(Number(e.target.value)); setGraduatedPage(1); }}>
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
            <button type="button" className="ghost-btn" onClick={() => setGraduatedPage((p) => Math.max(1, p - 1))} disabled={graduatedPage <= 1 || graduatedLoading}>
              Prev
            </button>
            <button type="button" className="ghost-btn" onClick={() => setGraduatedPage((p) => Math.min(graduatedTotalPages, p + 1))} disabled={graduatedPage >= graduatedTotalPages || graduatedLoading}>
              Next
            </button>
          </div>
        </>
      )}

      {pendingConfirmation && (
        <div
          className="promotion-confirm-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingConfirmation(null);
          }}
        >
          <div
            className={`promotion-confirm-dialog ${pendingConfirmation.type === "rollback" ? "is-danger" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="promotion-confirm-title"
          >
            <span className="promotion-transition-eyebrow">
              {pendingConfirmation.type === "rollback" ? "Recovery confirmation" : "Promotion confirmation"}
            </span>
            <h3 id="promotion-confirm-title">{pendingConfirmation.title}</h3>
            <p>{pendingConfirmation.description}</p>
            <div className="promotion-confirm-actions">
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPendingConfirmation(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={pendingConfirmation.type === "rollback" ? "promotion-confirm-danger" : "primary-btn"}
                onClick={confirmPendingAction}
              >
                {pendingConfirmation.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
