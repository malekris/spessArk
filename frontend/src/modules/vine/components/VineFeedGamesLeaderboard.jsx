import VineGamesRank from './VineGamesRank';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './VineFeedGamesLeaderboard.css';
import VineGamesVerifiedBadge from './VineGamesVerifiedBadge';

const API = import.meta.env.VITE_API_BASE || 'http://localhost:5001';
const GAMES = { word: 'Vine Word · wins', memory: 'Memory Garden · level', runner: 'Vine Runner · points', merge: 'Vine Merge · points', scramble: 'Word Scramble · level', warfare: 'Vine Warfare · levels', garden: 'Garden Builder · points', slice: 'Fruit Slice · journey points', survival: 'SPESS Survival · points', stack: 'Vine Stack · floors', hoops: 'Vine Hoops · points', blocks: 'Vine Blocks · points' };
const formatScore = (score) => Number(score || 0).toLocaleString();
const avatarInitial = (entry) => String(entry.display_name || entry.username || '?').trim().charAt(0).toUpperCase() || '?';

export default function VineFeedGamesLeaderboard({ token }) {
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    fetch(`${API}/api/vine/games/leaderboard`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' })
      .then((response) => { if (!response.ok) throw new Error('Could not load scores'); return response.json(); })
      .then((data) => { setEntries(Array.isArray(data.entries) ? data.entries : []); setStatus('ready'); })
      .catch((error) => { if (error.name !== 'AbortError') setStatus('error'); });
    return () => controller.abort();
  }, [token, retry]);
  return <section className="vine-feed-games-board" aria-labelledby="feed-games-heading">
    <div className="vine-feed-games-head"><div><span>VINE GAMES · TOP 3</span><h2 id="feed-games-heading">Arcade leaderboard 🏆</h2><p>Leading the way around Vine</p></div><Link to="/vine/games">View all <span aria-hidden="true">→</span></Link></div>
    {status === 'loading' ? <p className="vine-feed-games-state" role="status">Loading scores…</p> : status === 'error' ? <p className="vine-feed-games-state" role="status">Couldn’t load scores. <button type="button" onClick={() => setRetry((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-feed-games-state">No scores yet. <Link to="/vine/games">Be the first to play →</Link></p> : <ol className="vine-feed-games-list">{entries.slice(0, 3).map((entry, index) => <li key={entry.username} className={`vine-feed-games-place-${index + 1}`}><span className="vine-feed-games-rank" aria-label={`Rank ${index + 1}`}>{index + 1}</span><Link className="vine-feed-games-player" to={`/vine/u/${encodeURIComponent(entry.username)}`}><span className={`vine-feed-games-avatar${entry.avatar_url ? '' : ' is-default'}`}>{entry.avatar_url ? <img src={/^https?:\/\//i.test(entry.avatar_url) ? entry.avatar_url : `${API}${entry.avatar_url.startsWith('/') ? '' : '/'}${entry.avatar_url}`} alt="" /> : <><span aria-hidden="true">🌿</span><strong aria-hidden="true">{avatarInitial(entry)}</strong></>}</span><span><span className="vine-games-player-name"><strong>{entry.display_name || entry.username || 'Vine player'}</strong><VineGamesVerifiedBadge player={entry} /><VineGamesRank score={entry.score} /></span><small>@{entry.username}</small></span></Link><span className="vine-feed-games-score"><strong>{formatScore(entry.score)}</strong><small>{entry.game === 'all' ? 'Total arcade points' : GAMES[entry.game] || 'score'}</small></span></li>)}</ol>}
    <p className="vine-feed-games-note">Lifetime points earned across all Vine Games.</p>
  </section>;
}
