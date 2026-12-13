import { useEffect, useState } from 'react';
import { getJwtPayload } from '../utils/vineAuth';
import VineArchery from './VineArchery';
import './VineMultiplayer.css';

const API = import.meta.env.VITE_API_BASE || 'http://localhost:5001';
const GAMES = { archery: ['🏹', 'Vine Archery', 'Three arrows per turn. Win the best of three sets.'], penalty: ['⚽', 'Penalty Shootout', 'Take turns shooting and saving penalties.'], word: ['🔠', 'Word Duel', 'Unscramble the same five words in five rounds.'] };

export default function VineMultiplayer({ token }) {
  const [selectedGame, setSelectedGame] = useState('archery');
  const [lobby, setLobby] = useState({ players: [], matches: [] });
  const [selectedMatch, setSelectedMatch] = useState(() => Number(new URLSearchParams(window.location.search).get('match')) || null);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [guess, setGuess] = useState('');
  const userId = Number(getJwtPayload(token)?.id);
  useEffect(() => {
    let stopped = false, timer, controller;
    const refresh = async () => {
      controller = new AbortController();
      try {
        const response = await fetch(`${API}/api/vine/games/multiplayer`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load the multiplayer lobby.');
        const data = await response.json();
        if (!stopped) { setLobby(data); setLoading(false); setMessage(''); }
      } catch (error) { if (!stopped && error.name !== 'AbortError') { setMessage(error.message || 'Connection lost. Retrying…'); setLoading(false); } }
      if (!stopped) timer = setTimeout(refresh, 4000);
    };
    refresh();
    return () => { stopped = true; clearTimeout(timer); controller?.abort(); };
  }, [token]);
  const post = async (path, body) => {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`${API}/api/vine/games/multiplayer${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Please try again.');
      if (data.match) setLobby((old) => ({ ...old, matches: old.matches.map((match) => match.id === data.match.id ? data.match : match) }));
      else setMessage('Invitation sent! Waiting for your opponent.');
      setGuess('');
    } catch (error) { setMessage(error.message || 'Connection lost. Please try again.'); }
    finally { setBusy(false); }
  };
  const match = lobby.matches.find((item) => item.id === selectedMatch);
  const action = (name, extra = {}) => post(`/${match.id}`, { action: name, ...extra });
  const state = match?.state;
  const yourTurn = state?.turn === userId;
  return <section className="vmulti">
    <div className="vmulti-intro"><span>PLAY TOGETHER</span><h2>Multiplayer 🌿</h2><p>Invite someone in the lobby and take turns. Keep Multiplayer open to appear online; your activity visibility setting still applies. Playing together requires two different Vine accounts.</p></div>
    {message && <p className="vmulti-message" role="status">{message}</p>}
    {match ? <div className="vmulti-match">
      <button className="vmulti-back" onClick={() => setSelectedMatch(null)}>← Lobby</button>
      <h3>{GAMES[match.game]?.[0]} {GAMES[match.game]?.[1]}</h3>
      {match.status === 'pending' ? <><p>{match.player1 === userId ? `Waiting for ${match.player2_name || 'your opponent'} to accept.` : `${match.player1_name || 'A player'} invited you to play.`}</p><div className="vmulti-actions">{match.player2 === userId && <button disabled={busy} onClick={() => action('accept')}>Accept invite</button>}<button disabled={busy} onClick={() => { action('decline'); setSelectedMatch(null); }}>{match.player1 === userId ? 'Cancel invite' : 'Decline'}</button></div></> : state && <>
        <div className="vmulti-score"><div><small>{match.player1_name || 'Player 1'}</small><strong>{state.scores[0]}</strong></div><span>VS</span><div><small>{match.player2_name || 'Player 2'}</small><strong>{state.scores[1]}</strong></div></div>
        {state.status === 'finished' ? <p className="vmulti-turn">{state.forfeit ? (state.forfeit === userId ? 'You left the match.' : 'Your opponent left the match.') : state.rulesVersion === 2 ? state.winner === null ? 'It’s a draw! 🤝' : state.winner === userId ? 'You won! 🏆' : 'Your opponent won! 🌿' : state.scores[0] === state.scores[1] ? 'It’s a draw! 🤝' : state.players[state.scores[0] > state.scores[1] ? 0 : 1] === userId ? 'You won! 🏆' : 'Your opponent won! 🌿'}</p> : <p className="vmulti-turn">{state.rulesVersion === 2 ? `Set ${state.round} / 3` : `Round ${Math.min(5, state.round)} / 5`} · {yourTurn ? 'Your turn' : 'Waiting for your opponent'}</p>}
        {match.game === 'archery' && <VineArchery state={state} yourTurn={yourTurn} busy={busy} userId={userId} onShoot={(aim) => action('play', aim)} />}
        {state.status === 'playing' && match.game === 'penalty' && <><p>{state.awaitingSave ? 'Goalkeeper: pick a side to save.' : 'Shooter: choose where to kick. Your choice stays hidden.'}</p><div className="vmulti-directions">{['left', 'centre', 'right'].map((direction) => <button disabled={!yourTurn || busy} key={direction} onClick={() => action('play', { direction })}>{direction}</button>)}</div></>}
        {state.status === 'playing' && match.game === 'word' && <><p>Unscramble these letters. Each player gets one guess per round.</p><div className="vmulti-letters">{state.scrambled}</div><form className="vmulti-word" onSubmit={(event) => { event.preventDefault(); if (guess.length === 5) action('play', { guess }); }}><input aria-label="Your five-letter guess" value={guess} maxLength={5} onChange={(event) => setGuess(event.target.value.replace(/[^a-z]/gi, '').toUpperCase())} disabled={!yourTurn || busy} /><button disabled={!yourTurn || busy || guess.length !== 5}>Guess</button></form></>}
        {state.history.length > 0 && match.game !== 'archery' && <div className="vmulti-history"><strong>Latest round</strong><p>{match.game === 'penalty' ? `${state.history.at(-1).points ? 'Goal!' : 'Saved!'} Shot ${state.history.at(-1).shot}, save ${state.history.at(-1).save}.` : `The word was ${state.history.at(-1).answer}.`}</p></div>}
        {state.status === 'playing' && <button className="vmulti-leave" disabled={busy} onClick={() => action('leave')}>Leave match</button>}
      </>}
    </div> : <>
      <div className="vmulti-games">{Object.entries(GAMES).map(([key, [icon, title, description]]) => <button key={key} className={key === selectedGame ? 'selected' : ''} onClick={() => setSelectedGame(key)} aria-pressed={key === selectedGame}><span>{icon}</span><strong>{title}</strong><small>{description}</small></button>)}</div>
      <div className="vmulti-columns"><div className="vmulti-box"><h3>Online in the lobby <span>{lobby.players.length}</span></h3>{loading ? <p>Finding players…</p> : lobby.players.length ? lobby.players.map((player) => <div className="vmulti-person" key={player.id}><span className="vmulti-avatar">{player.avatar_url ? <img src={/^https?:\/\//i.test(player.avatar_url) ? player.avatar_url : `${API}${player.avatar_url}`} alt="" /> : (player.display_name || player.username || '?')[0].toUpperCase()}</span><span><strong>{player.display_name || player.username}</strong><small>@{player.username}</small></span><button disabled={busy} onClick={() => post('/invite', { userId: player.id, game: selectedGame })}>Invite</button></div>) : <p>No one else is in the lobby yet. Ask a friend to open Multiplayer.</p>}</div>
      <div className="vmulti-box"><h3>Your matches</h3>{lobby.matches.length ? lobby.matches.map((item) => <button className="vmulti-match-row" key={item.id} onClick={() => setSelectedMatch(item.id)}><span>{GAMES[item.game]?.[0]} <strong>{item.player1 === userId ? item.player2_name : item.player1_name}</strong><small>{GAMES[item.game]?.[1]}</small></span><b>{item.status === 'pending' ? item.player2 === userId ? 'Invitation' : 'Waiting' : item.status === 'finished' ? 'Finished' : item.state?.turn === userId ? 'Your turn' : 'Their turn'} →</b></button>) : <p>Your invitations and games will appear here.</p>}</div></div>
    </>}
  </section>;
}
