import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import {
  getRequestedSessionMode,
  isMobileSessionDevice,
} from "../../../utils/deviceSession";
import {
  clearVineAuth,
  getRemainingVineSessionMs,
  getVineLastActivityAt,
  getVineToken,
  getVineUser,
  isVineTokenExpired,
  setVineLastActivityAt,
  touchVineActivity,
  VINE_SESSION_IDLE_MS,
  VINE_SESSION_WARNING_MS,
} from "../utils/vineAuth";
import { socket } from "../../../socket";
import "./VineProtectedRoute.css";
import VineShopNotice from "./VineShopNotice";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "input", "change"];
const SERVER_KEEPALIVE_MS = 4 * 60 * 1000;
const ACTIVE_KEEPALIVE_WINDOW_MS = 45 * 1000;
const KEEPALIVE_RETRY_MS = 60 * 1000;

const formatSessionCountdown = (totalSeconds) => {
  const safeSeconds = Math.max(0, Number(totalSeconds) || 0);
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
};

export default function VineProtectedRoute() {
  const location = useLocation();
  const persistentMobileSession = isMobileSessionDevice();
  const [status, setStatus] = useState("checking");
  const [requirementsChecked, setRequirementsChecked] = useState(false);
  const [birthdayMissing, setBirthdayMissing] = useState(false);
  const [activeNotice, setActiveNotice] = useState(null);
  const [acknowledgingNotice, setAcknowledgingNotice] = useState(false);
  const [noticeError, setNoticeError] = useState("");
  const [warningVisible, setWarningVisible] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(Math.ceil(VINE_SESSION_IDLE_MS / 1000));
  const [renewing, setRenewing] = useState(false);
  const [renewError, setRenewError] = useState("");
  const [keepaliveNotice, setKeepaliveNotice] = useState("");
  const lastActivityRef = useRef(getVineLastActivityAt() || Date.now());
  const lastPersistRef = useRef(0);
  const lastServerTouchRef = useRef(Date.now());
  const lastKeepaliveAttemptRef = useRef(0);
  const keepalivePendingRef = useRef(false);
  const keepaliveNoticeTimerRef = useRef(null);

  const forceLogout = useCallback(() => {
    clearVineAuth();
    socket.disconnect();
    setWarningVisible(false);
    setRenewError("");
    setKeepaliveNotice("");
    setRequirementsChecked(false);
    setBirthdayMissing(false);
    setActiveNotice(null);
    setAcknowledgingNotice(false);
    setNoticeError("");
    setStatus("denied");
  }, []);

  const showKeepaliveNotice = useCallback((message, duration = 1500) => {
    if (keepaliveNoticeTimerRef.current) {
      window.clearTimeout(keepaliveNoticeTimerRef.current);
      keepaliveNoticeTimerRef.current = null;
    }
    setKeepaliveNotice(message);
    if (duration > 0) {
      keepaliveNoticeTimerRef.current = window.setTimeout(() => {
        setKeepaliveNotice("");
        keepaliveNoticeTimerRef.current = null;
      }, duration);
    }
  }, []);

  const validateSession = useCallback(async () => {
    const token = getVineToken();
    const storedUser = getVineUser();
    const remainingMs = getRemainingVineSessionMs();

    if (
      !token ||
      !storedUser?.id ||
      isVineTokenExpired(token) ||
      (!persistentMobileSession && remainingMs <= 0)
    ) {
      forceLogout();
      return;
    }

    try {
      const res = await fetch(`${API}/api/vine/auth/session`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-SPESS-Session-Mode": getRequestedSessionMode(),
        },
      });

      if (!res.ok) {
        forceLogout();
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (data?.user) {
        localStorage.setItem("vine_user", JSON.stringify(data.user));
      }
      if (data?.token) {
        localStorage.setItem("vine_token", data.token);
      }

      const rememberedActivity = getVineLastActivityAt();
      const now = Date.now();
      if (persistentMobileSession || !rememberedActivity) {
        setVineLastActivityAt(now);
        lastPersistRef.current = now;
        lastActivityRef.current = now;
      } else {
        lastActivityRef.current = rememberedActivity;
        lastPersistRef.current = rememberedActivity;
      }
      lastServerTouchRef.current = now;

      setStatus("allowed");
    } catch {
      // Network hiccups should not instantly throw the user out.
      setStatus("allowed");
    }
  }, [forceLogout, persistentMobileSession]);

  const loadEntryRequirements = useCallback(async () => {
    const token = getVineToken();
    if (!token) {
      setRequirementsChecked(true);
      setBirthdayMissing(false);
      setActiveNotice(null);
      return;
    }

    try {
      const res = await fetch(`${API}/api/vine/users/me/preferences`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          forceLogout();
          return;
        }
        throw new Error("Failed to load preferences");
      }

      const prefs = await res.json().catch(() => ({}));
      const missingBirthday = !String(prefs?.date_of_birth || "").trim();
      const notice = prefs?.system_notice && prefs.system_notice.enabled !== false ? prefs.system_notice : null;
      setBirthdayMissing(missingBirthday);
      setActiveNotice(!missingBirthday && notice?.needs_ack ? notice : null);
      setNoticeError("");
    } catch (err) {
      console.warn("Vine entry requirement check failed:", err?.message || err);
      setBirthdayMissing(false);
      setActiveNotice(null);
    } finally {
      setRequirementsChecked(true);
    }
  }, [forceLogout]);

  const sendActivityKeepalive = useCallback(async () => {
    const token = getVineToken();
    if (!token || keepalivePendingRef.current) return;

    keepalivePendingRef.current = true;
    lastKeepaliveAttemptRef.current = Date.now();
    showKeepaliveNotice("Saving session…", 0);
    try {
      const res = await fetch(`${API}/api/vine/auth/activity`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          forceLogout();
        }
        return;
      }

      lastServerTouchRef.current = Date.now();
      lastKeepaliveAttemptRef.current = lastServerTouchRef.current;
      showKeepaliveNotice("Session kept alive");
    } catch {
      showKeepaliveNotice("");
      // Let the next active heartbeat retry instead of booting the user mid-work.
    } finally {
      keepalivePendingRef.current = false;
    }
  }, [forceLogout, showKeepaliveNotice]);

  useEffect(() => {
    validateSession();
  }, [validateSession]);

  useEffect(() => {
    if (status !== "allowed") return undefined;
    if (requirementsChecked) return undefined;
    loadEntryRequirements();
    return undefined;
  }, [loadEntryRequirements, requirementsChecked, status]);

  useEffect(() => () => {
    if (keepaliveNoticeTimerRef.current) {
      window.clearTimeout(keepaliveNoticeTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const handleBirthdaySaved = () => {
      setBirthdayMissing(false);
      setRequirementsChecked(false);
    };
    window.addEventListener("vine:birthday-updated", handleBirthdaySaved);
    return () => window.removeEventListener("vine:birthday-updated", handleBirthdaySaved);
  }, []);

  const handleAcknowledgeNotice = useCallback(async () => {
    const token = getVineToken();
    if (!token) {
      forceLogout();
      return;
    }

    try {
      setAcknowledgingNotice(true);
      setNoticeError("");
      const res = await fetch(`${API}/api/vine/system-notice/ack`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          forceLogout();
          return;
        }
        throw new Error("Failed to save system notice");
      }

      const now = touchVineActivity();
      lastActivityRef.current = now;
      lastPersistRef.current = now;
      setActiveNotice(null);
    } catch {
      setNoticeError("We could not save that yet. Please try again.");
    } finally {
      setAcknowledgingNotice(false);
    }
  }, [forceLogout]);

  useEffect(() => {
    if (status !== "allowed") return undefined;

    if (!persistentMobileSession) return undefined;

    const handleMobileVisibility = () => {
      if (document.visibilityState === "hidden") {
        setWarningVisible(false);
        setRenewError("");
        return;
      }

      const now = touchVineActivity();
      lastActivityRef.current = now;
      lastPersistRef.current = now;
      setSecondsRemaining(Math.ceil(VINE_SESSION_IDLE_MS / 1000));
      validateSession();
    };

    document.addEventListener("visibilitychange", handleMobileVisibility);
    return () => document.removeEventListener("visibilitychange", handleMobileVisibility);
  }, [persistentMobileSession, status, validateSession]);

  useEffect(() => {
    if (status !== "allowed") return undefined;

    const recordActivity = () => {
      if (warningVisible) return;
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastPersistRef.current > 10000) {
        setVineLastActivityAt(now);
        lastPersistRef.current = now;
      }
    };

    ACTIVITY_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, recordActivity, true);
    });

    const interval = window.setInterval(() => {
      if (persistentMobileSession && document.visibilityState === "hidden") return;

      const now = Date.now();
      const remainingMs = Math.max(0, VINE_SESSION_IDLE_MS - (now - lastActivityRef.current));
      setSecondsRemaining(Math.ceil(remainingMs / 1000));

      if (remainingMs <= 0) {
        forceLogout();
        return;
      }

      if (remainingMs <= VINE_SESSION_WARNING_MS) {
        setWarningVisible(true);
      } else {
        setWarningVisible(false);
        setRenewError("");
      }

      const hasRecentActivity = now - lastActivityRef.current <= ACTIVE_KEEPALIVE_WINDOW_MS;
      const serverTouchIsStale = now - lastServerTouchRef.current >= SERVER_KEEPALIVE_MS;
      const canRetryKeepalive = now - lastKeepaliveAttemptRef.current >= KEEPALIVE_RETRY_MS;
      if (!warningVisible && hasRecentActivity && serverTouchIsStale && canRetryKeepalive) {
        sendActivityKeepalive();
      }
    }, 1000);

    return () => {
      window.clearInterval(interval);
      ACTIVITY_EVENTS.forEach((eventName) => {
        window.removeEventListener(eventName, recordActivity, true);
      });
    };
  }, [forceLogout, persistentMobileSession, sendActivityKeepalive, status, warningVisible]);

  const handleRenewSession = useCallback(async () => {
    const token = getVineToken();
    if (!token) {
      forceLogout();
      return;
    }

    try {
      setRenewing(true);
      setRenewError("");

      const res = await fetch(`${API}/api/vine/auth/renew`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ session_mode: getRequestedSessionMode() }),
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          forceLogout();
          return;
        }
        throw new Error("Failed to renew session");
      }

      const data = await res.json().catch(() => ({}));
      if (data?.token) {
        localStorage.setItem("vine_token", data.token);
      }
      if (data?.user) {
        localStorage.setItem("vine_user", JSON.stringify(data.user));
      }

      const now = touchVineActivity();
      lastActivityRef.current = now;
      lastPersistRef.current = now;
      lastServerTouchRef.current = now;
      lastKeepaliveAttemptRef.current = now;
      setSecondsRemaining(Math.ceil(VINE_SESSION_IDLE_MS / 1000));
      setWarningVisible(false);
    } catch {
      setRenewError("We could not renew the session right now. Please try again.");
    } finally {
      setRenewing(false);
    }
  }, [forceLogout]);

  if (status === "checking") {
    return <div className="vine-auth-checking">Checking session...</div>;
  }

  if (status !== "allowed") {
    return (
      <Navigate
        to="/vine/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }

  if (!requirementsChecked) {
    return <div className="vine-auth-checking">Loading your Vine space...</div>;
  }

  const isBirthdayRoute = location.pathname === "/vine/birthday-required";
  const redirectTarget = `${location.pathname}${location.search}${location.hash}`;
  const safeBirthdayReturn =
    typeof location.state?.from === "string" &&
    location.state.from.startsWith("/vine/") &&
    location.state.from !== "/vine/birthday-required"
      ? location.state.from
      : "/vine/feed";

  if (birthdayMissing && !isBirthdayRoute) {
    return (
      <Navigate
        to="/vine/birthday-required"
        replace
        state={{ from: redirectTarget }}
      />
    );
  }

  if (!birthdayMissing && isBirthdayRoute) {
    return <Navigate to={safeBirthdayReturn} replace />;
  }

  return (
    <>
      <Outlet />
      {!birthdayMissing && !activeNotice && !warningVisible && <VineShopNotice key={getVineUser()?.id} userId={getVineUser()?.id} />}
      {keepaliveNotice && !warningVisible && !activeNotice ? (
        <div className="vine-session-toast" role="status" aria-live="polite">
          {keepaliveNotice}
        </div>
      ) : null}
      {activeNotice ? (
        <div className="vine-session-backdrop" role="presentation">
          <div className="vine-notice-modal" role="dialog" aria-modal="true" aria-labelledby="vine-notice-title">
            <div className="vine-notice-pill">New in Vine</div>
            <div className="vine-session-kicker">Heads up</div>
            <h2 id="vine-notice-title">{activeNotice.title || "A quick Vine update"}</h2>
            <p className="vine-notice-copy">
              {activeNotice.message || "We have made a few improvements across Vine. Tap okay to continue."}
            </p>
            {noticeError ? <div className="vine-session-error">{noticeError}</div> : null}
            <div className="vine-notice-actions">
              <button
                type="button"
                className="vine-notice-ok"
                onClick={handleAcknowledgeNotice}
                disabled={acknowledgingNotice}
              >
                {acknowledgingNotice ? "Saving..." : "Okay"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {warningVisible && !activeNotice && (
        <div className="vine-session-backdrop" role="presentation">
          <div className="vine-session-modal" role="dialog" aria-modal="true" aria-labelledby="vine-session-title">
            <div className="vine-session-countdown-pill" aria-live="polite">
              {formatSessionCountdown(secondsRemaining)}
            </div>
            <div className="vine-session-kicker">Security check</div>
            <h2 id="vine-session-title">Session about to expire</h2>
            <p>
              For your privacy, Vine signs you out after 1 hour of inactivity.
              Stay signed in to keep working.
            </p>
            <div className="vine-session-countdown">Time left: {formatSessionCountdown(secondsRemaining)}</div>
            {renewError ? <div className="vine-session-error">{renewError}</div> : null}
            <div className="vine-session-actions">
              <button type="button" className="vine-session-logout" onClick={forceLogout}>
                Log out now
              </button>
              <button type="button" className="vine-session-renew" onClick={handleRenewSession} disabled={renewing}>
                {renewing ? "Renewing..." : "Stay signed in"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
