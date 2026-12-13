import { useEffect, useRef, useState } from 'react';
import './VineArchery.css';

// The server scores a five-by-five coordinate. The sight moves over those
// same positions, so the visible aim is always the shot sent to the server.
export function archeryAim(time) {
  return { x: Math.max(-2, Math.min(2, Math.round(Math.sin(time / 830) * 2))), y: Math.max(-2, Math.min(2, Math.round(Math.sin(time / 1170 + .8) * 2))) };
}

function LegacyArchery({ state, yourTurn, busy, onShoot, userId }) {
  const [aim, setAim] = useState({ x: 0, y: 0 });
  const aimRef = useRef(aim);
  const origin = useRef(null);
  useEffect(() => {
    if (!yourTurn || state.status !== 'playing' || busy) return undefined;
    let frame;
    const update = (time) => {
      if (origin.current === null) origin.current = time;
      const next = archeryAim(time - origin.current);
      aimRef.current = next;
      setAim((previous) => previous.x === next.x && previous.y === next.y ? previous : next);
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [yourTurn, state.status, busy]);
  const last = state.history.at(-1);
  const canShoot = yourTurn && state.status === 'playing' && !busy;
  const shoot = () => { if (canShoot) onShoot(aimRef.current); };
  const windText = state.wind === 0 ? 'CALM' : state.wind < 0 ? '← LEFT' : 'RIGHT →';
  const markerLeft = (x) => `${50 + Math.max(-3, Math.min(3, x)) * 15}%`;
  const markerTop = (y) => `${50 + y * 15}%`;
  return <section className="archery" aria-label="Vine Archery range">
    <div className="archery-topline"><span>THE VINE RANGE</span><span>WIND <strong>{windText}</strong></span></div>
    <div className="archery-range">
      <div className="archery-sun" /><div className="archery-cloud archery-cloud-one" /><div className="archery-cloud archery-cloud-two" />
      <div className="archery-hills archery-hills-back" /><div className="archery-hills archery-hills-front" />
      <div className="archery-range-label">ROUND {Math.min(5, state.round)} <span>/ 5</span></div>
      <div className="archery-stand" aria-hidden="true" />
      <div className="archery-target" aria-label="Archery target">
        <span className="archery-ring archery-ring-outer" /><span className="archery-ring archery-ring-middle" /><span className="archery-ring archery-ring-inner" /><span className="archery-bullseye" />
        {last && <span key={state.history.length} className={`archery-impact ${last.player === userId ? 'is-yours' : 'is-opponent'}`} style={{ left: markerLeft(last.x), top: markerTop(last.y) }} aria-label={`Last shot: ${last.points} points`}><span /></span>}
        {canShoot && <span className="archery-sight" style={{ left: markerLeft(aim.x), top: markerTop(aim.y) }} aria-hidden="true"><i /></span>}
      </div>
      <div className="archery-grass" />
    </div>
    <div className="archery-bottom">
      <div className="archery-copy"><strong>{state.status === 'finished' ? 'Range complete' : yourTurn ? 'Hold your nerve.' : 'Your opponent is aiming.'}</strong><span>{state.status === 'finished' ? 'A fine day at the range.' : yourTurn ? 'The sight is moving. Release when you’re ready.' : 'Watch the target for their shot.'}</span></div>
      <button type="button" className="archery-fire" disabled={!canShoot} onClick={shoot}>{busy ? 'Sending…' : yourTurn ? '🏹  Release arrow' : 'Waiting for turn'}</button>
    </div>
    <div className="archery-legend"><span><i className="gold" />10 bullseye</span><span><i className="red" />7 inner</span><span><i className="cream" />4 outer</span><span>Wind shifts one space</span></div>
    {last && <p className="archery-last" role="status">{last.player === userId ? 'Your' : 'Opponent’s'} last arrow: <strong>{last.points === 0 ? 'missed the target' : `${last.points} points`}</strong>{last.wind ? ` · wind pushed ${last.wind < 0 ? 'left' : 'right'}` : ''}</p>}
  </section>;
}

function RangeArchery({ state, yourTurn, busy, onShoot, userId }) {
  const [aim, setAim] = useState({ x: 0, y: 0 });
  const [replayCount, setReplayCount] = useState(null);
  const targetRef = useRef(null);
  const aimRef = useRef(aim);
  const canShoot = yourTurn && state.status === 'playing' && !busy && replayCount === null;
  const history = state.history || [];
  const replayShots = history.slice(-3);
  useEffect(() => {
    if (replayCount === null) return undefined;
    if (replayCount >= replayShots.length) { const timeout = setTimeout(() => setReplayCount(null), 1400); return () => clearTimeout(timeout); }
    const timeout = setTimeout(() => setReplayCount((count) => count + 1), 650);
    return () => clearTimeout(timeout);
  }, [replayCount, replayShots.length]);
  const changeAim = (x, y) => { const next = { x: Math.round(Math.max(-1, Math.min(1, x)) * 1000) / 1000, y: Math.round(Math.max(-1, Math.min(1, y)) * 1000) / 1000 }; aimRef.current = next; setAim(next); };
  const aimAt = (event) => { const rect = targetRef.current.getBoundingClientRect(); const diameter = rect.width * .87; changeAim((event.clientX - rect.left - rect.width / 2) / (diameter / 2), (event.clientY - rect.top - rect.height / 2) / (diameter / 2)); };
  const pointerDown = (event) => { if (!canShoot) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); aimAt(event); };
  const pointerUp = (event) => { if (!canShoot || !event.currentTarget.hasPointerCapture(event.pointerId)) return; aimAt(event); event.currentTarget.releasePointerCapture(event.pointerId); onShoot(aimRef.current); };
  const keyboard = (event) => { if (!canShoot) return; const moves = { ArrowLeft: [-.04, 0], ArrowRight: [.04, 0], ArrowUp: [0, -.04], ArrowDown: [0, .04] }; if (moves[event.key]) { event.preventDefault(); changeAim(aim.x + moves[event.key][0], aim.y + moves[event.key][1]); } };
  const shown = replayCount === null ? history.filter((shot) => shot.set === state.round) : replayShots.slice(0, replayCount);
  const windText = state.wind === 0 ? 'CALM' : `${Math.abs(state.wind)} ${state.wind < 0 ? '← LEFT' : 'RIGHT →'}`;
  const last = history.at(-1);
  return <section className="archery" aria-label="Vine Archery range">
    <div className="archery-topline"><span>THE VINE RANGE · {state.distance} FT</span><span>WIND <strong>{windText}</strong></span></div>
    <div className="archery-range">
      <div className="archery-sun" /><div className="archery-cloud archery-cloud-one" /><div className="archery-cloud archery-cloud-two" /><div className="archery-hills archery-hills-back" /><div className="archery-hills archery-hills-front" />
      <div className="archery-range-label">SET {state.round} <span>/ 3 · {state.distance} FT</span></div><div className="archery-stand" aria-hidden="true" />
      <div ref={targetRef} style={{ '--archery-distance-scale': state.distance === 90 ? .74 : state.distance === 70 ? .87 : 1 }} className={`archery-target archery-target-interactive ${canShoot ? 'is-aiming' : ''}`} role="application" aria-label="Archery target. Drag and release to shoot, or use arrow keys and the release button." tabIndex={canShoot ? 0 : -1} onPointerDown={pointerDown} onPointerMove={(event) => { if (canShoot && event.currentTarget.hasPointerCapture(event.pointerId)) aimAt(event); }} onPointerUp={pointerUp} onKeyDown={keyboard}>
        <span className="archery-ring archery-ring-outer" /><span className="archery-ring archery-ring-middle" /><span className="archery-ring archery-ring-inner" /><span className="archery-bullseye" />
        {shown.map((shot, i) => <span key={`${shot.player}-${shot.set}-${i}`} className={`archery-impact ${shot.player === userId ? 'is-yours' : 'is-opponent'}`} style={{ left: `${50 + Math.max(-1.12, Math.min(1.12, shot.x)) * 43.5}%`, top: `${50 + Math.max(-1.12, Math.min(1.12, shot.y)) * 43.5}%` }} aria-label={`${shot.points} points`}><span /></span>)}
        {canShoot && <span className="archery-sight" style={{ left: `${50 + aim.x * 43.5}%`, top: `${50 + aim.y * 43.5}%` }} aria-hidden="true"><i /></span>}
      </div><div className="archery-grass" />
    </div>
    <div className="archery-bottom"><div className="archery-copy"><strong>{state.status === 'finished' ? 'Match complete' : yourTurn ? `Your turn · arrow ${state.arrowsThisTurn + 1} of 3` : 'Your opponent is taking their turn'}</strong><span>{yourTurn && state.status === 'playing' ? 'Drag on the target and release to shoot. Aim against the wind.' : 'Return when it’s your turn; your match is saved.'}</span></div><button type="button" className="archery-fire" disabled={!canShoot} onClick={() => onShoot(aimRef.current)}>🏹 Release arrow</button></div>
    <div className="archery-legend"><span>Set score: {state.setScores[0]} – {state.setScores[1]}</span><span>Sets won: {state.setWins[0]} – {state.setWins[1]}</span><span>Centre 10 · outer edge 1</span></div>
    {last && <p className="archery-last" role="status">Last arrow: <strong>{last.points} points</strong> · {last.distance} ft · {last.wind === 0 ? 'calm' : `wind ${last.wind < 0 ? 'left' : 'right'} ${Math.abs(last.wind)}`} <button type="button" disabled={replayCount !== null || busy} className="archery-replay" onClick={() => setReplayCount(0)}>↻ Replay last arrows</button></p>}
    {state.setResults.length > 0 && <div className="archery-results">{state.setResults.map((set, i) => <span key={i}>Set {i + 1} · {set.distance} ft <strong>{set.scores.join(' – ')}</strong></span>)}</div>}
  </section>;
}

export default function VineArchery(props) {
  return props.state.rulesVersion === 2 ? <RangeArchery {...props} /> : <LegacyArchery {...props} />;
}
