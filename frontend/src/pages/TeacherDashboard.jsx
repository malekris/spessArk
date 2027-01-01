// src/pages/TeacherDashboard.jsx
import React, { useEffect, useState, useCallback } from "react";
import "./AdminDashboard.css";
import "./TeacherDashboard.css";
import badge from "../assets/badge.png";
import useIdleSessionPrompt from "../hooks/useIdleSessionPrompt";
import { useNavigate } from "react-router-dom";
import { plainFetch } from "../lib/api";
import ArkMaintenancePage from "../components/ArkMaintenancePage";
import TeacherConnectionState from "../components/teacher-dashboard/TeacherConnectionState";
import TeacherLoginNotice from "../components/teacher-dashboard/TeacherLoginNotice";
import { loadPdfTools } from "../utils/loadPdfTools";
import {
  TEACHER_SESSION_EXPIRED_EVENT,
  TEACHER_SESSION_IDLE_EXPIRES_AT_KEY,
  TEACHER_SESSION_LOGOUT_SIGNAL_KEY,
  clearTeacherSession,
  forceTeacherLogout,
  notifyTeacherSessionExpired,
  readTeacherIdleExpiry,
  writeTeacherIdleExpiry,
} from "../utils/teacherSecurity";
import {
  DEFAULT_SCHOOL_CALENDAR,
  getSchoolCalendarBadge,
  normalizeSchoolCalendar,
} from "../utils/schoolCalendar";
import { getOLevelMarkEntryColumns } from "../utils/oLevelYearAssessmentPolicy";
import { groupSubIctTeacherAssignments } from "../utils/teacherAlevelAssignmentGroups";
import { groupOLevelOptionalTeacherAssignments } from "../utils/teacherOLevelAssignmentGroups";

// ============================
// CONSTANTS / CONFIG
// ============================
const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:5001";

// ============================
// HELPERS
// ============================
const formatDateTime = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
};

const getMarkColumns = (isAlevel, term, academicYear) => {
  if (isAlevel) return ["MID", "EOT"];
  return getOLevelMarkEntryColumns(term, academicYear);
};

const getScoreConstraints = (isAlevel, aoi) => {
  if (isAlevel) return { min: 0, max: 100, step: 1 };
  if (aoi === "EXAM80") return { min: 0, max: 80, step: 1 };
  return { min: 0.9, max: 3.0, step: 0.1 };
};

const calculateAverage = (marksObj, averageColumns) => {
  const values = (averageColumns || [])
    .map((c) => marksObj?.[c])
    .map((v) => {
      if (v === null || v === undefined || v === "" || v === "Missed") return null;
      if (typeof v === "number") return Number.isFinite(v) ? v : null;
      const parsed = Number(v);
      return Number.isFinite(parsed) ? parsed : null;
    })
    .filter((v) => v !== null);
  if (values.length === 0) return "—";
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return avg.toFixed(2);
};

const getAssignmentDisplayLabel = (assignment) => {
  if (!assignment) return "—";
  if (assignment.subject_display) return assignment.subject_display;
  if (assignment.paper_label && assignment.paper_label !== "Single") {
    return `${assignment.subject} — ${assignment.paper_label}`;
  }
  return assignment.subject || "—";
};

const formatColumnLabel = (column) => {
  if (!column) return "—";
  return column === "EXAM80" ? "/80 (END)" : column;
};

const comparableMarkValue = (score, status) => {
  if (status === "Missed" || score === "Missed") return "Missed";
  if (score === undefined || score === null || score === "") return undefined;
  const numericScore = Number(score);
  return Number.isFinite(numericScore) ? numericScore : score;
};

const markValuesMatch = (left, right) =>
  comparableMarkValue(left, left === "Missed" ? "Missed" : "Present") ===
  comparableMarkValue(right, right === "Missed" ? "Missed" : "Present");

const normalizeOperationalTerm = (value) => {
  const raw = String(value || "").trim().toLowerCase();
  if (/\b(term\s*3|iii|3)\b/.test(raw)) return "Term 3";
  if (/\b(term\s*2|ii|2)\b/.test(raw)) return "Term 2";
  if (/\b(term\s*1|i|1)\b/.test(raw)) return "Term 1";
  return "";
};

const getCalendarMarksContext = (calendar, date = new Date()) => {
  const badge = getSchoolCalendarBadge(calendar, date);
  const isActiveTermWindow = badge.status === "In Session";
  const term = isActiveTermWindow ? normalizeOperationalTerm(badge.termLabel) : "";
  const currentYear = date.getFullYear();
  const calendarYear = Number(badge.academicYear);
  const year = isActiveTermWindow && Number.isFinite(calendarYear) ? calendarYear : currentYear;

  return {
    term,
    year: Number.isFinite(year) ? year : currentYear,
    badge,
    displayLabel: badge.termLabel || badge.status || "Calendar Awaiting Update",
    canDriveMarksTerm: Boolean(term),
  };
};

const matchesAssignmentSearch = (assignment, rawQuery) => {
  const query = String(rawQuery || "").trim().toLowerCase();
  if (!query) return true;

  const haystack = [
    assignment?.class_level,
    assignment?.stream,
    assignment?.subject,
    assignment?.subject_display,
    assignment?.paper_label,
    assignment?.isAlevel ? "a level" : "o level",
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return haystack.includes(query);
};

// ============================
// MAIN COMPONENT
// ============================
export default function TeacherDashboard({ teacher: initialTeacher, onLogout }) {
  const navigate = useNavigate();
  const TEACHER_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
  const TEACHER_IDLE_WARNING_MS = 90 * 1000;

  // ----------------------------
  // Session / Idle logout
  // ----------------------------
  const handleLogout = useCallback(() => {
    if (typeof onLogout === "function") {
      clearTeacherSession();
      onLogout();
    } else {
      forceTeacherLogout("/ark/teacher-login", { reason: "manual-logout" });
    }
  }, [onLogout]);

  const { promptVisible, secondsRemaining, renewSession, logoutNow } = useIdleSessionPrompt({
    onTimeout: () => {
      if (typeof onLogout === "function") {
        clearTeacherSession();
        onLogout();
        return;
      }
      forceTeacherLogout("/ark/teacher-login", { reason: "idle-timeout" });
    },
    idleMs: TEACHER_IDLE_TIMEOUT_MS,
    warningMs: TEACHER_IDLE_WARNING_MS,
    idleExpiryKey: TEACHER_SESSION_IDLE_EXPIRES_AT_KEY,
    logoutSignalKey: TEACHER_SESSION_LOGOUT_SIGNAL_KEY,
    readIdleExpiry: readTeacherIdleExpiry,
    writeIdleExpiry: writeTeacherIdleExpiry,
    notifySessionExpired: notifyTeacherSessionExpired,
  });
  const resetIdleTimer = renewSession;

  // ----------------------------
  // Orientation hint (mobile)
  // ----------------------------
  const [isPortrait, setIsPortrait] = useState(
    typeof window !== "undefined" && window.matchMedia("(orientation: portrait)").matches
  );
  const [isMobileTable, setIsMobileTable] = useState(
    typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches
  );
  const [mobileEntryMode, setMobileEntryMode] = useState(
    typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches ? "quick" : "table"
  );
  const [quickEntryIndex, setQuickEntryIndex] = useState(0);

  useEffect(() => {
    const mq = window.matchMedia("(orientation: portrait)");
    const handler = (e) => setIsPortrait(e.matches);
    if (mq.addEventListener) mq.addEventListener("change", handler);
    else if (mq.addListener) mq.addListener(handler);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", handler);
      else if (mq.removeListener) mq.removeListener(handler);
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 900px)");
    const handler = (e) => setIsMobileTable(e.matches);
    if (mq.addEventListener) mq.addEventListener("change", handler);
    else if (mq.addListener) mq.addListener(handler);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", handler);
      else if (mq.removeListener) mq.removeListener(handler);
    };
  }, []);

  useEffect(() => {
    if (!isMobileTable) {
      setMobileEntryMode("table");
    }
  }, [isMobileTable]);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previous = {
      htmlOverflowY: html.style.overflowY,
      bodyOverflowY: body.style.overflowY,
      htmlOverflowX: html.style.overflowX,
      bodyOverflowX: body.style.overflowX,
      htmlTouchAction: html.style.touchAction,
      bodyTouchAction: body.style.touchAction,
      htmlOverscroll: html.style.overscrollBehaviorY,
      bodyOverscroll: body.style.overscrollBehaviorY,
    };

    html.style.overflowY = "auto";
    body.style.overflowY = "auto";
    html.style.overflowX = "hidden";
    body.style.overflowX = "hidden";
    html.style.touchAction = "pan-y";
    body.style.touchAction = "pan-y";
    html.style.overscrollBehaviorY = "auto";
    body.style.overscrollBehaviorY = "auto";

    return () => {
      html.style.overflowY = previous.htmlOverflowY;
      body.style.overflowY = previous.bodyOverflowY;
      html.style.overflowX = previous.htmlOverflowX;
      body.style.overflowX = previous.bodyOverflowX;
      html.style.touchAction = previous.htmlTouchAction;
      body.style.touchAction = previous.bodyTouchAction;
      html.style.overscrollBehaviorY = previous.htmlOverscroll;
      body.style.overscrollBehaviorY = previous.bodyOverscroll;
    };
  }, []);

  // ----------------------------
  // Password modal
  // ----------------------------
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [passwordResetMode, setPasswordResetMode] = useState(false);
  const [settingsTab, setSettingsTab] = useState("password");
  const [passwordForm, setPasswordForm] = useState({ current: "", next: "", confirm: "" });
  const [passwordError, setPasswordError] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [nameForm, setNameForm] = useState({ next: "" });
  const [nameError, setNameError] = useState("");
  const [nameSaving, setNameSaving] = useState(false);
  const [emailForm, setEmailForm] = useState({ next: "", confirm: "", password: "" });
  const [emailError, setEmailError] = useState("");
  const [emailSaving, setEmailSaving] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState("");
  const [showHelpModal, setShowHelpModal] = useState(false);

  // ----------------------------
  // Profile
  // ----------------------------
  const [teacher, setTeacher] = useState(() => {
    try {
      return initialTeacher ? initialTeacher : JSON.parse(localStorage.getItem("teacherProfile"));
    } catch {
      return null;
    }
  });
  const [maintenance, setMaintenance] = useState(null);
  const [connectionIssue, setConnectionIssue] = useState(() =>
    typeof navigator !== "undefined" && navigator.onLine === false
      ? { kind: "offline", detectedAt: Date.now() }
      : null
  );
  const [connectionRetrying, setConnectionRetrying] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem("teacherToken");
    if (!token) {
      if (typeof onLogout === "function") {
        clearTeacherSession();
        onLogout();
      } else {
        forceTeacherLogout("/ark/teacher-login", { reason: "token-missing" });
      }
    }
  }, [onLogout]);

  useEffect(() => {
    let active = true;

    const checkMaintenance = () => {
      fetch(`${API_BASE}/api/system/maintenance`, { cache: "no-store" })
        .then((res) => {
          if (!res.ok) throw new Error("Maintenance status unavailable");
          return res.json();
        })
        .then((settings) => {
          if (!active) return;
          if (settings?.enabled) {
            clearTeacherSession();
            setMaintenance(settings);
          } else {
            setMaintenance(null);
          }
        })
        .catch(() => {
          if (active) setMaintenance(null);
        });
    };

    checkMaintenance();
    const timerId = window.setInterval(checkMaintenance, 60_000);

    return () => {
      active = false;
      window.clearInterval(timerId);
    };
  }, []);

  useEffect(() => {
    if (!showChangePassword) return;
    setNameForm({ next: teacher?.name || "" });
    setNameError("");
  }, [showChangePassword, teacher?.name]);

  useEffect(() => {
    const handleTeacherSessionExpired = (event) => {
      const shouldBroadcast = event?.detail?.source !== "storage-logout-signal";
      if (typeof onLogout === "function") {
        if (shouldBroadcast) {
          forceTeacherLogout("/ark/teacher-login", {
            broadcast: true,
            reason: event?.detail?.reason || "session-expired",
          });
          return;
        }
        clearTeacherSession();
        onLogout();
        return;
      }

      forceTeacherLogout("/ark/teacher-login", {
        broadcast: shouldBroadcast,
        reason: event?.detail?.reason || "session-expired",
      });
    };

    window.addEventListener(TEACHER_SESSION_EXPIRED_EVENT, handleTeacherSessionExpired);
    return () => window.removeEventListener(TEACHER_SESSION_EXPIRED_EVENT, handleTeacherSessionExpired);
  }, [onLogout]);

  const fetchWithTeacherAuth = useCallback(async (input, init = {}) => {
    const requestStartedAt = Date.now();
    let res;
    try {
      res = await fetch(input, init);
    } catch (error) {
      setConnectionIssue({
        kind: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "outage",
        detectedAt: Date.now(),
      });
      throw error;
    }

    if (res.status === 401) {
      notifyTeacherSessionExpired({
        source: "teacher-fetch",
        reason: "token-invalid",
      });
      const error = new Error("Teacher session expired. Please sign in again.");
      error.status = 401;
      throw error;
    }

    if ([502, 503, 504].includes(res.status)) {
      setConnectionIssue({ kind: "outage", detectedAt: Date.now() });
    } else if (res.ok) {
      setConnectionIssue((current) =>
        current?.kind === "outage" && current.detectedAt <= requestStartedAt
          ? null
          : current
      );
    }
    return res;
  }, []);

  // ----------------------------
  // Assignments state
  // ----------------------------
  const [assignments, setAssignments] = useState([]);
  const [aLevelAssignments, setALevelAssignments] = useState([]);
  const [selectedAssignment, setSelectedAssignment] = useState(null);
  const [assignmentSearch, setAssignmentSearch] = useState("");
  const [focusedColumn, setFocusedColumn] = useState(null);
  const [assignmentStatuses, setAssignmentStatuses] = useState({});
  const [assignmentStatusesLoading, setAssignmentStatusesLoading] = useState(false);
  const [portalRefreshKey, setPortalRefreshKey] = useState(0);
  const [recentActivity, setRecentActivity] = useState({
    assignment: null,
    save: null,
    pdf: null,
  });
  const [calendarSyncClock, setCalendarSyncClock] = useState(() => new Date());
  const [schoolCalendar, setSchoolCalendar] = useState(() =>
    normalizeSchoolCalendar(DEFAULT_SCHOOL_CALENDAR)
  );

  const examType = "MID"; // Kept for the existing A-Level marks payload contract.
  // ----------------------------
  // Marks (AOI / A-Level) state
  // ----------------------------
  const [students, setStudents] = useState([]);
  const [studentMarks, setStudentMarks] = useState({});
  const [initialStudentMarks, setInitialStudentMarks] = useState({});
  const [studentStatus, setStudentStatus] = useState({});
  const [learnerSearch, setLearnerSearch] = useState("");

  const [marksYear, setMarksYear] = useState(new Date().getFullYear());
  const [marksTerm, setMarksTerm] = useState("Term 1");
  const [marksCalendarSync, setMarksCalendarSync] = useState(true);

  const [marksLoading, setMarksLoading] = useState(false);
  const [marksSaving, setMarksSaving] = useState(false);
  const [marksError, setMarksError] = useState("");
  const [markErrors, setMarkErrors] = useState({});
  const [pendingMissedConfirmation, setPendingMissedConfirmation] = useState(null);
  const [showMarksSavedModal, setShowMarksSavedModal] = useState(false);
  const [marksSavedSummary, setMarksSavedSummary] = useState(null);

  const retryTeacherConnection = useCallback(async ({ showProgress = true } = {}) => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setConnectionIssue({ kind: "offline", detectedAt: Date.now() });
      return false;
    }

    if (showProgress) setConnectionRetrying(true);
    try {
      const response = await fetch(`${API_BASE}/api/system/maintenance`, {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`Connection check failed (${response.status})`);

      const settings = await response.json().catch(() => null);
      if (settings?.enabled) setMaintenance(settings);
      setConnectionIssue(null);
      setPortalRefreshKey((value) => value + 1);
      return true;
    } catch (error) {
      console.warn("Teacher connection check failed:", error);
      setConnectionIssue({
        kind: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "outage",
        detectedAt: Date.now(),
      });
      return false;
    } finally {
      if (showProgress) setConnectionRetrying(false);
    }
  }, []);

  useEffect(() => {
    const handleOffline = () => {
      setConnectionIssue({ kind: "offline", detectedAt: Date.now() });
      setConnectionRetrying(false);
    };
    const handleOnline = () => {
      retryTeacherConnection({ showProgress: false });
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [retryTeacherConnection]);

  useEffect(() => {
    if (!connectionIssue || connectionIssue.kind === "offline") return undefined;
    const timerId = window.setInterval(() => {
      retryTeacherConnection({ showProgress: false });
    }, 15_000);
    return () => window.clearInterval(timerId);
  }, [connectionIssue, retryTeacherConnection]);

  useEffect(() => {
    if (!teacher) return;
    const storageKey = `teacherDashboardRecentActivity:${teacher.id || teacher.email || "default"}`;

    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      setRecentActivity({
        assignment: saved?.assignment || null,
        save: saved?.save || null,
        pdf: saved?.pdf || null,
      });
    } catch {
      setRecentActivity({ assignment: null, save: null, pdf: null });
    }
  }, [teacher?.id, teacher?.email]);

  useEffect(() => {
    if (!teacher) return;
    const storageKey = `teacherDashboardRecentActivity:${teacher.id || teacher.email || "default"}`;
    localStorage.setItem(storageKey, JSON.stringify(recentActivity));
  }, [recentActivity, teacher?.id, teacher?.email]);

  useEffect(() => {
    let isCancelled = false;

    const syncSchoolCalendar = () => {
      plainFetch("/api/school-calendar")
        .then((data) => {
          if (!isCancelled) {
            setSchoolCalendar(normalizeSchoolCalendar(data));
          }
        })
        .catch((err) => {
          console.error("Error loading shared school calendar:", err);
          if (!isCancelled) {
            setSchoolCalendar(normalizeSchoolCalendar(DEFAULT_SCHOOL_CALENDAR));
          }
        });
    };

    syncSchoolCalendar();
    const refreshTimer = window.setInterval(syncSchoolCalendar, 5 * 60 * 1000);
    window.addEventListener("focus", syncSchoolCalendar);

    return () => {
      isCancelled = true;
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", syncSchoolCalendar);
    };
  }, []);

  useEffect(() => {
    const syncClock = () => setCalendarSyncClock(new Date());
    const clockTimer = window.setInterval(syncClock, 5 * 60 * 1000);
    window.addEventListener("focus", syncClock);

    return () => {
      window.clearInterval(clockTimer);
      window.removeEventListener("focus", syncClock);
    };
  }, []);

  useEffect(() => {
    if (!marksCalendarSync) return;

    const calendarContext = getCalendarMarksContext(schoolCalendar, calendarSyncClock);
    if (calendarContext.term) {
      setMarksTerm((previous) =>
        previous === calendarContext.term ? previous : calendarContext.term
      );
    }
    if (calendarContext.year) {
      setMarksYear((previous) =>
        String(previous) === String(calendarContext.year) ? previous : calendarContext.year
      );
    }
  }, [schoolCalendar, calendarSyncClock, marksCalendarSync]);

  const loadAssignmentStatuses = useCallback(async () => {
    const token = localStorage.getItem("teacherToken");
    const assignmentRows = [
      ...assignments.map((assignment) => ({ ...assignment, isAlevel: false })),
      ...aLevelAssignments.map((assignment) => ({ ...assignment, isAlevel: true })),
    ];

    if (!token || assignmentRows.length === 0) {
      setAssignmentStatuses({});
      return;
    }

    try {
      setAssignmentStatusesLoading(true);

      const entries = await Promise.all(
        assignmentRows.map(async (assignment) => {
          const key = `${assignment.isAlevel ? "al" : "ol"}-${assignment.id}`;
          const isCombinedSubIct =
            assignment.isAlevel === true && assignment.isCombinedSubIct === true;
          const isCombinedOLevelOptional =
            assignment.isAlevel !== true && assignment.isCombinedOLevelOptional === true;
          const params = new URLSearchParams({ year: marksYear, term: marksTerm });
          if (isCombinedSubIct || isCombinedOLevelOptional) {
            params.set("assignmentIds", assignment.assignmentIds.join(","));
          } else {
            params.set("assignmentId", assignment.id);
          }

          const studentsPath = isCombinedOLevelOptional
            ? `/api/teachers/combined-optional/students?assignmentIds=${assignment.assignmentIds.join(",")}&year=${marksYear}`
            : isCombinedSubIct
            ? `/api/alevel/teachers/alevel-combined-sub-ict/students?assignmentIds=${assignment.assignmentIds.join(",")}`
            : assignment.isAlevel
            ? `/api/alevel/teachers/alevel-assignments/${assignment.id}/students`
            : `/api/teachers/assignments/${assignment.id}/students`;
          const marksPath = isCombinedOLevelOptional
            ? `/api/teachers/combined-optional/marks?${params}`
            : isCombinedSubIct
            ? `/api/alevel/teachers/alevel-combined-sub-ict/marks?${params}`
            : assignment.isAlevel
            ? `/api/alevel/teachers/alevel-marks?${params}`
            : `/api/teachers/marks?${params}`;

          try {
            const [studentsRes, marksRes] = await Promise.all([
              fetchWithTeacherAuth(
                `${API_BASE}${studentsPath}`,
                {
                  cache: "no-store",
                  headers: { Authorization: `Bearer ${token}` },
                }
              ),
              fetchWithTeacherAuth(
                `${API_BASE}${marksPath}`,
                {
                  cache: "no-store",
                  headers: { Authorization: `Bearer ${token}` },
                }
              ),
            ]);

            if (!studentsRes.ok || !marksRes.ok) {
              throw new Error("Status sync failed");
            }

            const studentsBody = await studentsRes.json();
            const marksBody = await marksRes.json();
            const studentsList = Array.isArray(studentsBody)
              ? studentsBody
              : Array.isArray(studentsBody?.students)
              ? studentsBody.students
              : [];
            const marksList = Array.isArray(marksBody) ? marksBody : [];
            const expectedColumns = getMarkColumns(
              assignment.isAlevel === true,
              marksTerm,
              marksYear
            );
            const expectedEntries = studentsList.length * expectedColumns.length;
            const recordedEntries = new Set(
              marksList
                .map((mark) => ({
                  studentId: Number(mark?.student_id),
                  column: String(mark?.aoi_label || "").trim().toUpperCase(),
                }))
                .filter(
                  ({ studentId, column }) =>
                    Number.isInteger(studentId) && expectedColumns.includes(column)
                )
                .map(({ studentId, column }) => `${studentId}:${column}`)
            ).size;

            let label = "Not Started";
            let tone = {
              color: "#cbd5e1",
              border: "1px solid rgba(148, 163, 184, 0.2)",
              background: "rgba(148, 163, 184, 0.08)",
            };

            if (recordedEntries > 0 && expectedEntries > 0 && recordedEntries >= expectedEntries) {
              label = "Complete";
              tone = {
                color: "#d1fae5",
                border: "1px solid rgba(16, 185, 129, 0.24)",
                background: "rgba(16, 185, 129, 0.12)",
              };
            } else if (recordedEntries > 0) {
              label = "In Progress";
              tone = {
                color: "#fef3c7",
                border: "1px solid rgba(245, 158, 11, 0.24)",
                background: "rgba(245, 158, 11, 0.12)",
              };
            }

            return [
              key,
              {
                label,
                learners: studentsList.length,
                recordedEntries,
                expectedEntries,
                tone,
              },
            ];
          } catch {
            return [
              key,
              {
                label: "Ready",
                learners: 0,
                recordedEntries: 0,
                expectedEntries: 0,
                tone: {
                  color: "#e0f2fe",
                  border: "1px solid rgba(56, 189, 248, 0.24)",
                  background: "rgba(56, 189, 248, 0.1)",
                },
              },
            ];
          }
        })
      );

      setAssignmentStatuses(Object.fromEntries(entries));
    } finally {
      setAssignmentStatusesLoading(false);
    }
  }, [aLevelAssignments, assignments, fetchWithTeacherAuth, marksTerm, marksYear]);

  // ----------------------------
  // Initial data fetches
  // ----------------------------
  useEffect(() => {
    const token = localStorage.getItem("teacherToken");
    if (!token) return;

    // O-Level assignments
    fetchWithTeacherAuth(`${API_BASE}/api/teachers/assignments`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => {
        if (!r.ok) throw new Error(`Assignments unavailable (${r.status})`);
        return r.json();
      })
      .then((d) =>
        setAssignments(groupOLevelOptionalTeacherAssignments(Array.isArray(d) ? d : []))
      )
      .catch((error) => console.warn("O-Level assignments refresh failed:", error));

    // A-Level assignments (robust multi-route fetch for mixed deployments)
    (async () => {
      try {
        const endpoints = [
          "/api/alevel/teachers/alevel-assignments-by-email",
          "/api/teachers/alevel-assignments",
          "/api/teachers/teachers/alevel-assignments",
          "/api/alevel/teachers/alevel-assignments",
        ];

        const collected = [];
        for (const ep of endpoints) {
          try {
            const res = await fetchWithTeacherAuth(`${API_BASE}${ep}`, {
              cache: "no-store",
              headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) continue;
            const body = await res.json().catch(() => null);
            const rows = Array.isArray(body)
              ? body
              : Array.isArray(body?.assignments)
              ? body.assignments
              : Array.isArray(body?.data)
              ? body.data
              : [];
            collected.push(...rows);
            if (rows.length > 0) break;
          } catch {
            // try next endpoint
          }
        }

        const deduped = Array.from(
          new Map(
            collected
              .filter((r) => r && r.id != null)
              .map((r) => [
                `al-${r.id}`,
                {
                  ...r,
                  subject: r.subject ?? r.subject_name ?? "—",
                  paper_label: r.paper_label ?? "Single",
                  subject_display:
                    r.subject_display ??
                    [r.subject ?? r.subject_name ?? "—", r.paper_label && r.paper_label !== "Single" ? r.paper_label : ""]
                      .filter(Boolean)
                      .join(" — "),
                  stream: r.stream ?? "—",
                },
              ])
          ).values()
        );

        // Never merge unscoped admin assignments into teacher view.
        // Only keep rows from scoped teacher endpoints above.
        const merged = deduped;
        const finalRows = Array.from(
          new Map(
            merged
              .filter((r) => r && r.id != null)
              .map((r) => [
                `al-${r.id}`,
                {
                  ...r,
                  subject: r.subject ?? r.subject_name ?? "—",
                  paper_label: r.paper_label ?? "Single",
                  subject_display:
                    r.subject_display ??
                    [r.subject ?? r.subject_name ?? "—", r.paper_label && r.paper_label !== "Single" ? r.paper_label : ""]
                      .filter(Boolean)
                      .join(" — "),
                  stream: r.stream ?? "—",
                },
              ])
          ).values()
        );
        setALevelAssignments(groupSubIctTeacherAssignments(finalRows));
      } catch (error) {
        console.warn("A-Level assignments refresh failed:", error);
      }
    })();
  }, [fetchWithTeacherAuth, portalRefreshKey, teacher?.id, teacher?.name, teacher?.email]);

  useEffect(() => {
    const refreshRestoredPortal = (event) => {
      if (event.persisted) {
        setPortalRefreshKey((value) => value + 1);
      }
    };

    window.addEventListener("pageshow", refreshRestoredPortal);
    return () => window.removeEventListener("pageshow", refreshRestoredPortal);
  }, []);

  useEffect(() => {
    document.title = "Teacher Dashboard | SPESS ARK";
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shouldReset = params.get("reset") === "1" || sessionStorage.getItem("teacherResetMode") === "1";
    if (shouldReset) {
      setPasswordResetMode(true);
      setSettingsTab("password");
      setShowChangePassword(true);
    }
  }, []);

  useEffect(() => {
    loadAssignmentStatuses();
  }, [loadAssignmentStatuses]);

  useEffect(() => {
    setLearnerSearch("");
  }, [selectedAssignment?.id, selectedAssignment?.isAlevel]);

  const closeSettingsModal = useCallback(() => {
    setShowChangePassword(false);
    setSettingsNotice("");
    setPasswordError("");
    setNameError("");
    setEmailError("");
    setPasswordForm({ current: "", next: "", confirm: "" });
    setNameForm({ next: teacher?.name || "" });
    setEmailForm({ next: "", confirm: "", password: "" });
    setSettingsTab("password");

    if (passwordResetMode) {
      sessionStorage.removeItem("teacherResetMode");
      setPasswordResetMode(false);
      navigate("/ark/teacher", { replace: true });
    }
  }, [navigate, passwordResetMode, teacher?.name]);

  // ============================
  // API: load students & marks (handles O-Level AOIs and A-Level MID/EOT)
  // ============================
  const loadStudentsAndMarks = useCallback(async (assignment) => {
    const isAlevel = assignment.isAlevel === true;
    const isCombinedSubIct = isAlevel && assignment.isCombinedSubIct === true;
    const isCombinedOLevelOptional =
      !isAlevel && assignment.isCombinedOLevelOptional === true;
    const token = localStorage.getItem("teacherToken");
    if (!token || !assignment) return;

    try {
      setMarksLoading(true);
      setMarksError("");

      // 1) fetch students
      const studentsPath = isCombinedOLevelOptional
        ? `/api/teachers/combined-optional/students?assignmentIds=${assignment.assignmentIds.join(",")}&year=${marksYear}`
        : isCombinedSubIct
        ? `/api/alevel/teachers/alevel-combined-sub-ict/students?assignmentIds=${assignment.assignmentIds.join(",")}`
        : isAlevel
        ? `/api/alevel/teachers/alevel-assignments/${assignment.id}/students`
        : `/api/teachers/assignments/${assignment.id}/students`;
      const studentsRes = await fetchWithTeacherAuth(
        `${API_BASE}${studentsPath}`,
        {
          cache: "no-store",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      

      if (!studentsRes.ok) {
        const text = await studentsRes.text();
        throw new Error(text || `Failed to load students (${studentsRes.status})`);
      }

      const dataStudents = await studentsRes.json();
      const studentsList = Array.isArray(dataStudents)
        ? dataStudents
        : Array.isArray(dataStudents.students)
        ? dataStudents.students
        : [];

      // 2) fetch marks
      let marks = [];
      if (isAlevel) {
        const params = new URLSearchParams({ year: marksYear, term: marksTerm });
        if (isCombinedSubIct) {
          params.set("assignmentIds", assignment.assignmentIds.join(","));
        } else {
          params.set("assignmentId", assignment.id);
        }
        const marksPath = isCombinedSubIct
          ? `/api/alevel/teachers/alevel-combined-sub-ict/marks?${params}`
          : `/api/alevel/teachers/alevel-marks?${params}`;
        const resMarks = await fetchWithTeacherAuth(`${API_BASE}${marksPath}`, {
          cache: "no-store",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (resMarks.ok) marks = await resMarks.json();
        else console.warn("A-Level marks warning:", await resMarks.text());
      } else {
        const params = new URLSearchParams({ year: marksYear, term: marksTerm });
        if (isCombinedOLevelOptional) {
          params.set("assignmentIds", assignment.assignmentIds.join(","));
        } else {
          params.set("assignmentId", assignment.id);
        }
        const marksPath = isCombinedOLevelOptional
          ? `/api/teachers/combined-optional/marks?${params}`
          : `/api/teachers/marks?${params}`;
        const resMarks = await fetchWithTeacherAuth(`${API_BASE}${marksPath}`, {
          cache: "no-store",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (resMarks.ok) marks = await resMarks.json();
        else console.warn("O-Level marks warning:", await resMarks.text());
      }

      // 3) normalize marks into maps: marksMap[studentId][aoiLabel] = value/status
      const marksMap = {};
      const statusMap = {};

      (marks || []).forEach((m) => {
        if (!marksMap[m.student_id]) marksMap[m.student_id] = {};
        if (!statusMap[m.student_id]) statusMap[m.student_id] = {};

        const aoi = (m.aoi_label || "").toUpperCase();
        if (!aoi) return;

        if (m.status === "Missed") {
          marksMap[m.student_id][aoi] = "Missed";
          statusMap[m.student_id][aoi] = "Missed";
        } else {
          marksMap[m.student_id][aoi] = m.score;
          statusMap[m.student_id][aoi] = "Present";
        }
      });

      // 4) initialize student marks/status using the appropriate columns
      const columns = getMarkColumns(isAlevel, marksTerm, marksYear);

      const studentMarksInit = {};
      const studentStatusInit = {};

      studentsList.forEach((s) => {
        studentMarksInit[s.id] = {};
        studentStatusInit[s.id] = {};
        columns.forEach((col) => {
          // support lower-case keys from older servers as well
          studentMarksInit[s.id][col] =
            marksMap[s.id]?.[col] ?? marksMap[s.id]?.[col.toLowerCase()] ?? undefined;

          studentStatusInit[s.id][col] = statusMap[s.id]?.[col] ?? "Present";
        });
      });

      setStudents(studentsList);
      setStudentMarks(studentMarksInit);
      setInitialStudentMarks(studentMarksInit);
      setStudentStatus(studentStatusInit);
      setMarkErrors({});
    } catch (err) {
      console.error("Load students/marks error:", err);
      setMarksError("Failed to load learners or marks.");
      setStudents([]);
      setStudentMarks({});
      setInitialStudentMarks({});
      setStudentStatus({});
    } finally {
      setMarksLoading(false);
    }
  }, [fetchWithTeacherAuth, marksTerm, marksYear]);

  // Load the live roster when the teacher opens an assignment or changes session.
  // Avoid focus-triggered reloads because they can overwrite unsaved mark entry.
  useEffect(() => {
    if (!selectedAssignment) return;
    loadStudentsAndMarks(selectedAssignment);
  }, [loadStudentsAndMarks, selectedAssignment]);

  // ----------------------------
  // Change password handler
  // ----------------------------
  const handleChangePassword = async () => {
    setPasswordError("");
    setSettingsNotice("");

    if (!passwordResetMode && !passwordForm.current) {
      setPasswordError("All fields are required.");
      return;
    }

    if (!passwordForm.next || !passwordForm.confirm) {
      setPasswordError("All fields are required.");
      return;
    }

    if (passwordForm.next.length < 6) {
      setPasswordError("New password must be at least 6 characters.");
      return;
    }

    if (passwordForm.next !== passwordForm.confirm) {
      setPasswordError("Passwords do not match.");
      return;
    }

    try {
      setPasswordSaving(true);
      const token = localStorage.getItem("teacherToken");

      const endpoint = passwordResetMode
        ? "/api/teachers/reset-password"
        : "/api/teachers/change-password";

      const payload = passwordResetMode
        ? { newPassword: passwordForm.next }
        : { currentPassword: passwordForm.current, newPassword: passwordForm.next };

      const res = await fetchWithTeacherAuth(`${API_BASE}${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to change password");

      setSettingsNotice("Password updated successfully.");
      if (passwordResetMode) {
        sessionStorage.removeItem("teacherResetMode");
        setShowChangePassword(false);
        setPasswordResetMode(false);
        navigate("/ark/teacher", { replace: true });
      }
      setPasswordForm({ current: "", next: "", confirm: "" });
    } catch (err) {
      setPasswordError(err.message);
    } finally {
      setPasswordSaving(false);
    }
  };

  const handleChangeEmail = async () => {
    setEmailError("");
    setSettingsNotice("");

    if (!emailForm.next || !emailForm.confirm || !emailForm.password) {
      setEmailError("All fields are required.");
      return;
    }

    const normalizedNext = String(emailForm.next || "").trim().toLowerCase();
    const normalizedConfirm = String(emailForm.confirm || "").trim().toLowerCase();

    if (normalizedNext !== normalizedConfirm) {
      setEmailError("Email addresses do not match.");
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedNext)) {
      setEmailError("Enter a valid email address.");
      return;
    }

    try {
      setEmailSaving(true);
      const token = localStorage.getItem("teacherToken");

      const res = await fetchWithTeacherAuth(`${API_BASE}/api/teachers/change-email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: emailForm.password,
          newEmail: normalizedNext,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to change email");

      if (data?.token) {
        localStorage.setItem("teacherToken", data.token);
      }
      if (data?.teacher) {
        localStorage.setItem("teacherProfile", JSON.stringify(data.teacher));
        setTeacher(data.teacher);
      }

      setEmailForm({ next: "", confirm: "", password: "" });
      setSettingsNotice("Email updated successfully.");
    } catch (err) {
      setEmailError(err.message);
    } finally {
      setEmailSaving(false);
    }
  };

  const handleChangeName = async () => {
    setNameError("");
    setSettingsNotice("");

    const normalizedName = String(nameForm.next || "").trim().replace(/\s+/g, " ");
    if (!normalizedName) {
      setNameError("Name is required.");
      return;
    }

    if (normalizedName.length < 2) {
      setNameError("Name is too short.");
      return;
    }

    if (normalizedName.length > 150) {
      setNameError("Name is too long.");
      return;
    }

    if (normalizedName === String(teacher?.name || "").trim()) {
      setNameError("Enter a different name.");
      return;
    }

    try {
      setNameSaving(true);
      const token = localStorage.getItem("teacherToken");

      const res = await fetchWithTeacherAuth(`${API_BASE}/api/teachers/change-name`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          newName: normalizedName,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update name");

      if (data?.teacher) {
        localStorage.setItem("teacherProfile", JSON.stringify(data.teacher));
        setTeacher(data.teacher);
      }

      setNameForm({ next: normalizedName });
      setSettingsNotice("Name updated successfully.");
    } catch (err) {
      setNameError(err.message);
    } finally {
      setNameSaving(false);
    }
  };

  // ----------------------------
  // Helpers for mark UI
  // ----------------------------
  const setAOIStatus = (studentId, aoi, value) => {
    resetIdleTimer();
    setStudentStatus((p) => {
      const copy = { ...(p || {}) };
      copy[studentId] = { ...(copy[studentId] || {}), [aoi]: value };
      return copy;
    });

    if (value === "Missed") {
      setStudentMarks((p) => ({ ...(p || {}), [studentId]: { ...(p?.[studentId] || {}), [aoi]: "Missed" } }));
      setMarkErrors((prev) => {
        const copy = { ...prev };
        delete copy[`${studentId}_${aoi}`];
        return copy;
      });
    } else {
      setStudentMarks((p) => {
        const copy = { ...(p || {}) };
        copy[studentId] = { ...(copy[studentId] || {}), [aoi]: copy[studentId]?.[aoi] === "Missed" ? "" : copy[studentId]?.[aoi] };
        return copy;
      });
    }
  };

  const setAOIScore = (studentId, aoi, raw) => {
    resetIdleTimer();
    if (raw === "") {
      setStudentMarks((p) => ({ ...(p || {}), [studentId]: { ...(p?.[studentId] || {}), [aoi]: "" } }));
      setMarkErrors((p) => {
        const copy = { ...(p || {}) };
        delete copy[`${studentId}_${aoi}`];
        return copy;
      });
      return;
    }

    const num = Number(raw);
    const isAlevel = selectedAssignment?.isAlevel === true;
    const limits = getScoreConstraints(isAlevel, aoi);

    if (Number.isNaN(num) || num < limits.min || num > limits.max) {
      const msg = aoi === "EXAM80"
        ? "Score must be between 0 and 80"
        : isAlevel
        ? "Score must be between 0 and 100"
        : "Score must be between 0.9 and 3.0";
      setMarkErrors((p) => ({ ...(p || {}), [`${studentId}_${aoi}`]: msg }));
      return;
    }

    setMarkErrors((p) => {
      const copy = { ...(p || {}) };
      delete copy[`${studentId}_${aoi}`];
      return copy;
    });

    setStudentMarks((p) => ({ ...(p || {}), [studentId]: { ...(p?.[studentId] || {}), [aoi]: num } }));
  };

  // ----------------------------
  // Save marks (respects AOI columns or A-Level MID/EOT)
  // ----------------------------
  const handleSaveMarks = async ({ confirmedMissing = false } = {}) => {
    resetIdleTimer();
    if (!selectedAssignment) return;
    const token = localStorage.getItem("teacherToken");
    if (!token) return;

    try {
      setShowMarksSavedModal(false);
      const payload = [];
      const clearMarks = [];
      const errors = {};
      const isAlevel = selectedAssignment?.isAlevel === true;
      const columns = getMarkColumns(isAlevel, marksTerm, marksYear);
      const autoMissedCells = new Set();

      {
        const confirmableColumns = isAlevel
          ? columns.filter((column) => column === "MID" || column === "EOT")
          : columns.filter((column) => column === "AOI1" || column === "AOI2" || column === "AOI3");

        const activeConfirmableColumns = confirmableColumns.filter((aoi) =>
          students.some((s) => {
            const currentScore = studentMarks[s.id]?.[aoi];
            const currentStatus = studentStatus[s.id]?.[aoi];
            const hadSavedValue = initialStudentMarks[s.id]?.[aoi] !== undefined;
            const hasScore = currentScore !== undefined && currentScore !== null && currentScore !== "" && currentScore !== "Missed";
            return hasScore || currentStatus === "Missed" || hadSavedValue;
          })
        );

        const missingByAoi = activeConfirmableColumns
          .map((aoi) => ({
            aoi,
            learners: students.filter((s) => {
              const score = studentMarks[s.id]?.[aoi];
              const status = studentStatus[s.id]?.[aoi];
              const isEmptyScore = score === undefined || score === null || score === "" || score === "Missed";
              return status !== "Missed" && isEmptyScore;
            }),
          }))
          .filter((entry) => entry.learners.length > 0);

        if (missingByAoi.length > 0 && !confirmedMissing) {
          setPendingMissedConfirmation(missingByAoi);
          setMarksError("");
          return;
        }

        if (missingByAoi.length > 0) {
          setPendingMissedConfirmation(null);
          setMarksError("");
          missingByAoi.forEach(({ aoi, learners }) => {
            learners.forEach((learner) => {
              autoMissedCells.add(`${learner.id}_${aoi}`);
            });
          });
        } else if (confirmedMissing) {
          setPendingMissedConfirmation(null);
        }
      }

      for (const s of students) {
        const marksByAoi = studentMarks[s.id] || {};
        const statusByAoi = studentStatus[s.id] || {};

        for (const aoi of columns) {
          const autoMissed = autoMissedCells.has(`${s.id}_${aoi}`);
          const score = autoMissed ? "Missed" : marksByAoi[aoi];
          const status = autoMissed ? "Missed" : statusByAoi[aoi];
          const initialValue = initialStudentMarks[s.id]?.[aoi];
          const hadSavedValue = initialValue !== undefined;
          const currentValue = comparableMarkValue(score, status);

          if (markValuesMatch(currentValue, initialValue)) {
            continue;
          }

          const scoreTouched = score !== undefined && score !== null && score !== "" && score !== "Missed";
          const statusTouched = status === "Missed";

          if (!scoreTouched && !statusTouched) {
            if (hadSavedValue) {
              clearMarks.push({ studentId: s.id, aoi });
            }
            continue;
          }

          if (status === "Missed") {
            payload.push({ studentId: s.id, aoi, score: "Missed" });
            continue;
          }

          if (!scoreTouched) {
            if (hadSavedValue) {
              clearMarks.push({ studentId: s.id, aoi });
            }
            continue;
          }

          const num = Number(score);
          const limits = getScoreConstraints(isAlevel, aoi);

          if (Number.isNaN(num) || num < limits.min || num > limits.max) {
            errors[`${s.id}_${aoi}`] =
              aoi === "EXAM80"
                ? "Score must be between 0 and 80"
                : isAlevel
                ? "Score must be between 0 and 100"
                : "Score must be between 0.9 and 3.0";
            continue;
          }

          payload.push({ studentId: s.id, aoi, score: num });
        }
      }

      if (Object.keys(errors).length > 0) {
        setMarkErrors(errors);
        setMarksError("Please fix highlighted AOI scores.");
        return;
      }

      if (payload.length === 0 && clearMarks.length === 0) {
        setMarksError("No changes to save.");
        return;
      }

      setMarkErrors({});
      const saveSummary = {
        assignmentLabel: getAssignmentDisplayLabel(selectedAssignment),
        term: marksTerm,
        year: marksYear,
        savedColumns: Array.from(new Set([...payload.map((item) => item.aoi), ...clearMarks.map((item) => item.aoi)])).map(formatColumnLabel),
        updatedLearners: new Set([
          ...payload.map((item) => item.studentId),
          ...clearMarks.map((item) => item.studentId),
        ]).size,
        missedRecorded: payload.filter((item) => item.score === "Missed").length,
        savedEntries: payload.length,
        clearedEntries: clearMarks.length,
        savedAt: new Date().toISOString(),
      };

      setMarksError("");
      setMarksSaving(true);

      const isCombinedSubIct = isAlevel && selectedAssignment.isCombinedSubIct === true;
      const isCombinedOLevelOptional =
        !isAlevel && selectedAssignment.isCombinedOLevelOptional === true;
      const endpoint = isCombinedOLevelOptional
        ? "/api/teachers/combined-optional/marks"
        : isCombinedSubIct
        ? "/api/alevel/teachers/alevel-combined-sub-ict/marks"
        : isAlevel
        ? "/api/alevel/teachers/alevel-marks"
        : "/api/teachers/marks";
      const payloadBody = isCombinedOLevelOptional
        ? {
            assignmentIds: selectedAssignment.assignmentIds,
            year: Number(marksYear),
            term: marksTerm,
            marks: payload,
            clearMarks,
          }
        : isCombinedSubIct
        ? {
            assignmentIds: selectedAssignment.assignmentIds,
            year: Number(marksYear),
            term: marksTerm,
            examType,
            marks: payload,
            clearMarks,
          }
        : isAlevel
        ? { assignmentId: selectedAssignment.id, year: Number(marksYear), term: marksTerm, examType, marks: payload, clearMarks }
        : { assignmentId: selectedAssignment.id, year: Number(marksYear), term: marksTerm, marks: payload, clearMarks };

      let res;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          res = await fetchWithTeacherAuth(`${API_BASE}${endpoint}`, {
            method: "POST",
            cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payloadBody),
          });
        } catch (error) {
          if (attempt === 0 && !error?.status) {
            await new Promise((resolve) => window.setTimeout(resolve, 700));
            continue;
          }
          throw error;
        }

        if (attempt === 0 && [502, 503, 504].includes(res.status)) {
          await new Promise((resolve) => window.setTimeout(resolve, 700));
          continue;
        }
        break;
      }

      if (!res?.ok) {
        let errorMessage = "Failed to save marks";
        try {
          const err = await res.json();
          errorMessage = err?.message || errorMessage;
        } catch {
          const rawText = await res.text().catch(() => "");
          if (rawText) {
            errorMessage = rawText.startsWith("<!DOCTYPE")
              ? "Server returned an unexpected response while saving marks."
              : rawText;
          }
        }
        throw new Error(errorMessage);
      }

      const savedMarksByStudent = new Map();
      payload.forEach((entry) => {
        if (!savedMarksByStudent.has(entry.studentId)) {
          savedMarksByStudent.set(entry.studentId, {});
        }
        savedMarksByStudent.get(entry.studentId)[entry.aoi] = entry.score;
      });
      const clearedMarksByStudent = new Map();
      clearMarks.forEach((entry) => {
        if (!clearedMarksByStudent.has(entry.studentId)) {
          clearedMarksByStudent.set(entry.studentId, new Set());
        }
        clearedMarksByStudent.get(entry.studentId).add(entry.aoi);
      });
      const applyCommittedMarks = (previous) => {
        const next = Object.fromEntries(
          Object.entries(previous || {}).map(([studentId, marksByColumn]) => [
            studentId,
            { ...(marksByColumn || {}) },
          ])
        );
        students.forEach((student) => {
          next[student.id] = { ...(next[student.id] || {}) };
          clearedMarksByStudent.get(student.id)?.forEach((aoi) => {
            delete next[student.id][aoi];
          });
          Object.entries(savedMarksByStudent.get(student.id) || {}).forEach(([aoi, score]) => {
            next[student.id][aoi] = score;
          });
        });
        return next;
      };

      setStudentMarks(applyCommittedMarks);
      setInitialStudentMarks(applyCommittedMarks);
      setStudentStatus((previous) => {
        const next = Object.fromEntries(
          Object.entries(previous || {}).map(([studentId, statusByColumn]) => [
            studentId,
            { ...(statusByColumn || {}) },
          ])
        );
        payload.forEach((entry) => {
          next[entry.studentId] = { ...(next[entry.studentId] || {}) };
          next[entry.studentId][entry.aoi] = entry.score === "Missed" ? "Missed" : "Present";
        });
        clearMarks.forEach((entry) => {
          next[entry.studentId] = { ...(next[entry.studentId] || {}) };
          next[entry.studentId][entry.aoi] = "Present";
        });
        return next;
      });
      setMarksSavedSummary(saveSummary);
      setRecentActivity((previous) => ({
        ...previous,
        save: saveSummary,
      }));
      setShowMarksSavedModal(true);
      loadAssignmentStatuses();
    } catch (err) {
      console.error("Save marks error:", err);
      setMarksError(err.message);
    } finally {
      setMarksSaving(false);
    }
  };

  // ----------------------------
  // PDF export (dynamic columns)
  // ----------------------------
  const handleDownloadPDF = async () => {
    if (!selectedAssignment || students.length === 0) {
      alert("Select a class and load learners first.");
      return;
    }

    const { jsPDF, autoTable } = await loadPdfTools();
    const doc = new jsPDF("p", "mm", "a4");
    const img = new Image();
    img.src = badge;

    const renderPdf = () => {
      const generatedAt = new Date();
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const assignmentLabel = getAssignmentDisplayLabel(selectedAssignment);
      const showsCombinedStreams =
        selectedAssignment.isCombinedSubIct === true ||
        selectedAssignment.isCombinedOLevelOptional === true;
      const columns = getMarkColumns(selectedAssignment?.isAlevel === true, marksTerm, marksYear);
      const hasExam80 = !selectedAssignment?.isAlevel && marksTerm === "Term 3";
      const pdfAoiColumns = hasExam80 ? columns.filter((c) => c !== "EXAM80") : columns;
      const pdfAverageColumns = selectedAssignment?.isAlevel ? ["MID", "EOT"] : pdfAoiColumns;
      const scoreColumns = [...pdfAoiColumns, ...(hasExam80 ? ["EXAM80"] : [])];
      const head = [
        "#",
        "Learner",
        ...(showsCombinedStreams ? ["Stream"] : []),
        "Gender",
        ...pdfAoiColumns.map(formatColumnLabel),
        ...(hasExam80 ? [formatColumnLabel("EXAM80")] : []),
        "Avg",
      ];
      const metadataCards = [
        {
          label: "Assignment",
          value: assignmentLabel,
        },
        {
          label: "Class / Stream",
          value: `${selectedAssignment.class_level} • ${selectedAssignment.stream}`,
        },
        {
          label: "Session",
          value: `${marksTerm} • ${marksYear}`,
        },
        {
          label: "Teacher / Learners",
          value: `${teacher?.name || "Teacher"} • ${students.length}`,
        },
      ];

      const missedCount = students.reduce((count, learner) => {
        return count + scoreColumns.filter((column) => studentMarks[learner.id]?.[column] === "Missed").length;
      }, 0);

      const tableBody = students.map((s, i) => {
        const m = studentMarks[s.id] || {};
        const cells = pdfAoiColumns.map((c) => {
          const v = m[c];
          return v === undefined || v === null || v === "" ? "" : v === "Missed" ? "Missed" : String(v);
        });
        const exam80 = hasExam80 ? m.EXAM80 : undefined;
        const exam80Cell = exam80 === undefined || exam80 === null || exam80 === "" ? "" : exam80 === "Missed" ? "Missed" : String(exam80);
        const numeric = pdfAverageColumns
          .map((c) => {
            const v = m[c];
            if (v === null || v === undefined || v === "" || v === "Missed") return null;
            if (typeof v === "number") return Number.isFinite(v) ? v : null;
            const parsed = Number(v);
            return Number.isFinite(parsed) ? parsed : null;
          })
          .filter((v) => v !== null);
        const avg = numeric.length ? (numeric.reduce((a, b) => a + b, 0) / numeric.length).toFixed(2) : "";
        return [
          i + 1,
          s.name,
          ...(showsCombinedStreams ? [String(s.stream || "").replace(/^S[56]\s+/i, "")] : []),
          s.gender,
          ...cells,
          ...(hasExam80 ? [exam80Cell] : []),
          avg,
        ];
      });

      doc.setDrawColor(31, 41, 55);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(12, 10, pageWidth - 24, 28, 4, 4, "FD");

      if (img.complete && img.naturalWidth > 0) {
        doc.addImage(img, "PNG", 16, 13, 16, 16);
      }

      doc.setFont("helvetica", "bold");
      doc.setTextColor(15, 23, 42);
      doc.setFontSize(15);
      doc.text("St. Phillips Equatorial Secondary School", pageWidth / 2, 18, { align: "center" });

      doc.setFont("helvetica", "normal");
      doc.setTextColor(71, 85, 105);
      doc.setFontSize(9.5);
      doc.text("Score Marksheet", pageWidth / 2, 23.5, { align: "center" });
      doc.text(`${assignmentLabel} • ${selectedAssignment.class_level} ${selectedAssignment.stream}`, pageWidth / 2, 28.5, { align: "center" });
      doc.text(`${marksTerm} ${marksYear}`, pageWidth / 2, 33, { align: "center" });

      const cardGap = 4;
      const cardWidth = (pageWidth - 28 - cardGap) / 2;
      const cardHeight = 16;
      metadataCards.forEach((card, index) => {
        const column = index % 2;
        const row = Math.floor(index / 2);
        const x = 14 + column * (cardWidth + cardGap);
        const y = 42 + row * (cardHeight + 4);

        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(x, y, cardWidth, cardHeight, 3, 3, "FD");

        doc.setFont("helvetica", "bold");
        doc.setTextColor(2, 132, 199);
        doc.setFontSize(8);
        doc.text(card.label.toUpperCase(), x + 3, y + 5);

        doc.setFont("helvetica", "normal");
        doc.setTextColor(15, 23, 42);
        doc.setFontSize(9.2);
        doc.text(String(card.value || "—"), x + 3, y + 11.2, {
          maxWidth: cardWidth - 6,
        });
      });

      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, 82, pageWidth - 28, 10, 3, 3, "FD");
      doc.setFont("helvetica", "bold");
      doc.setTextColor(15, 23, 42);
      doc.setFontSize(8.8);
      doc.text(`MARKS CAPTURED: ${scoreColumns.map(formatColumnLabel).join(" • ") || "—"}`, 18, 88.2);
      doc.text(`MISSED ENTRIES: ${missedCount}`, pageWidth - 18, 88.2, { align: "right" });

      autoTable(doc, {
        startY: 96,
        head: [head],
        body: tableBody,
        theme: "grid",
        margin: { left: 14, right: 14, top: 24, bottom: 18 },
        styles: {
          font: "helvetica",
          fontSize: 8.8,
          cellPadding: 3.1,
          valign: "middle",
          textColor: [15, 23, 42],
          lineColor: [203, 213, 225],
          lineWidth: 0.2,
        },
        headStyles: {
          fillColor: [226, 232, 240],
          textColor: [15, 23, 42],
          fontStyle: "bold",
          lineColor: [203, 213, 225],
          lineWidth: 0.25,
        },
        bodyStyles: {
          fillColor: [255, 255, 255],
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        columnStyles: showsCombinedStreams
          ? {
              0: { cellWidth: 10, halign: "center" },
              1: { cellWidth: 52 },
              2: { cellWidth: 24, halign: "center" },
              3: { cellWidth: 18, halign: "center" },
            }
          : {
              0: { cellWidth: 12, halign: "center" },
              1: { cellWidth: 66 },
              2: { cellWidth: 20, halign: "center" },
            },
        didParseCell: (data) => {
          const value = String(data.cell.raw ?? "").trim();
          if (data.section === "body" && value === "Missed") {
            data.cell.styles.fillColor = [254, 242, 242];
            data.cell.styles.textColor = [153, 27, 27];
            data.cell.styles.fontStyle = "bold";
          }
        },
        didDrawPage: (data) => {
          const pageNumber = data.pageNumber;
          if (pageNumber > 1) {
            doc.setDrawColor(203, 213, 225);
            doc.line(14, 12, pageWidth - 14, 12);
            doc.setFont("helvetica", "bold");
            doc.setFontSize(9);
            doc.setTextColor(15, 23, 42);
            doc.text(assignmentLabel, 14, 18);
            doc.setFont("helvetica", "normal");
            doc.setTextColor(71, 85, 105);
            doc.text(`${marksTerm} ${marksYear}`, pageWidth - 14, 18, { align: "right" });
          }

          doc.setDrawColor(203, 213, 225);
          doc.line(14, pageHeight - 14, pageWidth - 14, pageHeight - 14);
          doc.setFont("helvetica", "normal");
          doc.setFontSize(8);
          doc.setTextColor(100);
          doc.text(`Generated from SPESS ARK • Submitted by ${teacher?.name || "Teacher"} • ${formatDateTime(generatedAt)}`, 14, pageHeight - 8.5);
          doc.text(`Page ${doc.internal.getNumberOfPages()}`, pageWidth - 14, pageHeight - 8.5, { align: "right" });
        },
      });

      setRecentActivity((previous) => ({
        ...previous,
        pdf: {
          assignmentLabel,
          term: marksTerm,
          year: marksYear,
          generatedAt: generatedAt.toISOString(),
        },
      }));
      window.open(doc.output("bloburl"), "_blank");
    };

    img.onload = renderPdf;
    img.onerror = renderPdf;
  };

  // ----------------------------
  // Compute dynamic columns for render
  // ----------------------------
  const renderColumns = getMarkColumns(selectedAssignment?.isAlevel === true, marksTerm, marksYear);
  const hasExam80Column = !selectedAssignment?.isAlevel && marksTerm === "Term 3";
  const renderAoiColumns = hasExam80Column ? renderColumns.filter((c) => c !== "EXAM80") : renderColumns;
  const averageColumns = selectedAssignment?.isAlevel ? ["MID", "EOT"] : renderAoiColumns;
  // Keep O-Level table spacing stable across Term 1/2/3 (including Term 3 /80 mode).
  const effectiveColumnCount = selectedAssignment?.isAlevel ? 2 : 4;
  const learnersTableMinWidth = Math.max(1100, 320 + effectiveColumnCount * 190);
  const learnerColWidth = 230;
  const genderColWidth = 100;
  const scoreEntryColWidth = 240;
  const averageColWidth = 110;
  const desktopScoreColumnCount = renderAoiColumns.length + (hasExam80Column ? 1 : 0);
  const desktopLearnersTableWidth = Math.max(
    learnersTableMinWidth,
    learnerColWidth + genderColWidth + desktopScoreColumnCount * scoreEntryColWidth + averageColWidth
  );
  const desktopScoreColumnStyle = isMobileTable
    ? undefined
    : {
        width: `${scoreEntryColWidth}px`,
        minWidth: `${scoreEntryColWidth}px`,
        maxWidth: `${scoreEntryColWidth}px`,
      };
  const desktopAverageColumnStyle = isMobileTable
    ? undefined
    : {
        width: `${averageColWidth}px`,
        minWidth: `${averageColWidth}px`,
        maxWidth: `${averageColWidth}px`,
      };
  const learnerTableColumnCount = 2 + renderAoiColumns.length + 1 + (hasExam80Column ? 1 : 0);
  const currentCalendarYear = calendarSyncClock.getFullYear();
  const calendarMarksContext = getCalendarMarksContext(schoolCalendar, calendarSyncClock);
  const schoolCalendarBadge = calendarMarksContext.badge;
  const calendarDrivenMarksTerm = calendarMarksContext.term || "";
  const calendarDrivenMarksYear = calendarMarksContext.year || currentCalendarYear;
  const calendarMarksDisplayLabel = calendarMarksContext.displayLabel || "Calendar Awaiting Update";
  const calendarMarksPillLabel = marksCalendarSync
    ? calendarMarksContext.canDriveMarksTerm
      ? `Calendar synced: ${calendarMarksDisplayLabel} · ${calendarDrivenMarksYear}`
      : `Calendar synced: ${calendarMarksDisplayLabel} · keeping ${marksTerm} · ${calendarDrivenMarksYear}`
    : `Manual term · Calendar says ${calendarMarksDisplayLabel} · ${calendarDrivenMarksYear}`;
  const countdownTone =
    typeof schoolCalendarBadge.daysRemaining === "number"
      ? schoolCalendarBadge.daysRemaining > 30
        ? {
            border: "1px solid rgba(34, 197, 94, 0.24)",
            background: "rgba(34, 197, 94, 0.12)",
            color: "#dcfce7",
          }
        : schoolCalendarBadge.daysRemaining > 10
        ? {
            border: "1px solid rgba(245, 158, 11, 0.24)",
            background: "rgba(245, 158, 11, 0.12)",
            color: "#fef3c7",
          }
        : {
            border: "1px solid rgba(239, 68, 68, 0.24)",
            background: "rgba(239, 68, 68, 0.12)",
            color: "#fecaca",
          }
      : {
          border: "1px solid rgba(148, 163, 184, 0.24)",
          background: "rgba(148, 163, 184, 0.1)",
          color: "#e2e8f0",
        };
  const allAssignableColumns = [...renderAoiColumns, ...(hasExam80Column ? ["EXAM80"] : [])];
  const saveButtonDisabled =
    Object.keys(markErrors).length > 0 ||
    marksSaving;
  const activeFocusColumn = allAssignableColumns.includes(focusedColumn) ? focusedColumn : allAssignableColumns[0] || null;
  const filteredAssignments = assignments.filter((assignment) => matchesAssignmentSearch(assignment, assignmentSearch));
  const filteredALevelAssignments = aLevelAssignments.filter((assignment) => matchesAssignmentSearch(assignment, assignmentSearch));
  const totalAssignmentsCount = assignments.length + aLevelAssignments.length;
  const visibleAssignmentsCount = filteredAssignments.length + filteredALevelAssignments.length;
  const selectedAssignmentRowKey = selectedAssignment
    ? `${selectedAssignment.isAlevel ? "al" : "ol"}-${selectedAssignment.id}`
    : "";
  const normalizedLearnerSearch = learnerSearch.trim().toLowerCase();
  const visibleStudents = normalizedLearnerSearch
    ? students.filter((student) =>
        [
          student?.name,
          student?.gender,
          student?.stream,
          student?.id,
          student?.admission_no,
          student?.registration_number,
        ]
          .filter((value) => value !== undefined && value !== null)
          .join(" ")
          .toLowerCase()
          .includes(normalizedLearnerSearch)
      )
    : students;
  const learnerSearchActive = normalizedLearnerSearch.length > 0;
  const focusSummary = activeFocusColumn
    ? students.reduce(
        (summary, learner) => {
          const status = studentStatus[learner.id]?.[activeFocusColumn] ?? "Present";
          const score = studentMarks[learner.id]?.[activeFocusColumn];
          const hasScore = score !== undefined && score !== null && score !== "" && score !== "Missed";

          if (status === "Missed") {
            summary.missed += 1;
          } else if (hasScore) {
            summary.filled += 1;
          } else {
            summary.blank += 1;
          }

          return summary;
        },
        { filled: 0, missed: 0, blank: 0 }
      )
    : { filled: 0, missed: 0, blank: 0 };
  const quickEntryLearner = students[quickEntryIndex] || null;
  const quickEntryColumn = activeFocusColumn;
  const quickEntryStatus = quickEntryLearner
    ? studentStatus[quickEntryLearner.id]?.[quickEntryColumn] ?? "Present"
    : "Present";
  const quickEntryValue = quickEntryLearner
    ? studentMarks[quickEntryLearner.id]?.[quickEntryColumn]
    : "";
  const quickEntryErrorKey = quickEntryLearner && quickEntryColumn ? `${quickEntryLearner.id}_${quickEntryColumn}` : "";
  const quickEntryError = quickEntryErrorKey ? markErrors[quickEntryErrorKey] : "";
  const quickEntryLimits = getScoreConstraints(selectedAssignment?.isAlevel === true, quickEntryColumn);
  const quickEntryProgressText = quickEntryLearner ? `${quickEntryIndex + 1} of ${students.length}` : "0 of 0";
  const findNextBlankLearnerIndex = (startIndex, column) => {
    if (!students.length || !column) return -1;
    for (let step = 1; step <= students.length; step += 1) {
      const index = (startIndex + step) % students.length;
      const learner = students[index];
      const status = studentStatus[learner.id]?.[column] ?? "Present";
      const score = studentMarks[learner.id]?.[column];
      const hasScore = score !== undefined && score !== null && score !== "" && score !== "Missed";
      if (status !== "Missed" && !hasScore) {
        return index;
      }
    }
    return -1;
  };
  const nextBlankQuickEntryIndex = quickEntryColumn
    ? findNextBlankLearnerIndex(quickEntryIndex, quickEntryColumn)
    : -1;
  const settingsLabelStyle = {
    color: "#334155",
    fontWeight: 800,
  };
  const settingsInputStyle = {
    background: "#ffffff",
    border: "1px solid rgba(148, 163, 184, 0.5)",
    color: "#0f172a",
    boxShadow: "inset 0 1px 2px rgba(15, 23, 42, 0.05)",
    padding: "0.62rem 0.8rem",
  };
  const settingsDisabledInputStyle = {
    ...settingsInputStyle,
    background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)",
    color: "#475569",
  };
  const settingsCancelButtonStyle = {
    borderRadius: "999px",
    border: "1px solid rgba(148, 163, 184, 0.45)",
    background: "#ffffff",
    color: "#0f172a",
    fontWeight: 800,
    padding: "0.65rem 1rem",
    cursor: "pointer",
    boxShadow: "0 10px 22px rgba(15, 23, 42, 0.06)",
  };
  const settingsSuccessNoticeStyle = {
    background: "linear-gradient(135deg, rgba(220, 252, 231, 0.98), rgba(240, 253, 244, 0.96))",
    border: "1px solid rgba(34, 197, 94, 0.18)",
    color: "#166534",
    boxShadow: "0 12px 24px rgba(34, 197, 94, 0.08)",
    fontWeight: 700,
  };
  const topPillButtonBase = {
    borderRadius: "999px",
    padding: "0.72rem 1.05rem",
    fontWeight: 800,
    fontSize: "0.76rem",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    cursor: "pointer",
    boxShadow: "0 14px 30px rgba(2, 6, 23, 0.22)",
    backdropFilter: "blur(10px)",
    display: "inline-flex",
    alignItems: "center",
    gap: "0.55rem",
    flexShrink: 0,
    whiteSpace: "nowrap",
  };
  const topPillBadgeBase = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "28px",
    height: "28px",
    borderRadius: "999px",
    fontSize: "0.64rem",
    fontWeight: 900,
    letterSpacing: "0.08em",
  };

  const selectTeacherAssignment = (assignment, isAlevel = false) => {
    const derivedClass = isAlevel
      ? assignment.class_level || assignment.stream?.split(" ")[0] || "A-Level"
      : assignment.class_level;
    const selected = { ...assignment, class_level: derivedClass, isAlevel };

    setStudents([]);
    setStudentMarks({});
    setInitialStudentMarks({});
    setStudentStatus({});
    setSelectedAssignment(selected);
    setMarksSavedSummary(null);
    setRecentActivity((previous) => ({
      ...previous,
      assignment: {
        assignmentLabel: getAssignmentDisplayLabel(selected),
        stream: selected.stream,
        classLevel: selected.class_level,
        level: isAlevel ? "A-Level" : "O-Level",
        openedAt: new Date().toISOString(),
      },
    }));
  };

  const renderMobileTableScoreField = (student, column) => {
    const status = studentStatus[student.id]?.[column] ?? "Present";
    const value = studentMarks[student.id]?.[column];
    const errorKey = `${student.id}_${column}`;
    const limits = getScoreConstraints(selectedAssignment?.isAlevel === true, column);
    const isFocused = activeFocusColumn === column;

    return (
      <div
        key={column}
        className={`teacher-mobile-score-field${isFocused ? " is-focused" : ""}${status === "Missed" ? " is-missed" : ""}`}
      >
        <button
          type="button"
          className="teacher-mobile-score-column"
          aria-pressed={isFocused}
          onClick={() => setFocusedColumn(column)}
        >
          {formatColumnLabel(column)}
          {isFocused && <span>Focus</span>}
        </button>
        <div
          className="teacher-mobile-score-status-toggle"
          role="group"
          aria-label={`${student.name} ${formatColumnLabel(column)} attendance status`}
        >
          {[
            { value: "Present", label: "Present" },
            { value: "Missed", label: "Missed" },
          ].map((option) => (
            <button
              key={option.value}
              type="button"
              className={`teacher-mobile-score-status-button${status === option.value ? " is-active" : ""}${option.value === "Missed" ? " is-missed" : ""}`}
              aria-pressed={status === option.value}
              onClick={() => {
                setFocusedColumn(column);
                setAOIStatus(student.id, column, option.value);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
        <input
          className={`teacher-mobile-score-input${markErrors[errorKey] ? " is-invalid" : ""}`}
          type="number"
          min={limits.min}
          max={limits.max}
          step={limits.step}
          disabled={status === "Missed"}
          value={value === undefined || value === null || value === "Missed" ? "" : value}
          onFocus={() => setFocusedColumn(column)}
          onChange={(e) => setAOIScore(student.id, column, e.target.value)}
          aria-label={`${student.name} ${formatColumnLabel(column)} score`}
          placeholder="Score"
        />
        {markErrors[errorKey] && <div className="teacher-mobile-score-error">{markErrors[errorKey]}</div>}
      </div>
    );
  };

  useEffect(() => {
    if (!selectedAssignment) {
      setFocusedColumn(null);
      return;
    }

    if (!allAssignableColumns.length) {
      setFocusedColumn(null);
      return;
    }

    if (!focusedColumn || !allAssignableColumns.includes(focusedColumn)) {
      setFocusedColumn(allAssignableColumns[0]);
    }
  }, [selectedAssignment?.id, focusedColumn, marksTerm, allAssignableColumns]);

  useEffect(() => {
    setQuickEntryIndex(0);
  }, [selectedAssignment?.id, marksTerm, marksYear]);

  useEffect(() => {
    if (!students.length) {
      setQuickEntryIndex(0);
      return;
    }
    setQuickEntryIndex((previous) => Math.min(previous, students.length - 1));
  }, [students.length]);

  // ============================
  // RENDER
  // ============================
  if (maintenance?.enabled) {
    return <ArkMaintenancePage maintenance={maintenance} onBack={() => navigate("/")} />;
  }

  return (
    <div className="admin-root teacher-root">
      <TeacherConnectionState
        issue={connectionIssue}
        retrying={connectionRetrying}
        onRetry={() => retryTeacherConnection()}
      />
      <TeacherLoginNotice apiBase={API_BASE} request={fetchWithTeacherAuth} />
      {isPortrait && isMobileTable && (
        <div className="teacher-mobile-orientation-note">
          Quick Entry is optimized for portrait mode.
        </div>
      )}
      <header
        className="teacher-hero-header"
        style={{
          position: "relative",
          height: "auto", // Changed to auto to accommodate wrapping on mobile
          minHeight: "220px",
          backgroundImage: "url(/weasel.jpg)",
          backgroundSize: "cover",
          backgroundPosition: "center",
          overflow: "hidden",
        }}
      >
        {/* Overlay */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "linear-gradient(to bottom, rgba(0,0,0,0.4), rgba(15,23,42,1))",
          }}
        />

        {/* Content */}
        <div
          className="teacher-hero-content"
          style={{
            position: "relative",
            zIndex: 2,
            padding: "1.5rem 1.5rem", // Slightly tighter for mobile
            display: "flex",
            flexDirection: "column",
            gap: "2rem",
          }}
        >
    {/* Top Bar */}
    <div
      className="teacher-hero-topbar"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap", // Allows buttons to drop down on tiny screens
        gap: "1rem"
      }}
    >
      {/* Left Brand */}
      <div className="brand">
        <span className="brand-dot" />
        <span className="brand-text">SPESS’S ARK</span>
        <span className="brand-tag">Teacher</span>
      </div>

      {/* Right Buttons (The Pill Container) */}
      <div
        className="teacher-hero-actions"
        style={{
          display: "flex",
          gap: "0.6rem",
          alignItems: "center",
          flexWrap: "wrap",
          justifyContent: isMobileTable ? "flex-start" : "flex-end",
          width: isMobileTable ? "100%" : "auto",
          maxWidth: "100%",
        }}
      >
        <button
          className="teacher-settings-button"
          onClick={() => {
            setSettingsNotice("");
            setPasswordError("");
            setNameError("");
            setEmailError("");
            setNameForm({ next: teacher?.name || "" });
            setSettingsTab("password");
            setShowChangePassword(true);
          }}
          style={{
            ...topPillButtonBase,
            border: "1px solid rgba(125, 211, 252, 0.34)",
            background: "linear-gradient(135deg, rgba(255,255,255,0.14), rgba(56,189,248,0.14))",
            color: "#e0f2fe",
          }}
        >
          <span
            style={{
              ...topPillBadgeBase,
              background: "rgba(15, 23, 42, 0.38)",
              color: "#7dd3fc",
            }}
          >
            ACC
          </span>
          <span>Settings</span>
        </button>

        <button
          type="button"
          className="teacher-help-button"
          onClick={() => setShowHelpModal(true)}
          style={{
            ...topPillButtonBase,
            border: "1px solid rgba(245, 158, 11, 0.34)",
            background: "linear-gradient(135deg, rgba(255,255,255,0.14), rgba(245,158,11,0.14))",
            color: "#fef3c7",
          }}
        >
          <span
            style={{
              ...topPillBadgeBase,
              background: "rgba(15, 23, 42, 0.38)",
              color: "#fbbf24",
            }}
          >
            HLP
          </span>
          <span>Help</span>
        </button>

        <button className="nav-logout teacher-logout-button" onClick={handleLogout} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
          Logout
        </button>
      </div>
    </div>

    {/* Hero Text */}
    <div style={{ marginTop: "auto" }}>
      <h1 className="teacher-hero-heading" style={{ fontSize: "1.8rem", fontWeight: "900", marginBottom: "0.4rem", color: "#fff" }}>
        Teacher Dashboard
      </h1>
      <p className="teacher-hero-subtitle" style={{ color: "#94a3b8", maxWidth: "500px", fontSize: "0.9rem", lineHeight: "1.5" }}>
        Manage marks and learners with precision.
      </p>
    </div>
  </div>
</header>

      <main className="admin-main teacher-main" style={{ paddingBottom: selectedAssignment && isMobileTable ? "7.5rem" : undefined }}>
        <section
          className="teacher-calendar-context"
          style={{
            marginBottom: "1rem",
            padding: "0.9rem 1rem",
            borderRadius: "20px",
            border: "1px solid rgba(56, 189, 248, 0.18)",
            background: "linear-gradient(135deg, rgba(15, 23, 42, 0.78), rgba(2, 6, 23, 0.86))",
            boxShadow: "0 16px 34px rgba(2, 6, 23, 0.22)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.8rem",
            flexWrap: "wrap",
          }}
        >
          <div>
            <div style={{ color: "#7dd3fc", fontSize: "0.72rem", letterSpacing: "0.12em", textTransform: "uppercase", fontWeight: 800 }}>
              St. Phillips Equatorial Secondary School
            </div>
            <div style={{ marginTop: "0.2rem", color: "#f8fafc", fontWeight: 800, fontSize: "1rem" }}>
              Teacher Workspace
            </div>
          </div>

          <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "center" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0.34rem 0.8rem",
                borderRadius: "999px",
                border: "1px solid rgba(148, 163, 184, 0.22)",
                background: "rgba(255,255,255,0.04)",
                color: "#cbd5e1",
                fontSize: "0.72rem",
                fontWeight: 800,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
              }}
            >
              Academic Year {schoolCalendarBadge.academicYear || (selectedAssignment ? marksYear : currentCalendarYear)}
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0.34rem 0.8rem",
                borderRadius: "999px",
                border: "1px solid rgba(148, 163, 184, 0.22)",
                background: "rgba(255,255,255,0.04)",
                color: "#cbd5e1",
                fontSize: "0.72rem",
                fontWeight: 800,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
              }}
            >
              {schoolCalendarBadge.termLabel}
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0.34rem 0.8rem",
                borderRadius: "999px",
                border: schoolCalendarBadge.status === "In Session"
                  ? "1px solid rgba(16, 185, 129, 0.24)"
                  : "1px solid rgba(245, 158, 11, 0.24)",
                background: schoolCalendarBadge.status === "In Session"
                  ? "rgba(16, 185, 129, 0.1)"
                  : "rgba(245, 158, 11, 0.12)",
                color: schoolCalendarBadge.status === "In Session" ? "#d1fae5" : "#fef3c7",
                fontSize: "0.72rem",
                fontWeight: 800,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
              }}
            >
              {schoolCalendarBadge.status}
            </span>
            {schoolCalendarBadge.countdownLabel ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: "0.34rem 0.8rem",
                  borderRadius: "999px",
                  fontSize: "0.72rem",
                  fontWeight: 800,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  ...countdownTone,
                }}
              >
                {schoolCalendarBadge.countdownLabel}
              </span>
            ) : null}
          </div>
        </section>

        <section className="admin-heading">
          {teacher && <h2>👋 Hello Teacher {teacher.name}</h2>}
        </section>

        <section className="teacher-mobile-assignment-hub">
          <div className="teacher-mobile-assignment-head">
            <div>
              <span className="teacher-mobile-eyebrow">Marks work queue</span>
              <h2>Choose an assignment</h2>
              <p>Open a class, then enter marks learner by learner.</p>
            </div>
            <span className="teacher-mobile-assignment-count">{totalAssignmentsCount}</span>
          </div>

          <label className="teacher-mobile-search-field">
            <span>Find class, stream, subject or paper</span>
            <input
              type="search"
              value={assignmentSearch}
              onChange={(e) => setAssignmentSearch(e.target.value)}
              placeholder="Search assignments"
              aria-label="Search assignments"
            />
          </label>

          <div className="teacher-mobile-assignment-summary">
            <span>{visibleAssignmentsCount} shown</span>
            {assignmentStatusesLoading && <span>Syncing statuses…</span>}
          </div>

          <div className="teacher-mobile-assignment-list">
            {[
              ...filteredAssignments.map((assignment) => ({
                ...assignment,
                isAlevel: false,
                mobileKey: `ol-${assignment.id}`,
                levelLabel: "O-Level",
                paperLabel: "Single",
              })),
              ...filteredALevelAssignments.map((assignment) => ({
                ...assignment,
                class_level: assignment.class_level || assignment.stream?.split(" ")[0] || "A-Level",
                isAlevel: true,
                mobileKey: `al-${assignment.id}`,
                levelLabel: "A-Level",
                paperLabel: assignment.paper_label || "Single",
              })),
            ].map((assignment) => {
              const status = assignmentStatuses[assignment.mobileKey];
              const selected = selectedAssignmentRowKey === assignment.mobileKey;
              return (
                <button
                  key={assignment.mobileKey}
                  type="button"
                  className={`teacher-mobile-assignment ${selected ? "is-selected" : ""}`}
                  onClick={() => selectTeacherAssignment(assignment, assignment.isAlevel)}
                >
                  <span className={`teacher-mobile-assignment-level ${assignment.isAlevel ? "is-alevel" : ""}`}>
                    {assignment.levelLabel}
                  </span>
                  <span className="teacher-mobile-assignment-copy">
                    <strong>{getAssignmentDisplayLabel(assignment)}</strong>
                    <small>
                      {assignment.class_level} • {assignment.stream} • {assignment.paperLabel}
                    </small>
                  </span>
                  <span
                    className="teacher-mobile-assignment-status"
                    style={status?.tone || undefined}
                  >
                    {status?.label || "Ready"}
                  </span>
                  <span className="teacher-mobile-assignment-arrow" aria-hidden="true">›</span>
                </button>
              );
            })}
          </div>

          {visibleAssignmentsCount === 0 && (
            <div className="teacher-mobile-empty-state">No assignments match your search yet.</div>
          )}
        </section>

        <section
          className="teacher-overview-grid"
          style={{
            marginTop: "1rem",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: "1rem",
          }}
        >
          <div className="panel-card" style={{ background: "linear-gradient(180deg, rgba(15, 23, 42, 0.92), rgba(2, 6, 23, 0.92))" }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.45rem",
                padding: "0.34rem 0.78rem",
                borderRadius: "999px",
                border: "1px solid rgba(125, 211, 252, 0.22)",
                background: "rgba(56, 189, 248, 0.08)",
                color: "#7dd3fc",
                fontSize: "0.7rem",
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                fontWeight: 800,
                marginBottom: "0.9rem",
              }}
            >
              Teacher Profile
            </div>

            <div style={{ display: "grid", gap: "0.85rem" }}>
              <div>
                <div style={{ fontSize: "1.08rem", fontWeight: 900, color: "#f8fafc" }}>{teacher?.name || "Teacher"}</div>
                <div style={{ marginTop: "0.25rem", color: "#94a3b8", wordBreak: "break-word" }}>{teacher?.email || "—"}</div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
                  gap: "0.7rem",
                }}
              >
                {[
                  { label: "O-Level", value: assignments.length, tone: "#7dd3fc" },
                  { label: "A-Level", value: aLevelAssignments.length, tone: "#fbbf24" },
                  { label: "Total", value: totalAssignmentsCount, tone: "#86efac" },
                ].map((item) => (
                  <div
                    key={item.label}
                    style={{
                      borderRadius: "16px",
                      border: "1px solid rgba(148, 163, 184, 0.16)",
                      background: "rgba(255,255,255,0.04)",
                      padding: "0.9rem 0.95rem",
                    }}
                  >
                    <div style={{ color: item.tone, fontSize: "0.72rem", letterSpacing: "0.12em", textTransform: "uppercase", fontWeight: 800 }}>
                      {item.label}
                    </div>
                    <div style={{ marginTop: "0.35rem", fontSize: "1.25rem", fontWeight: 900, color: "#f8fafc" }}>{item.value}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="panel-card" style={{ background: "linear-gradient(180deg, rgba(17, 24, 39, 0.94), rgba(15, 23, 42, 0.92))" }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.45rem",
                padding: "0.34rem 0.78rem",
                borderRadius: "999px",
                border: "1px solid rgba(245, 158, 11, 0.22)",
                background: "rgba(245, 158, 11, 0.08)",
                color: "#fbbf24",
                fontSize: "0.7rem",
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                fontWeight: 800,
                marginBottom: "0.9rem",
              }}
            >
              Submission History
            </div>

            <div style={{ display: "grid", gap: "0.8rem" }}>
              {[
                {
                  label: "Last Assignment Opened",
                  primary: recentActivity.assignment?.assignmentLabel || "No assignment opened yet",
                  secondary: recentActivity.assignment?.openedAt
                    ? `${recentActivity.assignment.level} • ${recentActivity.assignment.classLevel} • ${formatDateTime(recentActivity.assignment.openedAt)}`
                    : "Select an assignment to start working.",
                },
                {
                  label: "Last Save",
                  primary: recentActivity.save?.assignmentLabel || "No marks saved yet",
                  secondary: recentActivity.save?.savedAt
                    ? `${recentActivity.save.savedColumns?.join(", ") || "No columns"} • ${formatDateTime(recentActivity.save.savedAt)}`
                    : "Your next successful save will show here.",
                },
                {
                  label: "Last PDF",
                  primary: recentActivity.pdf?.assignmentLabel || "No PDF generated yet",
                  secondary: recentActivity.pdf?.generatedAt
                    ? `${recentActivity.pdf.term}, ${recentActivity.pdf.year} • ${formatDateTime(recentActivity.pdf.generatedAt)}`
                    : "Generate a marks PDF to track it here.",
                },
              ].map((item) => (
                <div
                  key={item.label}
                  style={{
                    borderRadius: "16px",
                    border: "1px solid rgba(148, 163, 184, 0.16)",
                    background: "rgba(255,255,255,0.04)",
                    padding: "0.9rem 0.95rem",
                  }}
                >
                  <div style={{ color: "#94a3b8", fontSize: "0.72rem", letterSpacing: "0.12em", textTransform: "uppercase", fontWeight: 800 }}>
                    {item.label}
                  </div>
                  <div style={{ marginTop: "0.3rem", color: "#f8fafc", fontWeight: 800 }}>{item.primary}</div>
                  <div style={{ marginTop: "0.2rem", color: "#cbd5e1", lineHeight: 1.55, fontSize: "0.88rem" }}>{item.secondary}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ASSIGNMENTS */}
        <section className="panel teacher-assignments-panel" style={{ marginTop: "1rem" }}>
          <div className="panel-card">
            <div
              style={{
                display: "flex",
                gap: "0.8rem",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                marginBottom: "0.9rem",
              }}
            >
              <div>
                <h3 style={{ marginBottom: "0.3rem" }}>Assignments</h3>
                <div className="muted-text">
                  {assignmentSearch.trim()
                    ? `Showing ${visibleAssignmentsCount} of ${totalAssignmentsCount} assignments`
                    : `${totalAssignmentsCount} assignments ready for marks entry`}
                </div>
                {assignmentStatusesLoading && (
                  <div className="muted-text" style={{ marginTop: "0.3rem" }}>
                    Syncing assignment statuses…
                  </div>
                )}
              </div>

              <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="text"
                  value={assignmentSearch}
                  onChange={(e) => setAssignmentSearch(e.target.value)}
                  placeholder="Search class, stream, subject or paper"
                  style={{
                    minWidth: isMobileTable ? "100%" : "280px",
                    padding: "0.72rem 0.95rem",
                    borderRadius: "999px",
                    border: "1px solid rgba(148, 163, 184, 0.24)",
                    background: "rgba(15, 23, 42, 0.82)",
                    color: "#f8fafc",
                  }}
                />
                {assignmentSearch.trim() && (
                  <button className="ghost-btn" onClick={() => setAssignmentSearch("")}>
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div
              className="teachers-table-wrapper"
              style={{
                maxWidth: "100%",
                maxHeight: "42vh",
                overflowX: "auto",
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
              }}
            >
              <table className="teachers-table" style={{ minWidth: "680px" }}>
                <thead>
                  <tr>
                    <th>Level</th>
                    <th>Class</th>
                    <th>Stream</th>
                    <th>Subject</th>
                    <th>Paper</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAssignments.map((a) => (
                    <tr
                      key={`ol-${a.id}`}
                      style={{
                        cursor: "pointer",
                        background:
                          selectedAssignmentRowKey === `ol-${a.id}`
                            ? "linear-gradient(90deg, rgba(8, 47, 73, 0.92), rgba(14, 116, 144, 0.18))"
                            : undefined,
                        boxShadow:
                          selectedAssignmentRowKey === `ol-${a.id}`
                            ? "inset 4px 0 0 #38bdf8"
                            : undefined,
                      }}
                      onClick={() => {
                        const obj = { ...a, isAlevel: false };
                        setStudents([]);
                        setStudentMarks({});
                        setInitialStudentMarks({});
                        setStudentStatus({});
                        setSelectedAssignment(obj);
                        setMarksSavedSummary(null);
                        setRecentActivity((previous) => ({
                          ...previous,
                          assignment: {
                            assignmentLabel: getAssignmentDisplayLabel(obj),
                            stream: obj.stream,
                            classLevel: obj.class_level,
                            level: "O-Level",
                            openedAt: new Date().toISOString(),
                          },
                        }));
                      }}
                    >
                      <td>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: "0.28rem 0.7rem",
                            borderRadius: "999px",
                            fontSize: "0.72rem",
                            fontWeight: 800,
                            letterSpacing: "0.08em",
                            textTransform: "uppercase",
                            background: "rgba(56, 189, 248, 0.14)",
                            color: "#7dd3fc",
                            border: "1px solid rgba(56, 189, 248, 0.22)",
                          }}
                        >
                          O-Level
                        </span>
                      </td>
                      <td>{a.class_level}</td>
                      <td>{a.stream}</td>
                      <td>{a.subject}</td>
                      <td>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: "0.24rem 0.62rem",
                            borderRadius: "999px",
                            fontSize: "0.72rem",
                            fontWeight: 800,
                            color: "#cbd5e1",
                            border: "1px solid rgba(148, 163, 184, 0.2)",
                            background: "rgba(148, 163, 184, 0.08)",
                          }}
                        >
                          Single
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: "0.24rem 0.62rem",
                              borderRadius: "999px",
                              fontSize: "0.72rem",
                              fontWeight: 800,
                              ...(assignmentStatuses[`ol-${a.id}`]?.tone || {
                                color: "#cbd5e1",
                                border: "1px solid rgba(148, 163, 184, 0.2)",
                                background: "rgba(148, 163, 184, 0.08)",
                              }),
                            }}
                          >
                            {assignmentStatuses[`ol-${a.id}`]?.label || "Ready"}
                          </span>
                          {selectedAssignmentRowKey === `ol-${a.id}` && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                padding: "0.22rem 0.6rem",
                                borderRadius: "999px",
                                fontSize: "0.68rem",
                                fontWeight: 900,
                                letterSpacing: "0.08em",
                                textTransform: "uppercase",
                                color: "#e0f2fe",
                                background: "rgba(14, 165, 233, 0.16)",
                                border: "1px solid rgba(56, 189, 248, 0.24)",
                              }}
                            >
                              Selected
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}

                {filteredALevelAssignments.map((a) => (
                  <tr
                    key={`al-${a.id}`}
                    style={{
                      cursor: "pointer",
                      background:
                        selectedAssignmentRowKey === `al-${a.id}`
                          ? "linear-gradient(90deg, rgba(69, 26, 3, 0.88), rgba(245, 158, 11, 0.14))"
                          : "rgba(255,255,255,0.02)",
                      boxShadow:
                        selectedAssignmentRowKey === `al-${a.id}`
                          ? "inset 4px 0 0 #f59e0b"
                          : undefined,
                    }}
                    onClick={() => {
                      const derivedClass = a.class_level || a.stream?.split(" ")[0] || "A-Level";
                      const obj = { ...a, class_level: derivedClass, isAlevel: true };
                      setStudents([]);
                      setStudentMarks({});
                      setInitialStudentMarks({});
                      setStudentStatus({});
                      setSelectedAssignment(obj);
                      setMarksSavedSummary(null);
                      setRecentActivity((previous) => ({
                        ...previous,
                        assignment: {
                          assignmentLabel: getAssignmentDisplayLabel(obj),
                          stream: obj.stream,
                          classLevel: obj.class_level,
                          level: "A-Level",
                          openedAt: new Date().toISOString(),
                        },
                      }));
                    }}
                  >
                      <td>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: "0.28rem 0.7rem",
                            borderRadius: "999px",
                            fontSize: "0.72rem",
                            fontWeight: 800,
                            letterSpacing: "0.08em",
                            textTransform: "uppercase",
                            background: "rgba(245, 158, 11, 0.14)",
                            color: "#fbbf24",
                            border: "1px solid rgba(245, 158, 11, 0.22)",
                          }}
                        >
                          A-Level
                        </span>
                      </td>
                      <td>{a.class_level || a.stream?.split(" ")[0] || "—"}</td>
                      <td>{a.stream}</td>
                      <td>{a.subject_display || a.subject}</td>
                      <td>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: "0.24rem 0.62rem",
                            borderRadius: "999px",
                            fontSize: "0.72rem",
                            fontWeight: 800,
                            color: a.paper_label === "Paper 2" ? "#fef3c7" : a.paper_label === "Paper 1" ? "#d1fae5" : "#e0f2fe",
                            border: a.paper_label === "Paper 2"
                              ? "1px solid rgba(245, 158, 11, 0.24)"
                              : a.paper_label === "Paper 1"
                              ? "1px solid rgba(16, 185, 129, 0.24)"
                              : "1px solid rgba(56, 189, 248, 0.24)",
                            background: a.paper_label === "Paper 2"
                              ? "rgba(245, 158, 11, 0.12)"
                              : a.paper_label === "Paper 1"
                              ? "rgba(16, 185, 129, 0.12)"
                              : "rgba(56, 189, 248, 0.1)",
                          }}
                        >
                          {a.paper_label || "Single"}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: "0.24rem 0.62rem",
                              borderRadius: "999px",
                              fontSize: "0.72rem",
                              fontWeight: 800,
                              ...(assignmentStatuses[`al-${a.id}`]?.tone || {
                                color: "#cbd5e1",
                                border: "1px solid rgba(148, 163, 184, 0.2)",
                                background: "rgba(148, 163, 184, 0.08)",
                              }),
                            }}
                          >
                            {assignmentStatuses[`al-${a.id}`]?.label || "Ready"}
                          </span>
                          {selectedAssignmentRowKey === `al-${a.id}` && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                padding: "0.22rem 0.6rem",
                                borderRadius: "999px",
                                fontSize: "0.68rem",
                                fontWeight: 900,
                                letterSpacing: "0.08em",
                                textTransform: "uppercase",
                                color: "#fef3c7",
                                background: "rgba(245, 158, 11, 0.16)",
                                border: "1px solid rgba(245, 158, 11, 0.26)",
                              }}
                            >
                              Selected
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}

                  {visibleAssignmentsCount === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: "1rem", textAlign: "center", color: "#94a3b8" }}>
                        No assignments match your search yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* MARK ENTRY */}
        {selectedAssignment && (
          <section className="panel teacher-mark-entry-panel" style={{ marginTop: "1rem" }}>
            <div className="panel-card">
              <div
                style={{
                  marginBottom: "0.9rem",
                  padding: "0.85rem 1rem",
                  borderRadius: "16px",
                  border: selectedAssignment?.isAlevel
                    ? "1px solid rgba(245, 158, 11, 0.24)"
                    : "1px solid rgba(56, 189, 248, 0.24)",
                  background: selectedAssignment?.isAlevel
                    ? "linear-gradient(135deg, rgba(69, 26, 3, 0.28), rgba(15, 23, 42, 0.94))"
                    : "linear-gradient(135deg, rgba(8, 47, 73, 0.3), rgba(15, 23, 42, 0.94))",
                  color: "#f8fafc",
                }}
              >
                <div
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    color: selectedAssignment?.isAlevel ? "#fcd34d" : "#7dd3fc",
                    marginBottom: "0.3rem",
                  }}
                >
                  Selected Assignment
                </div>
                <div style={{ fontSize: "0.98rem", fontWeight: 800, lineHeight: 1.5 }}>
                  {getAssignmentDisplayLabel(selectedAssignment)} • {selectedAssignment.class_level} • {selectedAssignment.stream}
                </div>
              </div>

              <div className="panel-alert">
                You are entering marks for <strong>{selectedAssignment.class_level} {selectedAssignment.stream} — {selectedAssignment.subject_display || selectedAssignment.subject}</strong> ({marksYear}, {marksTerm})
              </div>

              <div className="teacher-marks-period-bar">
                <label className="teacher-period-field teacher-period-year-field">
                  <span>Year</span>
                  <input
                    className="teacher-period-control"
                    type="number"
                    value={marksYear}
                    onChange={(e) => {
                      setMarksCalendarSync(false);
                      setMarksYear(e.target.value);
                    }}
                  />
                </label>
                <label className="teacher-period-field">
                  <span>Term</span>
                  <select
                    className="teacher-period-control teacher-period-select"
                    value={marksTerm}
                    onChange={(e) => {
                      setMarksCalendarSync(false);
                      setMarksTerm(e.target.value);
                    }}
                  >
                    <option>Term 1</option>
                    <option>Term 2</option>
                    <option>Term 3</option>
                  </select>
                </label>

                <span
                  style={{
                    border: "1px solid rgba(34, 197, 94, 0.22)",
                    background: marksCalendarSync
                      ? "rgba(34, 197, 94, 0.12)"
                      : "rgba(245, 158, 11, 0.12)",
                    color: marksCalendarSync ? "#bbf7d0" : "#fde68a",
                    borderRadius: "999px",
                    padding: "0.34rem 0.65rem",
                    fontSize: "0.76rem",
                    fontWeight: 800,
                  }}
                >
                  {calendarMarksPillLabel}
                </span>

                {!marksCalendarSync && (
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => {
                      const context = getCalendarMarksContext(schoolCalendar, calendarSyncClock);
                      setMarksCalendarSync(true);
                      if (context.term) setMarksTerm(context.term);
                      if (context.year) setMarksYear(context.year);
                    }}
                  >
                    {calendarDrivenMarksTerm ? "Use Calendar Term" : "Resume Calendar Sync"}
                  </button>
                )}

                <button className="ghost-btn" onClick={() => loadStudentsAndMarks(selectedAssignment)} disabled={marksLoading}>
                  {marksLoading ? "Reloading…" : "Reload"}
                </button>
              </div>

              {(!isMobileTable || mobileEntryMode === "table") && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: isMobileTable ? "1fr" : "minmax(220px, 1fr) auto",
                    gap: "0.7rem",
                    alignItems: "end",
                    marginBottom: "0.9rem",
                    padding: "0.8rem",
                    borderRadius: "18px",
                    border: "1px solid rgba(56, 189, 248, 0.18)",
                    background:
                      "linear-gradient(135deg, rgba(8, 47, 73, 0.18), rgba(15, 23, 42, 0.88))",
                  }}
                >
                  <label style={{ display: "grid", gap: "0.35rem" }}>
                    <span
                      style={{
                        color: "#7dd3fc",
                        fontSize: "0.72rem",
                        fontWeight: 900,
                        letterSpacing: "0.12em",
                        textTransform: "uppercase",
                      }}
                    >
                      Learner Search
                    </span>
                    <input
                      type="search"
                      value={learnerSearch}
                      onChange={(e) => setLearnerSearch(e.target.value)}
                      placeholder="Search learner in this assignment..."
                      aria-label="Search learner in selected assignment"
                      style={{
                        width: "100%",
                        minHeight: "44px",
                        borderRadius: "14px",
                        border: "1px solid rgba(125, 211, 252, 0.22)",
                        background: "rgba(2, 6, 23, 0.78)",
                        color: "#f8fafc",
                        padding: "0.72rem 0.9rem",
                        fontWeight: 800,
                        outline: "none",
                        boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.03)",
                      }}
                    />
                  </label>

                  <div style={{ display: "flex", alignItems: "center", gap: "0.55rem", flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <span
                      style={{
                        borderRadius: "999px",
                        border: "1px solid rgba(148, 163, 184, 0.18)",
                        background: "rgba(255,255,255,0.05)",
                        color: learnerSearchActive ? "#bae6fd" : "#cbd5e1",
                        padding: "0.52rem 0.75rem",
                        fontSize: "0.78rem",
                        fontWeight: 900,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {learnerSearchActive ? `${visibleStudents.length} of ${students.length} shown` : `${students.length} loaded`}
                    </span>
                    {learnerSearchActive && (
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={() => setLearnerSearch("")}
                        style={{ minHeight: "42px" }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isMobileTable && (
                <div
                  style={{
                    marginBottom: "0.9rem",
                    padding: "0.9rem 1rem",
                    borderRadius: "18px",
                    border: "1px solid rgba(125, 211, 252, 0.18)",
                    background: "linear-gradient(135deg, rgba(8, 47, 73, 0.16), rgba(15, 23, 42, 0.88))",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "0.8rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <div style={{ color: "#7dd3fc", fontSize: "0.72rem", fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase" }}>
                        Mobile Marks Entry
                      </div>
                      <div style={{ color: "#e2e8f0", marginTop: "0.24rem", lineHeight: 1.5 }}>
                        Quick Entry gives one learner at a time for faster mobile capture. Table Mode remains available below it.
                      </div>
                    </div>

                    <div
                      style={{
                        display: "inline-flex",
                        gap: "0.35rem",
                        padding: "0.32rem",
                        borderRadius: "999px",
                        background: "rgba(15, 23, 42, 0.88)",
                        border: "1px solid rgba(148, 163, 184, 0.2)",
                      }}
                    >
                      {[
                        { id: "quick", label: "Quick Entry" },
                        { id: "table", label: "Table Mode" },
                      ].map((mode) => {
                        const active = mobileEntryMode === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => setMobileEntryMode(mode.id)}
                            style={{
                              border: "none",
                              borderRadius: "999px",
                              padding: "0.58rem 0.95rem",
                              fontWeight: 800,
                              letterSpacing: "0.06em",
                              textTransform: "uppercase",
                              cursor: "pointer",
                              background: active
                                ? "linear-gradient(135deg, rgba(56, 189, 248, 0.28), rgba(14, 165, 233, 0.18))"
                                : "transparent",
                              color: active ? "#e0f2fe" : "#94a3b8",
                              boxShadow: active ? "0 10px 24px rgba(2, 132, 199, 0.18)" : "none",
                            }}
                          >
                            {mode.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
                  gap: "0.75rem",
                  marginBottom: "0.9rem",
                }}
              >
                {[
                  { label: "Learners", value: students.length, tone: "#e2e8f0" },
                  { label: activeFocusColumn ? `${formatColumnLabel(activeFocusColumn)} Filled` : "Filled", value: focusSummary.filled, tone: "#86efac" },
                  { label: activeFocusColumn ? `${formatColumnLabel(activeFocusColumn)} Missed` : "Missed", value: focusSummary.missed, tone: "#fca5a5" },
                  { label: activeFocusColumn ? `${formatColumnLabel(activeFocusColumn)} Blank` : "Blank", value: focusSummary.blank, tone: "#fcd34d" },
                ].map((item) => (
                  <div
                    key={item.label}
                    style={{
                      borderRadius: "16px",
                      padding: "0.85rem 0.95rem",
                      border: "1px solid rgba(148, 163, 184, 0.18)",
                      background: activeFocusColumn && item.label.startsWith(formatColumnLabel(activeFocusColumn))
                        ? "linear-gradient(135deg, rgba(56, 189, 248, 0.12), rgba(14, 165, 233, 0.06))"
                        : "rgba(255,255,255,0.04)",
                    }}
                  >
                    <div style={{ color: item.tone, fontSize: "0.7rem", letterSpacing: "0.12em", textTransform: "uppercase", fontWeight: 800 }}>
                      {item.label}
                    </div>
                    <div style={{ marginTop: "0.3rem", color: "#f8fafc", fontSize: "1.15rem", fontWeight: 900 }}>
                      {item.value}
                    </div>
                  </div>
                ))}
              </div>

              {isMobileTable && mobileEntryMode === "quick" ? (
                <div
                  style={{
                    display: "grid",
                    gap: "0.9rem",
                    marginBottom: "0.2rem",
                  }}
                >
                  <div
                    style={{
                      borderRadius: "18px",
                      border: "1px solid rgba(125, 211, 252, 0.18)",
                      background: "linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(2, 6, 23, 0.95))",
                      padding: "0.95rem 1rem",
                    }}
                  >
                    <div style={{ color: "#7dd3fc", fontSize: "0.72rem", fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase" }}>
                      Quick Entry Mode
                    </div>
                    <div style={{ color: "#e2e8f0", marginTop: "0.28rem", lineHeight: 1.55 }}>
                      Choose the score column first, then move learner by learner without fighting the full table.
                    </div>

                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.9rem" }}>
                      {allAssignableColumns.map((column) => {
                        const active = quickEntryColumn === column;
                        return (
                          <button
                            key={column}
                            type="button"
                            onClick={() => setFocusedColumn(column)}
                            style={{
                              borderRadius: "999px",
                              border: active
                                ? "1px solid rgba(125, 211, 252, 0.32)"
                                : "1px solid rgba(148, 163, 184, 0.22)",
                              background: active
                                ? "linear-gradient(135deg, rgba(56, 189, 248, 0.24), rgba(14, 165, 233, 0.14))"
                                : "rgba(255,255,255,0.04)",
                              color: active ? "#e0f2fe" : "#cbd5e1",
                              padding: "0.58rem 0.9rem",
                              fontWeight: 800,
                              letterSpacing: "0.08em",
                              textTransform: "uppercase",
                              cursor: "pointer",
                            }}
                          >
                            {formatColumnLabel(column)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {quickEntryLearner ? (
                    <div
                      style={{
                        borderRadius: "24px",
                        border: "1px solid rgba(56, 189, 248, 0.22)",
                        background: "linear-gradient(180deg, rgba(15, 23, 42, 0.96), rgba(2, 6, 23, 0.98))",
                        boxShadow: "0 20px 42px rgba(2, 6, 23, 0.28)",
                        padding: "1rem",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "0.8rem",
                          flexWrap: "wrap",
                          marginBottom: "0.95rem",
                        }}
                      >
                        <div>
                          <div style={{ color: "#7dd3fc", fontSize: "0.72rem", fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase" }}>
                            {formatColumnLabel(quickEntryColumn)} • {quickEntryProgressText}
                          </div>
                          <div style={{ color: "#f8fafc", fontSize: "1.18rem", fontWeight: 900, marginTop: "0.25rem" }}>
                            {quickEntryLearner.name}
                          </div>
                          <div style={{ color: "#cbd5e1", marginTop: "0.22rem" }}>
                            {quickEntryLearner.gender} • Average {calculateAverage(studentMarks[quickEntryLearner.id], averageColumns)}
                          </div>
                        </div>

                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            padding: "0.38rem 0.78rem",
                            borderRadius: "999px",
                            border: "1px solid rgba(148, 163, 184, 0.22)",
                            background: "rgba(255,255,255,0.05)",
                            color: "#cbd5e1",
                            fontSize: "0.76rem",
                            fontWeight: 800,
                            letterSpacing: "0.08em",
                            textTransform: "uppercase",
                          }}
                        >
                          Range {quickEntryLimits.min} - {quickEntryLimits.max}
                        </div>
                      </div>

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr 1fr",
                          gap: "0.55rem",
                          marginBottom: "0.95rem",
                        }}
                      >
                        {["Present", "Missed"].map((option) => {
                          const active = quickEntryStatus === option;
                          return (
                            <button
                              key={option}
                              type="button"
                              onClick={() => setAOIStatus(quickEntryLearner.id, quickEntryColumn, option)}
                              style={{
                                borderRadius: "16px",
                                border: active
                                  ? option === "Missed"
                                    ? "1px solid rgba(248, 113, 113, 0.4)"
                                    : "1px solid rgba(74, 222, 128, 0.34)"
                                  : "1px solid rgba(148, 163, 184, 0.2)",
                                background: active
                                  ? option === "Missed"
                                    ? "linear-gradient(135deg, rgba(127, 29, 29, 0.26), rgba(69, 10, 10, 0.16))"
                                    : "linear-gradient(135deg, rgba(22, 163, 74, 0.22), rgba(15, 118, 110, 0.14))"
                                  : "rgba(255,255,255,0.04)",
                                color: active ? "#f8fafc" : "#cbd5e1",
                                padding: "0.85rem 0.75rem",
                                fontWeight: 800,
                                letterSpacing: "0.08em",
                                textTransform: "uppercase",
                                cursor: "pointer",
                              }}
                            >
                              {option}
                            </button>
                          );
                        })}
                      </div>

                      <div style={{ display: "grid", gap: "0.45rem", marginBottom: "0.95rem" }}>
                        <div style={{ color: "#94a3b8", fontSize: "0.76rem", fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                          Enter Score
                        </div>
                        <input
                          type="number"
                          min={quickEntryLimits.min}
                          max={quickEntryLimits.max}
                          step={quickEntryLimits.step}
                          disabled={quickEntryStatus === "Missed"}
                          value={quickEntryValue === undefined || quickEntryValue === null || quickEntryValue === "Missed" ? "" : quickEntryValue}
                          onChange={(e) => setAOIScore(quickEntryLearner.id, quickEntryColumn, e.target.value)}
                          style={{
                            width: "100%",
                            minHeight: "72px",
                            borderRadius: "18px",
                            padding: "0.95rem 1rem",
                            fontSize: "1.55rem",
                            fontWeight: 900,
                            border: quickEntryError
                              ? "2px solid #dc2626"
                              : "1px solid rgba(56, 189, 248, 0.22)",
                            background: "linear-gradient(180deg, rgba(15, 23, 42, 0.86), rgba(8, 47, 73, 0.28))",
                            color: "#f8fafc",
                          }}
                        />
                        {quickEntryError ? (
                          <div style={{ color: "#fecaca", fontSize: "0.84rem", lineHeight: 1.5 }}>{quickEntryError}</div>
                        ) : quickEntryStatus === "Missed" ? (
                          <div style={{ color: "#fecaca", fontSize: "0.84rem", lineHeight: 1.5 }}>
                            This learner is marked missed for {formatColumnLabel(quickEntryColumn)}.
                          </div>
                        ) : (
                          <div style={{ color: "#94a3b8", fontSize: "0.82rem", lineHeight: 1.5 }}>
                            Enter the score, then move to the next learner. Final save still happens when you press <strong>Save Marks</strong>.
                          </div>
                        )}
                      </div>

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr 1fr",
                          gap: "0.6rem",
                        }}
                      >
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() => setQuickEntryIndex((previous) => Math.max(0, previous - 1))}
                          disabled={quickEntryIndex <= 0}
                          style={{ width: "100%" }}
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() => setQuickEntryIndex((previous) => Math.min(students.length - 1, previous + 1))}
                          disabled={quickEntryIndex >= students.length - 1}
                          style={{ width: "100%" }}
                        >
                          Next
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => {
                            if (nextBlankQuickEntryIndex >= 0) setQuickEntryIndex(nextBlankQuickEntryIndex);
                          }}
                          disabled={nextBlankQuickEntryIndex < 0}
                          style={{ width: "100%", gridColumn: "1 / -1" }}
                        >
                          {nextBlankQuickEntryIndex >= 0
                            ? `Jump To Next Blank ${formatColumnLabel(quickEntryColumn)}`
                            : `All ${formatColumnLabel(quickEntryColumn)} entries reviewed`}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="panel-alert">No learners loaded for this assignment yet.</div>
                  )}
                </div>
              ) : isMobileTable ? (
                <div className="teacher-mobile-table-mode">
                  <div className="teacher-mobile-table-mode-head">
                    <div>
                      <span className="teacher-mobile-eyebrow">Table mode</span>
                      <h3>All learners</h3>
                      <p>Review every score column in a compact learner-by-learner register.</p>
                    </div>
                    <span className="teacher-mobile-table-count">{visibleStudents.length}</span>
                  </div>

                  <div className="teacher-mobile-table-columns" role="group" aria-label="Focus score column">
                    {allAssignableColumns.map((column) => {
                      const active = activeFocusColumn === column;
                      return (
                        <button
                          key={column}
                          type="button"
                          className={active ? "is-active" : ""}
                          aria-pressed={active}
                          onClick={() => setFocusedColumn(column)}
                        >
                          {formatColumnLabel(column)}
                        </button>
                      );
                    })}
                  </div>

                  <div className="teacher-mobile-table-summary">
                    <span>Focused: {activeFocusColumn ? formatColumnLabel(activeFocusColumn) : "—"}</span>
                    <span>{focusSummary.filled} filled · {focusSummary.missed} missed · {focusSummary.blank} blank</span>
                  </div>

                  <div className="teacher-mobile-score-list">
                    {visibleStudents.length > 0 ? (
                      visibleStudents.map((student, studentIndex) => (
                        <article className="teacher-mobile-score-card" key={student.id}>
                          <div className="teacher-mobile-score-card-head">
                            <span className="teacher-mobile-score-card-index">
                              {String(studentIndex + 1).padStart(2, "0")}
                            </span>
                            <div className="teacher-mobile-score-card-identity">
                              <strong>{student.name}</strong>
                              <span>
                                {[student.gender || "—", selectedAssignment?.isCombinedSubIct || selectedAssignment?.isCombinedOLevelOptional
                                  ? String(student.stream || "").replace(/^S[56]\s+/i, "")
                                  : null]
                                  .filter(Boolean)
                                  .join(" • ")}
                              </span>
                            </div>
                            <div className="teacher-mobile-score-card-average">
                              <span>Average</span>
                              <strong>{calculateAverage(studentMarks[student.id], averageColumns)}</strong>
                            </div>
                          </div>

                          <div className="teacher-mobile-score-grid">
                            {allAssignableColumns.map((column) => renderMobileTableScoreField(student, column))}
                          </div>
                        </article>
                      ))
                    ) : (
                      <div className="teacher-mobile-empty-state">
                        {learnerSearchActive
                          ? "No learner matches that search in this assignment."
                          : "No learners loaded for this assignment yet."}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  className="teachers-table-wrapper teacher-score-table-shell"
                  style={{ maxWidth: "100%", maxHeight: "62vh", overflowX: "auto", overflowY: "auto", WebkitOverflowScrolling: "touch" }}
                >
                  <table
                    className="teachers-table teacher-score-table"
                    style={{
                      minWidth: `${isMobileTable ? learnersTableMinWidth : desktopLearnersTableWidth}px`,
                      width: isMobileTable ? undefined : `${desktopLearnersTableWidth}px`,
                    }}
                  >
                    <thead>
                      <tr>
                        <th
                          className="teacher-score-learner-heading"
                          style={{
                            ...(isMobileTable
                              ? {
                                  position: "sticky",
                                  left: 0,
                                  zIndex: 8,
                                  minWidth: "84px",
                                  maxWidth: "84px",
                                }
                              : {
                                  position: "sticky",
                                  left: 0,
                                  zIndex: 8,
                                  width: `${learnerColWidth}px`,
                                  minWidth: `${learnerColWidth}px`,
                                  maxWidth: `${learnerColWidth}px`,
                                }),
                          }}
                        >
                          Learner
                        </th>
                        <th
                          style={{
                            ...(isMobileTable
                              ? {
                                  minWidth: "78px",
                                  maxWidth: "78px",
                                }
                              : {
                                  width: `${genderColWidth}px`,
                                  minWidth: `${genderColWidth}px`,
                                  maxWidth: `${genderColWidth}px`,
                                }),
                          }}
                        >
                          Gender
                        </th>
                        {renderAoiColumns.map((c) => (
                          <th
                            key={c}
                            className={`teacher-score-entry-heading${activeFocusColumn === c ? " is-focused" : ""}`}
                            style={desktopScoreColumnStyle}
                            onClick={() => setFocusedColumn(c)}
                            title={`Focus ${formatColumnLabel(c)} marks`}
                          >
                            {formatColumnLabel(c)}
                          </th>
                        ))}
                        {hasExam80Column && (
                          <th
                            className={`teacher-score-entry-heading${activeFocusColumn === "EXAM80" ? " is-focused" : ""}`}
                            style={desktopScoreColumnStyle}
                            onClick={() => setFocusedColumn("EXAM80")}
                            title="Focus examination marks"
                          >
                            {formatColumnLabel("EXAM80")}
                          </th>
                        )}
                        <th
                          className="teacher-score-average-heading"
                          style={desktopAverageColumnStyle}
                        >
                          Average
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleStudents.length > 0 ? (
                        visibleStudents.map((s, studentIndex) => {
                        const marksForS = studentMarks[s.id] || {};
                        const statusForS = studentStatus[s.id] || {};

                        return (
                          <tr key={s.id} className="teacher-score-row">
                            <td
                              className="teacher-score-learner-cell"
                              style={{
                                ...(isMobileTable
                                  ? {
                                      position: "sticky",
                                      left: 0,
                                      zIndex: 4,
                                      minWidth: "84px",
                                      maxWidth: "84px",
                                    }
                                  : {
                                      position: "sticky",
                                      left: 0,
                                      zIndex: 4,
                                      width: `${learnerColWidth}px`,
                                      minWidth: `${learnerColWidth}px`,
                                      maxWidth: `${learnerColWidth}px`,
                                    }),
                              }}
                            >
                              <div className="teacher-score-learner-content">
                                <span className="teacher-score-row-number">
                                  {String(studentIndex + 1).padStart(2, "0")}
                                </span>
                                <span className="teacher-score-learner-identity">
                                  <span className="teacher-score-learner-name">{s.name}</span>
                                  {(selectedAssignment?.isCombinedSubIct ||
                                    selectedAssignment?.isCombinedOLevelOptional) && (
                                    <span className="teacher-score-learner-stream">
                                      {String(s.stream || "").replace(/^S[56]\s+/i, "")}
                                    </span>
                                  )}
                                </span>
                              </div>
                            </td>
                            <td
                              style={{
                                ...(isMobileTable
                                  ? {
                                      minWidth: "78px",
                                      maxWidth: "78px",
                                    }
                                  : {
                                      width: `${genderColWidth}px`,
                                      minWidth: `${genderColWidth}px`,
                                      maxWidth: `${genderColWidth}px`,
                                    }),
                              }}
                            >
                              <span className="teacher-score-gender">{s.gender || "—"}</span>
                            </td>

                            {renderAoiColumns.map((aoi) => {
                              const status = statusForS[aoi] ?? "Present";
                              const value = marksForS[aoi];
                              const errorKey = `${s.id}_${aoi}`;
                              const limits = getScoreConstraints(selectedAssignment?.isAlevel === true, aoi);

                              return (
                                <td
                                  key={aoi}
                                  className={activeFocusColumn === aoi ? "teacher-score-entry-cell is-focused" : "teacher-score-entry-cell"}
                                  style={desktopScoreColumnStyle}
                                >
                                  <div className="teacher-score-editor">
                                    <span className={`teacher-score-status-shell ${status === "Missed" ? "is-missed" : "is-present"}`}>
                                      <select
                                        className="teacher-score-status-select"
                                        value={status}
                                        aria-label={`${s.name} ${formatColumnLabel(aoi)} attendance status`}
                                        onFocus={() => setFocusedColumn(aoi)}
                                        onChange={(e) => setAOIStatus(s.id, aoi, e.target.value)}
                                      >
                                        <option>Present</option>
                                        <option>Missed</option>
                                      </select>
                                    </span>

                                    <input
                                      className={`teacher-score-input ${markErrors[errorKey] ? "is-invalid" : ""}`}
                                      type="number"
                                      min={limits.min}
                                      max={limits.max}
                                      step={limits.step}
                                      disabled={status === "Missed"}
                                      value={value === undefined || value === null ? "" : (value === "Missed" ? "" : value)}
                                      onFocus={() => setFocusedColumn(aoi)}
                                      onChange={(e) => setAOIScore(s.id, aoi, e.target.value)}
                                      aria-label={`${s.name} ${formatColumnLabel(aoi)} score`}
                                      placeholder="Score"
                                    />
                                  </div>

                                  {markErrors[errorKey] && (
                                    <div className="teacher-score-error">{markErrors[errorKey]}</div>
                                  )}
                                </td>
                              );
                            })}

                            {hasExam80Column && (() => {
                              const aoi = "EXAM80";
                              const status = statusForS[aoi] ?? "Present";
                              const value = marksForS[aoi];
                              const errorKey = `${s.id}_${aoi}`;
                              const limits = getScoreConstraints(false, aoi);
                              return (
                                <td
                                  className={activeFocusColumn === "EXAM80" ? "teacher-score-entry-cell is-focused" : "teacher-score-entry-cell"}
                                  style={desktopScoreColumnStyle}
                                >
                                  <div className="teacher-score-editor">
                                    <span className={`teacher-score-status-shell ${status === "Missed" ? "is-missed" : "is-present"}`}>
                                      <select
                                        className="teacher-score-status-select"
                                        value={status}
                                        aria-label={`${s.name} examination attendance status`}
                                        onFocus={() => setFocusedColumn("EXAM80")}
                                        onChange={(e) => setAOIStatus(s.id, aoi, e.target.value)}
                                      >
                                        <option>Present</option>
                                        <option>Missed</option>
                                      </select>
                                    </span>

                                    <input
                                      className={`teacher-score-input ${markErrors[errorKey] ? "is-invalid" : ""}`}
                                      type="number"
                                      min={limits.min}
                                      max={limits.max}
                                      step={limits.step}
                                      disabled={status === "Missed"}
                                      value={value === undefined || value === null ? "" : (value === "Missed" ? "" : value)}
                                      onFocus={() => setFocusedColumn("EXAM80")}
                                      onChange={(e) => setAOIScore(s.id, aoi, e.target.value)}
                                      aria-label={`${s.name} examination score`}
                                      placeholder="Score"
                                    />
                                  </div>

                                  {markErrors[errorKey] && (
                                    <div className="teacher-score-error">{markErrors[errorKey]}</div>
                                  )}
                                </td>
                              );
                            })()}
                            <td
                              className="teacher-score-average-cell"
                              style={desktopAverageColumnStyle}
                            >
                              <span>{calculateAverage(studentMarks[s.id], averageColumns)}</span>
                            </td>
                          </tr>
                        );
                        })
                      ) : (
                        <tr>
                          <td colSpan={learnerTableColumnCount} style={{ textAlign: "center", padding: "1.4rem", color: "#cbd5e1" }}>
                            {learnerSearchActive
                              ? "No learner matches that search in this assignment."
                              : "No learners loaded for this assignment yet."}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              <div
                style={{
                  textAlign: "right",
                  marginTop: "1rem",
                  display: isMobileTable ? "none" : "flex",
                  gap: "0.6rem",
                  justifyContent: "flex-end",
                }}
              >
                <button className="secondary-btn" onClick={handleDownloadPDF}>Download PDF</button>
                <button className="primary-btn" disabled={saveButtonDisabled} onClick={handleSaveMarks}>
                  {marksSaving ? "Saving…" : "Save Marks"}
                </button>
              </div>

              {marksError && <div className="panel-alert panel-alert-error" style={{ marginTop: "0.8rem" }}>{marksError}</div>}
            </div>
          </section>
        )}

        {showChangePassword && (
          <div className="modal-backdrop">
            <div
              className="modal-card"
              style={{
                maxWidth: "720px",
                padding: "0",
                overflow: "hidden",
                border: "1px solid rgba(14, 165, 233, 0.18)",
                boxShadow: "0 28px 70px rgba(15, 23, 42, 0.3)",
              }}
            >
              <div
                style={{
                  padding: "1.35rem 1.5rem 1.25rem",
                  background: "linear-gradient(135deg, #0f172a 0%, #1e293b 52%, #0c4a6e 100%)",
                  color: "#f8fafc",
                }}
              >
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.45rem",
                    padding: "0.32rem 0.75rem",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.12)",
                    border: "1px solid rgba(255,255,255,0.15)",
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    marginBottom: "0.9rem",
                  }}
                >
                  <span>Teacher</span>
                  <span style={{ color: "#7dd3fc" }}>Settings</span>
                </div>

                <h2 style={{ margin: 0, color: "#ffffff" }}>{passwordResetMode ? "Complete Password Reset" : "Account Settings"}</h2>
                <p style={{ margin: "0.55rem 0 0", color: "rgba(226, 232, 240, 0.92)", lineHeight: 1.6 }}>
                  {passwordResetMode
                    ? "Finish updating your password so you can return to the dashboard safely."
                    : "Manage your teacher account details here. You can update your name, email, and password without leaving the dashboard."}
                </p>

                {!passwordResetMode && (
                  <div
                    style={{
                      marginTop: "1rem",
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: "0.75rem",
                    }}
                  >
                    <div
                      style={{
                        padding: "0.9rem 1rem",
                        borderRadius: "18px",
                        background: "rgba(255,255,255,0.08)",
                        border: "1px solid rgba(255,255,255,0.12)",
                      }}
                    >
                      <div style={{ fontSize: "0.72rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "#7dd3fc", fontWeight: 800 }}>
                        Teacher
                      </div>
                      <div style={{ marginTop: "0.32rem", fontSize: "1rem", fontWeight: 800 }}>{teacher?.name || "Teacher"}</div>
                    </div>

                    <div
                      style={{
                        padding: "0.9rem 1rem",
                        borderRadius: "18px",
                        background: "rgba(255,255,255,0.08)",
                        border: "1px solid rgba(255,255,255,0.12)",
                      }}
                    >
                      <div style={{ fontSize: "0.72rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "#7dd3fc", fontWeight: 800 }}>
                        Current Email
                      </div>
                      <div style={{ marginTop: "0.32rem", fontSize: "0.95rem", fontWeight: 700, wordBreak: "break-word" }}>
                        {teacher?.email || "—"}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div style={{ padding: "1.4rem 1.5rem 1.5rem", background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)" }}>
                {settingsNotice && (
                  <div className="panel-alert panel-alert-success" style={settingsSuccessNoticeStyle}>
                    {settingsNotice}
                  </div>
                )}

                {passwordResetMode ? (
                  <div className="panel-alert">Enter a new password to complete the reset.</div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      gap: "0.75rem",
                      marginBottom: "1rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsTab("name");
                        setSettingsNotice("");
                        setNameError("");
                        setNameForm({ next: teacher?.name || "" });
                      }}
                      style={{
                        padding: "0.78rem 1rem",
                        borderRadius: "16px",
                        border: settingsTab === "name" ? "1px solid rgba(14, 165, 233, 0.35)" : "1px solid rgba(148, 163, 184, 0.22)",
                        background: settingsTab === "name"
                          ? "linear-gradient(135deg, rgba(14,165,233,0.14), rgba(2,132,199,0.08))"
                          : "#ffffff",
                        color: "#0f172a",
                        fontWeight: 800,
                        cursor: "pointer",
                        minWidth: "170px",
                        textAlign: "left",
                        boxShadow: settingsTab === "name" ? "0 12px 24px rgba(14, 165, 233, 0.12)" : "none",
                      }}
                    >
                      <div style={{ fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", marginBottom: "0.2rem" }}>
                        Profile
                      </div>
                      <div>Edit Name</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsTab("password");
                        setSettingsNotice("");
                        setPasswordError("");
                      }}
                      style={{
                        padding: "0.78rem 1rem",
                        borderRadius: "16px",
                        border: settingsTab === "password" ? "1px solid rgba(14, 165, 233, 0.35)" : "1px solid rgba(148, 163, 184, 0.22)",
                        background: settingsTab === "password"
                          ? "linear-gradient(135deg, rgba(14,165,233,0.14), rgba(2,132,199,0.08))"
                          : "#ffffff",
                        color: "#0f172a",
                        fontWeight: 800,
                        cursor: "pointer",
                        minWidth: "170px",
                        textAlign: "left",
                        boxShadow: settingsTab === "password" ? "0 12px 24px rgba(14, 165, 233, 0.12)" : "none",
                      }}
                    >
                      <div style={{ fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", marginBottom: "0.2rem" }}>
                        Security
                      </div>
                      <div>Change Password</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsTab("email");
                        setSettingsNotice("");
                        setEmailError("");
                      }}
                      style={{
                        padding: "0.78rem 1rem",
                        borderRadius: "16px",
                        border: settingsTab === "email" ? "1px solid rgba(14, 165, 233, 0.35)" : "1px solid rgba(148, 163, 184, 0.22)",
                        background: settingsTab === "email"
                          ? "linear-gradient(135deg, rgba(14,165,233,0.14), rgba(2,132,199,0.08))"
                          : "#ffffff",
                        color: "#0f172a",
                        fontWeight: 800,
                        cursor: "pointer",
                        minWidth: "170px",
                        textAlign: "left",
                        boxShadow: settingsTab === "email" ? "0 12px 24px rgba(14, 165, 233, 0.12)" : "none",
                      }}
                    >
                      <div style={{ fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", marginBottom: "0.2rem" }}>
                        Identity
                      </div>
                      <div>Change Email</div>
                    </button>
                  </div>
                )}

                {!passwordResetMode && settingsTab === "name" && (
                  <div
                    style={{
                      border: "1px solid rgba(148, 163, 184, 0.18)",
                      borderRadius: "20px",
                      padding: "1rem 1rem 1.1rem",
                      background: "#ffffff",
                      boxShadow: "0 16px 28px rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div style={{ marginBottom: "0.9rem" }}>
                      <div style={{ fontSize: "0.74rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", fontWeight: 800 }}>
                        Teacher Name
                      </div>
                      <div style={{ marginTop: "0.2rem", color: "#334155", lineHeight: 1.55 }}>
                        Fix typos or update how your name should appear across the teacher dashboard and reports.
                      </div>
                    </div>

                    {nameError && <div className="panel-alert panel-alert-error">{nameError}</div>}

                    <div className="form-row">
                      <label style={settingsLabelStyle}>Current name</label>
                      <input type="text" style={settingsDisabledInputStyle} value={teacher?.name || ""} disabled />
                    </div>

                    <div className="form-row">
                      <label style={settingsLabelStyle}>New name</label>
                      <input
                        type="text"
                        style={settingsInputStyle}
                        value={nameForm.next}
                        onChange={(e) => setNameForm({ next: e.target.value })}
                      />
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem", marginTop: "0.2rem" }}>
                      <button className="ghost-btn" style={settingsCancelButtonStyle} onClick={closeSettingsModal}>
                        Cancel
                      </button>

                      <button className="primary-btn" disabled={nameSaving} onClick={handleChangeName}>
                        {nameSaving ? "Saving…" : "Update Name"}
                      </button>
                    </div>
                  </div>
                )}

                {(passwordResetMode || settingsTab === "password") && (
                  <div
                    style={{
                      border: "1px solid rgba(148, 163, 184, 0.18)",
                      borderRadius: "20px",
                      padding: "1rem 1rem 1.1rem",
                      background: "#ffffff",
                      boxShadow: "0 16px 28px rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div style={{ marginBottom: "0.9rem" }}>
                      <div style={{ fontSize: "0.74rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", fontWeight: 800 }}>
                        Password
                      </div>
                      <div style={{ marginTop: "0.2rem", color: "#334155", lineHeight: 1.55 }}>
                        Use a strong password that only you know.
                      </div>
                    </div>

                    {passwordError && <div className="panel-alert panel-alert-error">{passwordError}</div>}

                    {!passwordResetMode && (
                      <div className="form-row">
                        <label style={settingsLabelStyle}>Current password</label>
                        <input
                          type="password"
                          style={settingsInputStyle}
                          value={passwordForm.current}
                          onChange={(e) => setPasswordForm((p) => ({ ...p, current: e.target.value }))}
                        />
                      </div>
                    )}

                    <div className="form-row">
                      <label style={settingsLabelStyle}>New password</label>
                      <input
                        type="password"
                        style={settingsInputStyle}
                        value={passwordForm.next}
                        onChange={(e) => setPasswordForm((p) => ({ ...p, next: e.target.value }))}
                      />
                    </div>

                    <div className="form-row">
                      <label style={settingsLabelStyle}>Confirm new password</label>
                      <input
                        type="password"
                        style={settingsInputStyle}
                        value={passwordForm.confirm}
                        onChange={(e) => setPasswordForm((p) => ({ ...p, confirm: e.target.value }))}
                      />
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem", marginTop: "0.2rem" }}>
                      <button className="ghost-btn" style={settingsCancelButtonStyle} onClick={closeSettingsModal}>
                        Cancel
                      </button>

                      <button className="primary-btn" disabled={passwordSaving} onClick={handleChangePassword}>
                        {passwordSaving ? "Saving…" : "Update Password"}
                      </button>
                    </div>
                  </div>
                )}

                {!passwordResetMode && settingsTab === "email" && (
                  <div
                    style={{
                      border: "1px solid rgba(148, 163, 184, 0.18)",
                      borderRadius: "20px",
                      padding: "1rem 1rem 1.1rem",
                      background: "#ffffff",
                      boxShadow: "0 16px 28px rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div style={{ marginBottom: "0.9rem" }}>
                      <div style={{ fontSize: "0.74rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", fontWeight: 800 }}>
                        Email
                      </div>
                      <div style={{ marginTop: "0.2rem", color: "#334155", lineHeight: 1.55 }}>
                        Update the teacher email address used for login and account communication.
                      </div>
                    </div>

                    {emailError && <div className="panel-alert panel-alert-error">{emailError}</div>}

                    <div className="form-row">
                      <label style={settingsLabelStyle}>Current email</label>
                      <input type="text" style={settingsDisabledInputStyle} value={teacher?.email || ""} disabled />
                    </div>

                    <div className="form-row">
                      <label style={settingsLabelStyle}>New email</label>
                      <input
                        type="email"
                        style={settingsInputStyle}
                        value={emailForm.next}
                        onChange={(e) => setEmailForm((p) => ({ ...p, next: e.target.value }))}
                      />
                    </div>

                    <div className="form-row">
                      <label style={settingsLabelStyle}>Confirm new email</label>
                      <input
                        type="email"
                        style={settingsInputStyle}
                        value={emailForm.confirm}
                        onChange={(e) => setEmailForm((p) => ({ ...p, confirm: e.target.value }))}
                      />
                    </div>

                    <div className="form-row">
                      <label style={settingsLabelStyle}>Current password</label>
                      <input
                        type="password"
                        style={settingsInputStyle}
                        value={emailForm.password}
                        onChange={(e) => setEmailForm((p) => ({ ...p, password: e.target.value }))}
                      />
                      <div className="muted-text">Required to protect teacher accounts when updating email.</div>
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem", marginTop: "0.2rem" }}>
                      <button className="ghost-btn" style={settingsCancelButtonStyle} onClick={closeSettingsModal}>
                        Cancel
                      </button>

                      <button className="primary-btn" disabled={emailSaving} onClick={handleChangeEmail}>
                        {emailSaving ? "Saving…" : "Update Email"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {promptVisible && (
          <div className="modal-backdrop" onClick={logoutNow}>
            <div
              className="modal-card session-timeout-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="session-timeout-body">
                <div className="session-timeout-badge">
                  <span className="session-timeout-badge-dot" />
                  Secure Session Monitor
                </div>

                <h2 className="session-timeout-title">Still working in Teacher Dashboard?</h2>
                <p className="session-timeout-copy">
                  You have been inactive for a while. Choose <strong>Stay Signed In</strong> to keep this
                  marks-entry session alive, or we will sign you out automatically in <strong>{secondsRemaining}s</strong>.
                </p>

                <div className="session-timeout-meta">
                  <strong>{secondsRemaining}s remaining</strong>
                  <span>Automatic sign-out armed</span>
                </div>

                <div className="session-timeout-meter">
                  <div
                    className="session-timeout-meter-fill"
                    style={{
                      width: `${Math.max(0, Math.min(100, (secondsRemaining / (TEACHER_IDLE_WARNING_MS / 1000)) * 100))}%`,
                    }}
                  />
                </div>

                <p className="session-timeout-note">
                  <strong>Why this matters:</strong> unattended teacher sessions can expose learner records or
                  interrupt mark capture. Renew only if you are still actively working.
                </p>

                <div className="session-timeout-actions">
                  <button type="button" className="ghost-btn" onClick={logoutNow}>
                    Log Out
                  </button>
                  <button type="button" className="primary-btn" onClick={renewSession}>
                    Stay Signed In
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {showHelpModal && (
          <div
            className="modal-backdrop"
            onClick={() => setShowHelpModal(false)}
            style={{
              padding: "1rem 1rem 2.5rem",
              overflowY: "auto",
              alignItems: "flex-start",
              WebkitOverflowScrolling: "touch",
            }}
          >
            <div
              className="modal-card"
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: "760px",
                width: "min(760px, 100%)",
                maxHeight: "none",
                overflow: "visible",
                padding: 0,
                border: "1px solid rgba(245, 158, 11, 0.18)",
                boxShadow: "0 28px 70px rgba(15, 23, 42, 0.3)",
                position: "relative",
                margin: "0 auto",
              }}
            >
              <button
                type="button"
                onClick={() => setShowHelpModal(false)}
                style={{
                  position: "absolute",
                  top: "1rem",
                  right: "1rem",
                  width: "38px",
                  height: "38px",
                  borderRadius: "999px",
                  border: "1px solid rgba(255,255,255,0.18)",
                  background: "rgba(15, 23, 42, 0.42)",
                  color: "#ffffff",
                  fontSize: "1rem",
                  fontWeight: 800,
                  cursor: "pointer",
                  zIndex: 3,
                }}
                aria-label="Close help"
                title="Close help"
              >
                ×
              </button>

              <div
                style={{
                  padding: "1.35rem 1.5rem 1.2rem",
                  background: "linear-gradient(135deg, #111827 0%, #1f2937 52%, #92400e 100%)",
                  color: "#f8fafc",
                }}
              >
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.45rem",
                    padding: "0.32rem 0.75rem",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.12)",
                    border: "1px solid rgba(255,255,255,0.15)",
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    marginBottom: "0.9rem",
                  }}
                >
                  <span>Teacher</span>
                  <span style={{ color: "#fbbf24" }}>Help</span>
                </div>

                <h2 style={{ margin: 0, color: "#ffffff" }}>How To Use The Dashboard</h2>
                <p style={{ margin: "0.55rem 0 0", color: "rgba(226, 232, 240, 0.92)", lineHeight: 1.6 }}>
                  A quick guide for marks entry, saving, PDF generation, account settings, and password recovery.
                </p>
              </div>

              <div style={{ padding: "1.35rem 1.5rem 1.5rem", background: "linear-gradient(180deg, #fffbeb 0%, #f8fafc 100%)" }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: "0.9rem",
                    marginBottom: "1rem",
                  }}
                >
                  {[
                    {
                      title: "1. Select Assignment",
                      body: "Click the correct class, stream, subject, and paper from the assignments table before entering any marks.",
                    },
                    {
                      title: "2. Enter Scores",
                      body: "Fill learner scores using the allowed score ranges shown in the table. Use Present or Missed correctly for each learner.",
                    },
                    {
                      title: "3. Save & Review",
                      body: "Click Save Marks after checking the rows. The system stores the marks for that assignment.",
                    },
                    {
                      title: "4. Generate PDF",
                      body: "Use Download PDF to open a printable marks sheet for the currently selected assignment and term.",
                    },
                  ].map((item) => (
                    <div
                      key={item.title}
                      style={{
                        borderRadius: "18px",
                        border: "1px solid rgba(245, 158, 11, 0.16)",
                        background: "#ffffff",
                        padding: "1rem 1.05rem",
                        boxShadow: "0 14px 28px rgba(15, 23, 42, 0.05)",
                      }}
                    >
                      <div style={{ color: "#92400e", fontWeight: 900, marginBottom: "0.45rem" }}>{item.title}</div>
                      <div style={{ color: "#334155", lineHeight: 1.65 }}>{item.body}</div>
                    </div>
                  ))}
                </div>

                <div
                  style={{
                    border: "1px solid rgba(148, 163, 184, 0.18)",
                    borderRadius: "20px",
                    padding: "1rem 1.05rem",
                    background: "#ffffff",
                    boxShadow: "0 16px 28px rgba(15, 23, 42, 0.05)",
                    display: "grid",
                    gap: "0.95rem",
                  }}
                >
                  <div>
                    <div style={{ color: "#0284c7", fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.12em", fontSize: "0.72rem" }}>
                      Marks Guidelines
                    </div>
                    <div style={{ color: "#334155", lineHeight: 1.7, marginTop: "0.35rem" }}>
                      Select the right assignment first. Enter scores carefully based on the score limits for that column. If a learner did not do the assessment,
                      mark them as <strong>Missed</strong> instead of leaving the cell empty.
                    </div>
                  </div>

                  <div>
                    <div style={{ color: "#0284c7", fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.12em", fontSize: "0.72rem" }}>
                      Settings
                    </div>
                    <div style={{ color: "#334155", lineHeight: 1.7, marginTop: "0.35rem" }}>
                      Use the <strong>Settings</strong> button to fix your teacher name, change your password, or update your teacher email whenever needed. Changes are saved directly on your account.
                    </div>
                  </div>

                  <div>
                    <div style={{ color: "#0284c7", fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.12em", fontSize: "0.72rem" }}>
                      Forgot Password
                    </div>
                    <div style={{ color: "#334155", lineHeight: 1.7, marginTop: "0.35rem" }}>
                      If you lose your password, use <strong>Forgot Password</strong> on the teacher login page. A reset code is sent to your email, and you can use it to
                      open the password reset flow safely.
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "1rem" }}>
                  <button className="primary-btn" type="button" onClick={() => setShowHelpModal(false)}>
                    Close Help
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {pendingMissedConfirmation && (
          <div
            className="modal-backdrop"
            style={{
              zIndex: 10020,
              padding: "1rem 1rem 6.5rem",
              overflowY: "auto",
              alignItems: "flex-start",
              WebkitOverflowScrolling: "touch",
            }}
          >
            <div
              className="modal-card"
              style={{
                maxWidth: "680px",
                width: "min(680px, 100%)",
                margin: "0 auto",
                maxHeight: "none",
              }}
            >
              <h2>{selectedAssignment?.isAlevel ? "Confirm Missed Assessments" : "Confirm Missed AOIs"}</h2>
              <p style={{ marginTop: "-0.15rem", marginBottom: "1rem", color: "#475569", lineHeight: 1.6 }}>
                {selectedAssignment?.isAlevel
                  ? "Some learners do not have scores in the MID or EOT columns you are saving. If you continue, they will be marked as missed for those assessments."
                  : "Some learners do not have scores in the AOI columns you are saving. If you continue, they will be marked as missed for those AOIs."}
              </p>

              <div style={{ display: "grid", gap: "0.85rem", marginBottom: "1rem" }}>
                {pendingMissedConfirmation.map(({ aoi, learners }) => (
                  <div key={aoi} style={{ border: "1px solid rgba(148, 163, 184, 0.25)", borderRadius: "16px", padding: "0.9rem 1rem", background: "rgba(248, 250, 252, 0.92)" }}>
                    <div style={{ fontWeight: 800, color: "#0f172a", marginBottom: "0.45rem" }}>{formatColumnLabel(aoi)}</div>
                    <div style={{ color: "#334155", lineHeight: 1.6 }}>
                      {learners.map((learner) => learner.name).join(", ")}
                    </div>
                  </div>
                ))}
              </div>

              <div
                className="panel-alert"
                style={{
                  marginBottom: "1rem",
                  background: "rgba(245, 158, 11, 0.12)",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
                  color: "#92400e",
                  lineHeight: 1.65,
                }}
              >
                {selectedAssignment?.isAlevel
                  ? "If you mark these learners as missed, those missed assessments will appear as missed in A-Level reports, downloads and summaries."
                  : "If you mark these learners as missed, those missed AOIs will count as incomplete in end-of-term reports. Learners with missed AOIs will not qualify for class or stream position ranking."}
              </div>

              <div className="panel-alert" style={{ marginBottom: "1rem" }}>
                Choose <strong>Mark Missed And Save</strong> to complete the save, or <strong>Go Back</strong> to return to the table and fill the missing scores before saving.
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem", flexWrap: "wrap" }}>
                <button
                  className="ghost-btn"
                  onClick={() => {
                    setPendingMissedConfirmation(null);
                    setMarksError("Save cancelled. Fill the empty AOI cells or confirm them as missed.");
                  }}
                >
                  Go Back
                </button>

                <button
                  className="primary-btn"
                  disabled={marksSaving}
                  onClick={() => handleSaveMarks({ confirmedMissing: true })}
                >
                  {marksSaving ? "Saving…" : "Mark Missed And Save"}
                </button>
              </div>
            </div>
          </div>
        )}

        {showMarksSavedModal && (
          <div
            className="modal-backdrop"
            style={{
              zIndex: 10020,
              padding: "1rem 1rem 5rem",
              overflowY: "auto",
              alignItems: "flex-start",
              WebkitOverflowScrolling: "touch",
            }}
          >
            <div
              className="modal-card"
              style={{ maxWidth: "520px", width: "min(520px, 100%)", margin: "0 auto" }}
            >
              <h2>Marks Saved</h2>
              <div
                style={{
                  border: "1px solid rgba(34, 197, 94, 0.28)",
                  background: "rgba(240, 253, 244, 0.95)",
                  color: "#14532d",
                  borderRadius: "16px",
                  padding: "0.95rem 1rem",
                  lineHeight: 1.6,
                  marginBottom: "1rem",
                }}
              >
                Marks have been saved successfully for <strong>{marksSavedSummary?.assignmentLabel || getAssignmentDisplayLabel(selectedAssignment)}</strong> in{" "}
                <strong>{marksSavedSummary?.term || marksTerm}</strong>, <strong>{marksSavedSummary?.year || marksYear}</strong>.
              </div>

              {marksSavedSummary && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                    gap: "0.75rem",
                    marginBottom: "1rem",
                  }}
                >
                  {[
                    { label: "Learners Updated", value: marksSavedSummary.updatedLearners },
                    { label: "Missed Recorded", value: marksSavedSummary.missedRecorded },
                    { label: "Columns Saved", value: marksSavedSummary.savedColumns?.join(", ") || "—" },
                    { label: "Saved At", value: formatDateTime(marksSavedSummary.savedAt) },
                  ].map((item) => (
                    <div
                      key={item.label}
                      style={{
                        border: "1px solid rgba(148, 163, 184, 0.18)",
                        background: "rgba(248, 250, 252, 0.94)",
                        borderRadius: "14px",
                        padding: "0.8rem 0.9rem",
                      }}
                    >
                      <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "#0284c7", fontWeight: 800 }}>
                        {item.label}
                      </div>
                      <div style={{ marginTop: "0.35rem", color: "#0f172a", fontWeight: 800, lineHeight: 1.5 }}>
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button className="primary-btn" onClick={() => setShowMarksSavedModal(false)}>
                  Okay
                </button>
              </div>
            </div>
          </div>
        )}

        {selectedAssignment &&
          isMobileTable &&
          !pendingMissedConfirmation &&
          !showMarksSavedModal &&
          !promptVisible &&
          !showChangePassword &&
          !showHelpModal && (
          <div
            style={{
              position: "fixed",
              left: "0.8rem",
              right: "0.8rem",
              bottom: "0.8rem",
              zIndex: 80,
              borderRadius: "22px",
              padding: "0.8rem",
              background: "linear-gradient(135deg, rgba(15, 23, 42, 0.96), rgba(2, 6, 23, 0.96))",
              border: "1px solid rgba(56, 189, 248, 0.22)",
              boxShadow: "0 24px 50px rgba(2, 6, 23, 0.42)",
              backdropFilter: "blur(14px)",
            }}
          >
            <div style={{ color: "#cbd5e1", fontSize: "0.78rem", marginBottom: "0.65rem", textAlign: "center" }}>
              {getAssignmentDisplayLabel(selectedAssignment)} • {marksTerm} {marksYear}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
              <button className="secondary-btn" onClick={handleDownloadPDF} style={{ width: "100%" }}>
                Download PDF
              </button>
              <button
                className="primary-btn"
                style={{ width: "100%" }}
                disabled={saveButtonDisabled}
                onClick={handleSaveMarks}
              >
                {marksSaving ? "Saving…" : "Save Marks"}
              </button>
            </div>
          </div>
        )}

        <footer
          style={{
            marginTop: "2rem",
            paddingTop: "1rem",
            paddingBottom: "0.4rem",
            borderTop: "1px solid rgba(148, 163, 184, 0.16)",
            textAlign: "center",
            fontSize: "0.78rem",
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "rgba(148, 163, 184, 0.88)",
          }}
        >
          &copy; SPESS ARK {currentCalendarYear}
        </footer>
      </main>
    </div>
  );
}
