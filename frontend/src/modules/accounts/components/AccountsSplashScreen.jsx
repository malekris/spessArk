import { useEffect } from "react";
import schoolBadge from "../../../assets/badge.png";
import accountsBackdrop from "../../../assets/newloginpic.jpeg";
import "./AccountsSplashScreen.css";

const MINIMUM_ACCOUNTS_SPLASH_MS = 5000;

export default function AccountsSplashScreen({ durationMs, onFinish }) {
  const safeDuration = Number.isFinite(Number(durationMs))
    ? Math.max(MINIMUM_ACCOUNTS_SPLASH_MS, Number(durationMs))
    : MINIMUM_ACCOUNTS_SPLASH_MS;

  useEffect(() => {
    if (typeof onFinish !== "function") return undefined;
    const timer = window.setTimeout(onFinish, safeDuration);
    return () => window.clearTimeout(timer);
  }, [onFinish, safeDuration]);

  return (
    <div
      className="accounts-splash"
      role="status"
      aria-live="polite"
      aria-label="Loading SPESS Accounts"
      style={{
        "--accounts-splash-image": `url("${accountsBackdrop}")`,
        "--accounts-splash-duration": `${safeDuration}ms`,
      }}
    >
      <main className="accounts-splash-shell">
        <div className="accounts-splash-masthead">
          <div className="accounts-splash-mark">
            <img src={schoolBadge} alt="" />
          </div>
          <div>
            <span>Finance Office</span>
            <h1>SPESS Accounts</h1>
          </div>
        </div>

        <div className="accounts-splash-rule" aria-hidden="true"><span /></div>

        <div className="accounts-splash-status">
          <div className="accounts-splash-ledger" aria-hidden="true">
            <i /><i /><i /><i />
          </div>
          <div>
            <strong>Opening accounts workspace</strong>
            <span>Preparing the finance register...</span>
          </div>
        </div>

        <div className="accounts-splash-progress" aria-hidden="true"><span /></div>

        <footer>
          <span>St. Phillip&apos;s Equatorial Secondary School</span>
          <b>Secure finance portal</b>
        </footer>
      </main>
    </div>
  );
}
