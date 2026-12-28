import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useVineAuthTheme } from "../utils/authTheme";
import "./VineEntrySplash.css";
import controllerImage from "../../../assets/vine-games-promo.jpg";
import feedImage from "../../../assets/vine-splash-feed.jpg";
import communityImage from "../../../assets/vine-splash-community.jpg";
import conversationImage from "../../../assets/vine-splash-chat.jpg";

const VINE_ENTRY_SPLASH_MS = 6000;

export default function VineEntrySplash() {
  const navigate = useNavigate();
  const authTheme = useVineAuthTheme();
  const [searchParams] = useSearchParams();
  const [timeLeftMs, setTimeLeftMs] = useState(VINE_ENTRY_SPLASH_MS);

  const nextTarget = useMemo(() => {
    const requested = String(searchParams.get("next") || "/vine/login").trim();
    return requested.startsWith("/vine/") ? requested : "/vine/login";
  }, [searchParams]);

  useEffect(() => {
    const startedAt = Date.now();
    const intervalId = window.setInterval(() => {
      setTimeLeftMs(Math.max(0, VINE_ENTRY_SPLASH_MS - (Date.now() - startedAt)));
    }, 100);

    const timeoutId = window.setTimeout(() => {
      navigate(nextTarget, { replace: true });
    }, VINE_ENTRY_SPLASH_MS);

    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(timeoutId);
    };
  }, [navigate, nextTarget]);

  useEffect(() => { document.title = "Welcome to Vine"; }, []);

  const openFeature = (target) => {
    const token = localStorage.getItem("vine_token");
    navigate(token ? target : `/vine/login?redirect=${encodeURIComponent(target)}`, { replace: true });
  };
  const secondsLeft = Math.max(1, Math.ceil(timeLeftMs / 1000));

  return (
    <main
      className={`vine-entry-splash vine-entry-effect-${authTheme.effect_preset}`}
      style={{
        "--vine-entry-duration": `${VINE_ENTRY_SPLASH_MS}ms`,
      }}
    >
      <div className="vine-entry-shell">
        <header className="vine-entry-brand"><span aria-hidden="true">🌱</span><span>Vine<small>St. Phillip&apos;s community</small></span></header>
        <div className="vine-entry-layout">
          <section className="vine-entry-welcome">
            <h1>Your people.<br /><em>Your Vine.</em></h1>
            <p>Share your moments, find your community, and keep the conversations going. There’s a little something for everyone here.</p>
            <button className="vine-entry-continue" type="button" onClick={() => navigate(nextTarget, { replace: true })}>Continue to Vine <span aria-hidden="true">→</span></button>
          </section>

          <section className="vine-entry-features" aria-label="Explore Vine">
            <button className="vine-entry-feature" type="button" onClick={() => openFeature("/vine/feed")}>
              <span className="vine-entry-feature-icon" aria-hidden="true">🌿</span>
              <span className="vine-entry-feature-title">Your feed <span aria-hidden="true">↗</span></span>
              <span className="vine-entry-feature-copy">Fresh stories, shared moments, and voices you know.</span>
              <img className="vine-entry-feature-image" src={feedImage} alt="" decoding="async" />
            </button>
            <button className="vine-entry-feature" type="button" onClick={() => openFeature("/vine/communities")}>
              <span className="vine-entry-feature-icon" aria-hidden="true">🫶</span>
              <span className="vine-entry-feature-title">Communities <span aria-hidden="true">↗</span></span>
              <span className="vine-entry-feature-copy">Find your people. Learn, share, and grow together.</span>
              <img className="vine-entry-feature-image" src={communityImage} alt="" decoding="async" />
            </button>
            <button className="vine-entry-feature" type="button" onClick={() => openFeature("/vine/dms")}>
              <span className="vine-entry-feature-icon" aria-hidden="true">💬</span>
              <span className="vine-entry-feature-title">Conversations <span aria-hidden="true">↗</span></span>
              <span className="vine-entry-feature-copy">A quick hello or a proper catch-up. Stay close.</span>
              <img className="vine-entry-feature-image" src={conversationImage} alt="" decoding="async" />
            </button>
            <button className="vine-entry-feature" type="button" onClick={() => openFeature("/vine/games")}>
              <span className="vine-entry-feature-icon" aria-hidden="true">🎮</span>
              <span className="vine-entry-feature-title">Vine Games <span aria-hidden="true">↗</span></span>
              <span className="vine-entry-feature-copy">Take a play break, challenge a friend, and beat your best.</span>
              <img className="vine-entry-feature-image" src={controllerImage} alt="" decoding="async" />
            </button>
          </section>
        </div>
        <footer className="vine-entry-footer">
          <span>Taking you to Vine in {secondsLeft}s</span>
          <div className="vine-entry-progress" aria-hidden="true"><span /></div>
        </footer>
      </div>
    </main>
  );
}
