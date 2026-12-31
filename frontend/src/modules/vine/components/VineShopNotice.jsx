import { useState } from 'react';
import { Link } from 'react-router-dom';
import './VineShopNotice.css';

export default function VineShopNotice({ userId }) {
  const storageKey = `vine_shop_intro_v1:${userId}`;
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey) === 'seen'; } catch { return false; }
  });
  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(storageKey, 'seen'); } catch { /* Hide for this visit if storage is unavailable. */ }
  };
  if (!userId || dismissed) return null;
  return <aside className="vine-shop-notice" aria-labelledby="vine-shop-notice-title">
    <button type="button" className="vine-shop-notice-close" onClick={dismiss} aria-label="Dismiss Vine Shop announcement">×</button>
    <span className="vine-shop-notice-kicker">NEW IN VINE</span>
    <h2 id="vine-shop-notice-title"><span aria-hidden="true">🛍️</span> Your points can go shopping.</h2>
    <p>Vine Shop is here! Every 10 leaderboard points earns <strong>VC$10</strong>. Open Games → Vine Shop to spend your balance.</p>
    <p className="vine-shop-notice-item"><span aria-hidden="true">🔪</span> First drop: <strong>Super Knife · VC$3,000</strong><br />Three rounds of double fruit-slicing points.</p>
    <Link to="/vine/games?shop=1" onClick={dismiss}>Explore Vine Shop <span aria-hidden="true">→</span></Link>
  </aside>;
}
