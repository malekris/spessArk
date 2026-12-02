import { Link } from "react-router-dom";
import "./SpessMailComingSoon.css";

export default function SpessMailComingSoon() {
  return (
    <main className="spess-mail-coming-soon">
      <div className="spess-mail-canopy spess-mail-canopy-left" aria-hidden="true" />
      <div className="spess-mail-canopy spess-mail-canopy-right" aria-hidden="true" />

      <section className="spess-mail-card" aria-labelledby="spess-mail-title">
        <span className="spess-mail-kicker"><span aria-hidden="true">✉</span> SPESS MAIL</span>
        <div className="spess-mail-leaf" aria-hidden="true">🌿</div>
        <p className="spess-mail-eyebrow">A new branch of SPESS Vine</p>
        <h1 id="spess-mail-title">Coming soon.</h1>
        <p>
          A calmer, more connected school inbox is taking root. SPESS MAIL will make it easier to keep up with the messages that matter.
        </p>
        <Link to="/" className="spess-mail-home-link">Back to homepage <span aria-hidden="true">→</span></Link>
      </section>
    </main>
  );
}
