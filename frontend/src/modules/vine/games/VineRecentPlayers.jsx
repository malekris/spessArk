import { isSoloGameAvailable } from './gameAvailability';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './VineRecentPlayers.css';
import { groupRecentPlays, relativePlayTime } from './recentPlayersUtils';
import VineGamesVerifiedBadge from '../components/VineGamesVerifiedBadge';

const API = import.meta.env.VITE_API_BASE || 'http://localhost:5001';
const GAMES = { word: ['🔤', 'Vine Word'], memory: ['🌼', 'Memory Garden'], runner: ['🏃', 'Vine Runner'], merge: ['🍃', 'Vine Merge'], scramble: ['🔠', 'Word Scramble'], warfare: ['🎯', 'Vine Warfare'], garden: ['🌱', 'Garden Builder'], slice: ['🍉', 'Fruit Slice'], survival: ['🧟', 'SPESS Survival'], stack: ['🧱', 'Vine Stack'], hoops: ['🏀', 'Vine Hoops'], blocks: ['🧩', 'Vine Blocks'], 'multi-archery': ['🏹', 'Vine Archery'], 'multi-penalty': ['⚽', 'Penalty Shootout'], 'multi-word': ['🔠', 'Word Duel'] };

export default function VineRecentPlayers({ token, onOpenGame }) {
  const [filter, setFilter] = useState('all');
  const [expandedTime, setExpandedTime] = useState(null);
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [livePlayers, setLivePlayers] = useState([]);
  useEffect(() => {
    let active = true;
    const refreshLivePlayers = () => fetch(`${API}/api/vine/games/now-playing`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { if (active) setLivePlayers(data.players || []); })
      .catch(() => {});
    void refreshLivePlayers();
    const interval = window.setInterval(refreshLivePlayers, 15000);
    return () => { active = false; window.clearInterval(interval); };
  }, [token, revision]);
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
  const groups = groupRecentPlays(entries);
  const hiddenActivity = entries.find((entry) => Number(entry.only_you) === 1);
  const visibleGroups = filter === 'all' ? groups : groups.filter((entry) => entry.game === filter);
  const playerCount = new Set(entries.map((entry) => entry.username)).size;
  const gameCount = new Set(entries.map((entry) => entry.game)).size;
  const availableGames = Object.entries(GAMES).filter(([key]) => entries.some((entry) => entry.game === key));
  const liveRows = livePlayers.map((player) => {
    const [icon, gameName] = GAMES[player.game] || ['🎮', 'Vine Games'];
    const avatar = player.avatar_url ? (/^https?:\/\//i.test(player.avatar_url) ? player.avatar_url : `${API}${player.avatar_url.startsWith('/') ? '' : '/'}${player.avatar_url}`) : '';
    return <li key={player.user_id}><Link to={`/vine/u/${encodeURIComponent(player.username)}`} className="vine-recent-player"><span className="vine-recent-avatar">{avatar ? <img src={avatar} alt="" /> : (player.display_name || player.username || '?').charAt(0).toUpperCase()}</span><span><span className="vine-games-player-name"><strong>{player.display_name || player.username}</strong><VineGamesVerifiedBadge player={player} /></span><small>@{player.username}</small></span></Link><div className="vine-live-game"><span aria-hidden="true">{icon}</span><span><strong>Playing {gameName}</strong><small>{player.level ? `Level ${player.level} · ` : ''}<i /> LIVE NOW</small></span></div></li>;
  });
  return <section className="vine-recent-plays" aria-labelledby="vine-recent-plays-title">
    <div className="vine-recent-plays-header"><div><span>AROUND THE ARCADE</span><h2 id="vine-recent-plays-title">Recent players 🌿</h2><p>See who’s been playing, one game at a time.</p></div><button type="button" onClick={() => setRevision((value) => value + 1)} disabled={status === 'loading' || status === 'more'}>↻ Refresh</button></div>
    {liveRows.length > 0 && <section className="vine-live-now" aria-label="Players in the arcade right now"><div><span className="vine-live-pulse" /> LIVE IN THE ARCADE <small>{liveRows.length} playing</small></div><ol>{liveRows}</ol></section>}
    {status === 'loading' ? <p role="status">Loading recent players…</p> : status === 'error' ? <p role="status">{error} <button type="button" className="vine-recent-retry" onClick={() => setRevision((value) => value + 1)}>Try again</button></p> : entries.length === 0 ? <p className="vine-recent-empty">No visible plays recorded yet. Open a solo game, then return here and refresh.</p> : <>
      <div className="vine-recent-toolbar">
        <p className="vine-recent-summary"><strong>{playerCount}</strong> {playerCount === 1 ? 'player' : 'players'} · <strong>{gameCount}</strong> {gameCount === 1 ? 'game' : 'games'} <span>in loaded activity</span></p>
        <label>Game <select value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">All games</option>{availableGames.map(([key, [, title]]) => <option value={key} key={key}>{title}</option>)}</select></label>
      </div>
      {hiddenActivity && <p className="vine-recent-note" role="status">Your game activity is visible only to you{hiddenActivity.visibility_reason ? ` because ${hiddenActivity.visibility_reason}` : ' under your current privacy settings'}. <Link to="/vine/settings">Review privacy settings</Link></p>}
      {visibleGroups.length === 0 ? <p>No loaded activity for this game. Show more to see older activity.</p> : <ol className="vine-recent-list">{visibleGroups.map((entry) => {
        const [icon, game] = GAMES[entry.game] || ['🎮', 'Vine Games'];
        const { relative, exact } = relativePlayTime(entry.played_at);
        const gameIsKnown = Boolean(GAMES[entry.game]);
        const gameIsAvailable = entry.game.startsWith('multi-') || isSoloGameAvailable(entry.game);
        const countLabel = entry.count > 1 ? `${entry.count} ${entry.game.startsWith('multi-') ? 'matches' : 'opens'}` : '';
        return <li key={entry.id}><Link to={`/vine/u/${encodeURIComponent(entry.username)}`} className="vine-recent-player"><span className="vine-recent-avatar">{entry.avatar_url ? <img src={/^https?:\/\//i.test(entry.avatar_url) ? entry.avatar_url : `${API}${entry.avatar_url.startsWith('/') ? '' : '/'}${entry.avatar_url}`} alt="" /> : (entry.display_name || entry.username || '?').charAt(0).toUpperCase()}</span><span><span className="vine-games-player-name"><strong>{entry.display_name || entry.username}</strong><VineGamesVerifiedBadge player={entry} /></span><small>@{entry.username}{Number(entry.only_you) === 1 ? ' · Only you' : ''}</small></span></Link><div className="vine-recent-game"><span aria-hidden="true">{icon}</span><span>{gameIsKnown ? <button type="button" className="vine-recent-game-link" disabled={!gameIsAvailable} onClick={() => onOpenGame(entry.game)} aria-label={gameIsAvailable ? `Open ${game}` : `${game} — Coming soon`}>{game}{gameIsAvailable ? ' →' : ' · Coming soon'}</button> : <strong>{game}</strong>}<small>{countLabel ? `${countLabel} · ` : ''}{exact ? <button type="button" className="vine-recent-time" title={exact} aria-label={`${exact}. Toggle exact time`} onClick={() => setExpandedTime(expandedTime === entry.id ? null : entry.id)}><time dateTime={entry.played_at}>{expandedTime === entry.id ? exact : relative}</time></button> : relative}</small></span></div></li>;
      })}</ol>}
    </>}
    {error && status === 'ready' && <p role="status">{error}</p>}{cursor && status !== 'loading' && <button type="button" className="vine-recent-more" disabled={status === 'more'} onClick={loadMore}>{status === 'more' ? 'Loading…' : 'Show more'}</button>}
    <p className="vine-recent-note">Solo games appear when opened; multiplayer matches appear after a player’s first move. Nearby repeats are grouped. The summary and filter cover loaded activity. You can see your own activity; other players’ privacy settings and blocks are respected.</p>
  </section>;
}
