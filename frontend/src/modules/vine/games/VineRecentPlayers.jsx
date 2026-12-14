import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './VineRecentPlayers.css';

const API = import.meta.env.VITE_API_BASE || 'http://localhost:5001';
const GAMES = { word: ['🔤', 'Vine Word'], memory: ['🌼', 'Memory Garden'], runner: ['🏃', 'Vine Runner'], merge: ['🍃', 'Vine Merge'], scramble: ['🔠', 'Word Scramble'], warfare: ['🎯', 'Vine Warfare'], garden: ['🌱', 'Garden Builder'], slice: ['🍉', 'Fruit Slice'], stack: ['🧱', 'Vine Stack'], hoops: ['🏀', 'Vine Hoops'], blocks: ['🧩', 'Vine Blocks'], 'multi-archery': ['🏹', 'Vine Archery'], 'multi-penalty': ['⚽', 'Penalty Shootout'], 'multi-word': ['🔠', 'Word Duel'] };

export default function VineRecentPlayers({ token }) {
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading'); setError('');
    fetch(`${API}/api/vine/games/recent-plays`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' })
      .then((response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { setEntries(data.entries || []); setCursor(data.nextCursor); setStatus('ready'); })
      .catch((err) => { if (err.name !== 'AbortError') { setError('Couldn’t load recent players.'); setStatus('error'); } });
    return () => controller.abort();
  }, [token, revision]);
  const loadMore = async () => {
    setStatus('more'); setError('');
    try {
      const response = await fetch(`${API}/api/vine/games/recent-plays?before=${encodeURIComponent(cursor)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setEntries((current) => [...current, ...(data.entries || [])]); setCursor(data.nextCursor); setStatus('ready');
    } catch { setError('Couldn’t load more players. Please try again.'); setStatus('ready'); }
  };
  return <section className="vine-recent-plays" aria-labelledby="vine-recent-plays-title">
    <div className="vine-recent-plays-header"><div><span>AROUND THE ARCADE</span><h2 id="vine-recent-plays-title">Recent players 🌿</h2><p>See who’s been playing, one game at a time.</p></div><button type="button" onClick={() => setRevision((value) => value + 1)} disabled={status === 'loading' || status === 'more'}>↻ Refresh</button></div>
    {status === 'loading' ? <p role="status">Loading recent players…</p> : status === 'error' ? <p role="status">{error} <button type="button" className="vine-recent-retry" onClick={() => setRevision((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-recent-empty">No visible plays recorded yet. Open a solo game, then return here and refresh.</p> : <ol className="vine-recent-list">{entries.map((entry) => { const [icon, game] = GAMES[entry.game] || ['🎮', 'Vine Games']; const date = new Date(entry.played_at); return <li key={entry.id}><Link to={`/vine/u/${encodeURIComponent(entry.username)}`} className="vine-recent-player"><span className="vine-recent-avatar">{entry.avatar_url ? <img src={/^https?:\/\//i.test(entry.avatar_url) ? entry.avatar_url : `${API}${entry.avatar_url.startsWith('/') ? '' : '/'}${entry.avatar_url}`} alt="" /> : (entry.display_name || entry.username || '?').charAt(0).toUpperCase()}</span><span><strong>{entry.display_name || entry.username}</strong><small>@{entry.username}{Number(entry.only_you) === 1 ? ' · Only you' : ''}</small></span></Link><div className="vine-recent-game"><span aria-hidden="true">{icon}</span><span><strong>{game}</strong><small>{Number.isNaN(date.getTime()) ? 'Recently' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</small></span></div></li>; })}</ol>}
    {error && status === 'ready' && <p role="status">{error}</p>}{cursor && <button type="button" className="vine-recent-more" disabled={status === 'more'} onClick={loadMore}>{status === 'more' ? 'Loading…' : 'Show more'}</button>}
    <p className="vine-recent-note">Solo games appear when opened; multiplayer matches appear after a player’s first move. Activity starts with this feature. You can see your own activity; other players’ privacy settings and blocks are respected.</p>
  </section>;
}
