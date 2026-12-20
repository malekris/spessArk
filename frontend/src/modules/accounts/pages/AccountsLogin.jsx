import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getRequestedSessionMode } from "../../../utils/deviceSession";
import { clearAccountsAuth, setAccountsAuth } from "../api";
import schoolBadge from "../../../assets/badge.png";
import accountsBackdrop from "../../../assets/newloginpic.jpeg";
import "../AccountsPortal.css";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:5001";

async function publicAccountsRequest(path, body) {
  const response = await fetch(`${API_BASE}/api/accounts${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message || "Accounts request failed");
  return payload;
}

const requestAccountsLoginLocation = () => new Promise((resolve) => {
  if (!navigator.geolocation) {
    resolve(null);
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => resolve({
      latitude: Number(position.coords.latitude.toFixed(7)),
      longitude: Number(position.coords.longitude.toFixed(7)),
      accuracy: Number(position.coords.accuracy.toFixed(2)),
    }),
    () => resolve(null),
    {
      enableHighAccuracy: false,
      // A first position fix can take longer than the permission prompt,
      // especially on mobile devices or when location services are waking up.
      timeout: 20000,
      maximumAge: 5 * 60 * 1000,
    }
  );
});

export default function AccountsLogin() {
  const navigate = useNavigate();
  const initialParams = new URLSearchParams(window.location.search);
  const [mode, setMode] = useState(initialParams.get("mode") === "reset" ? "reset" : "login");
  const [loginForm, setLoginForm] = useState({ username: "", password: "" });
  const [resetForm, setResetForm] = useState({
    email: initialParams.get("email") || "",
    code: "",
    password: "",
    confirmPassword: "",
  });
  const [resetCodeSent, setResetCodeSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(() => (
    new URLSearchParams(window.location.search).get("reason") === "idle-timeout"
      ? { type: "success", text: "You were signed out after being inactive." }
      : { type: "", text: "" }
  ));

  useEffect(() => {
    document.title = "SPESS Accounts | Login";
    // Entering the finance login is a fresh security boundary every time.
    clearAccountsAuth();
  }, []);

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setMessage({ type: "", text: "" });
  };

  const handleLogin = async (event) => {
    event.preventDefault();
    setMessage({ type: "", text: "" });
    if (!loginForm.username.trim() || !loginForm.password) {
      setMessage({ type: "error", text: "Enter the Owner username or bursar email and password." });
      return;
    }
    try {
      setLoading(true);
      const location = await requestAccountsLoginLocation();
      const body = await publicAccountsRequest("/login", {
        ...loginForm,
        session_mode: getRequestedSessionMode(),
        location,
      });
      setAccountsAuth(body.token, body.user);
      navigate("/ark/accounts", { replace: true });
    } catch (error) {
      setMessage({ type: "error", text: error.message || "Accounts login failed" });
    } finally {
      setLoading(false);
    }
  };

  const requestResetCode = async (event) => {
    event.preventDefault();
    setMessage({ type: "", text: "" });
    try {
      setLoading(true);
      const body = await publicAccountsRequest("/forgot-password", { email: resetForm.email });
      setResetCodeSent(true);
      setMessage({ type: "success", text: body.message });
    } catch (error) {
      setMessage({ type: "error", text: error.message || "Failed to send reset code" });
    } finally {
      setLoading(false);
    }
  };

  const resetPassword = async (event) => {
    event.preventDefault();
    setMessage({ type: "", text: "" });
    if (resetForm.password !== resetForm.confirmPassword) {
      setMessage({ type: "error", text: "The new passwords do not match." });
      return;
    }
    try {
      setLoading(true);
      const body = await publicAccountsRequest("/reset-password", {
        email: resetForm.email,
        code: resetForm.code,
        password: resetForm.password,
      });
      setResetForm({ email: "", code: "", password: "", confirmPassword: "" });
      setResetCodeSent(false);
      setMode("login");
      setMessage({ type: "success", text: body.message });
    } catch (error) {
      setMessage({ type: "error", text: error.message || "Failed to reset password" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <main
      className="accounts-login-page"
      style={{ "--accounts-login-image": `url("${accountsBackdrop}")` }}
    >
      <button type="button" className="accounts-back-button" onClick={() => navigate("/ark")}>
        <span aria-hidden="true">←</span>
        <span>SPESS ARK</span>
      </button>

      <section className="accounts-login-shell" aria-label="SPESS Accounts access">
        <div className="accounts-login-identity">
          <div className="accounts-login-brand">
            <div className="accounts-login-badge">
              <img src={schoolBadge} alt="St. Phillip's Equatorial Secondary School badge" />
            </div>
            <div>
              <span>Finance Office</span>
              <small>St. Phillip&apos;s Equatorial Secondary School</small>
            </div>
          </div>

          <div className="accounts-login-copy">
            <span>Accounts workspace</span>
            <h1>SPESS Accounts</h1>
            <p>Secure access for the school finance team.</p>
          </div>

          <div className="accounts-login-security">
            <span aria-hidden="true" />
            Protected staff access
          </div>
        </div>

        <div className="accounts-login-panel">
          <header className="accounts-login-panel-heading">
            <span>{mode === "login" ? "Welcome back" : "Account access"}</span>
            <h2>{mode === "login" ? "Sign in" : resetCodeSent ? "Set a new password" : "First login or reset"}</h2>
          </header>

          <div className="accounts-auth-modes" role="tablist" aria-label="Accounts access">
            <button type="button" role="tab" aria-selected={mode === "login"} className={mode === "login" ? "is-active" : ""} onClick={() => changeMode("login")}>Sign in</button>
            <button type="button" role="tab" aria-selected={mode === "reset"} className={mode === "reset" ? "is-active" : ""} onClick={() => changeMode("reset")}>First Login / Reset</button>
          </div>

          {mode === "login" ? <form onSubmit={handleLogin} className="accounts-login-form">
            <label><span>Owner Username or Bursar Email</span><input type="text" autoComplete="username" value={loginForm.username} onChange={(event) => setLoginForm((current) => ({ ...current, username: event.target.value }))} /></label>
            <label><span>Password</span><input type="password" autoComplete="current-password" value={loginForm.password} onChange={(event) => setLoginForm((current) => ({ ...current, password: event.target.value }))} /></label>
            {message.text ? <div className={`accounts-auth-message is-${message.type}`} role="status">{message.text}</div> : null}
            <button type="submit" className="accounts-primary-button" disabled={loading}>{loading ? "Opening Accounts..." : "Open Accounts"}</button>
          </form> : null}

          {mode === "reset" ? <form onSubmit={resetCodeSent ? resetPassword : requestResetCode} className="accounts-login-form">
            <label><span>Email</span><input type="email" autoComplete="email" readOnly={resetCodeSent} value={resetForm.email} onChange={(event) => setResetForm((current) => ({ ...current, email: event.target.value }))} /></label>
            {resetCodeSent ? <>
              <label><span>Six-Digit Code</span><input type="text" inputMode="numeric" pattern="[0-9]*" maxLength="6" autoComplete="one-time-code" value={resetForm.code} onChange={(event) => setResetForm((current) => ({ ...current, code: event.target.value.replace(/\D/g, "").slice(0, 6) }))} /></label>
              <label><span>New Password</span><input type="password" minLength="12" autoComplete="new-password" value={resetForm.password} onChange={(event) => setResetForm((current) => ({ ...current, password: event.target.value }))} /></label>
              <label><span>Confirm New Password</span><input type="password" minLength="12" autoComplete="new-password" value={resetForm.confirmPassword} onChange={(event) => setResetForm((current) => ({ ...current, confirmPassword: event.target.value }))} /></label>
            </> : null}
            {message.text ? <div className={`accounts-auth-message is-${message.type}`} role="status">{message.text}</div> : null}
            <button type="submit" className="accounts-primary-button" disabled={loading}>{loading ? "Please wait..." : resetCodeSent ? "Set New Password" : "Send Reset Code"}</button>
            {resetCodeSent ? <button type="button" className="accounts-auth-secondary" onClick={() => { setResetCodeSent(false); setMessage({ type: "", text: "" }); }}>Use another email</button> : null}
          </form> : null}
        </div>
      </section>
    </main>
  );
}
