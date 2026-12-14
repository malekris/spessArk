import { useEffect, useRef, useState } from 'react';
import { multiplayerResult } from './multiplayerResult';
import './VineMatchResult.css';

const PIECES = Array.from({ length: 24 }, (_, i) => ({ left: `${(i * 37 + 4) % 100}%`, delay: `${(i % 7) * .12}s`, color: ['#bdf56b', '#f7cf5c', '#fb8d93', '#86e6ca', '#fff2bd'][i % 5] }));

export default function VineMatchResult({ state, userId, match, gameName }) {
  const [open, setOpen] = useState(true);
  const closeRef = useRef(null);
  const result = multiplayerResult(state, userId);
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); else if (event.key === 'Tab') { event.preventDefault(); closeRef.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [open]);
  const content = <div className={`vine-match-result vine-match-result-${result.outcome}`}>
    {result.outcome === 'win' && <div className="vine-match-confetti" aria-hidden="true">{PIECES.map((piece, i) => <i key={i} style={{ left: piece.left, animationDelay: piece.delay, backgroundColor: piece.color }} />)}</div>}
    <div className="vine-match-result-content"><span className="vine-match-result-icon" aria-hidden="true">{result.outcome === 'win' ? '🏆' : result.outcome === 'loss' ? '🌿' : result.outcome === 'draw' ? '🤝' : '🏁'}</span><span className="vine-match-result-label">{gameName} · MATCH COMPLETE</span><h3>{result.title}</h3><p>{result.detail}</p>
      <div className="vine-match-result-score" aria-label={`Final score: ${match.player1_name || 'Player 1'} ${state.scores[0]}, ${match.player2_name || 'Player 2'} ${state.scores[1]}`}><div><span>{match.player1_name || 'Player 1'}</span><strong>{state.scores[0]}</strong></div><b>–</b><div><span>{match.player2_name || 'Player 2'}</span><strong>{state.scores[1]}</strong></div></div>
      {state.rulesVersion === 2 && Array.isArray(state.setWins) && !state.forfeit && <small className="vine-match-result-sets">Sets won: {state.setWins[0]} – {state.setWins[1]}</small>}
      {open && <button ref={closeRef} type="button" onClick={() => setOpen(false)}>View match</button>}
    </div></div>;
  return open ? <div className="vine-match-result-overlay" role="dialog" aria-modal="true" aria-label={`${gameName} result`}>{content}</div> : <div className="vine-match-result-inline" role="status">{content}</div>;
}
