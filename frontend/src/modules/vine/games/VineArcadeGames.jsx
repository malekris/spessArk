import { useEffect, useRef, useState } from 'react';
import { BLOCK_SHAPES, blocksCanPlace, placeBlocks, stackDrop } from './arcadeLogic';
import './VineArcadeGames.css';

const bestFor = (progress, game) => progress.arcade?.[game]?.best || 0;

export function GardenBuilder({ progress, save, saving, pendingSave }) {
  const saved = progress.arcade?.garden?.state;
  const [garden, setGarden] = useState(() => Array.isArray(saved?.plots) && saved.plots.length === 9 ? saved.plots : Array(9).fill(0));
  const [points, setPoints] = useState(() => Number(saved?.points) || 0);
  const [style, setStyle] = useState(() => Number.isInteger(saved?.style) && saved.style >= 0 && saved.style <= 3 ? saved.style : 0);
  const busy = saving || Boolean(pendingSave);
  const tend = (index) => {
    if (busy) return;
    const plots = [...garden]; const harvested = plots[index] === 3;
    plots[index] = harvested ? 0 : plots[index] + 1;
    const nextPoints = Math.min(1000000, points + (harvested ? 10 : 0));
    setGarden(plots); setPoints(nextPoints); save({ game: 'garden', score: nextPoints, garden: plots, garden_style: style });
  };
  const flowers = ['🌻', '🌷', '🌺', '🌹']; const unlock = [0, 30, 80, 150];
  const stages = ['🟫', '🌱', '🌿', flowers[style]]; const actions = ['Plant seed', 'Water seed', 'Grow plant', 'Harvest flower'];
  return <div className="arcade-game"><h2>Garden Builder 🌱</h2><p>Plant, water, grow, and harvest. Each flower earns 10 garden points.</p><div className="arcade-score">{points} <small>GARDEN POINTS · {Math.floor(points / 50) + 1} GARDEN LEVEL</small></div><div className="garden-plots">{garden.map((plot, index) => <button key={index} type="button" disabled={busy} aria-label={`${actions[plot]} in plot ${index + 1}`} onClick={() => tend(index)}><span>{stages[plot]}</span><small>{actions[plot]}</small></button>)}</div><div className="garden-styles" aria-label="Choose flower style">{flowers.map((flower, index) => <button type="button" key={flower} disabled={busy || points < unlock[index]} aria-pressed={style === index} aria-label={points < unlock[index] ? `Unlock flower at ${unlock[index]} points` : `Choose flower ${index + 1}`} onClick={() => { setStyle(index); save({ game: 'garden', score: points, garden, garden_style: index }); }}>{flower}<small>{points < unlock[index] ? `${unlock[index]} pts` : style === index ? 'Selected' : 'Choose'}</small></button>)}</div><p className="arcade-hint">Unlock flowers as you earn points. Your garden is saved to your account.</p></div>;
}

export function VineStack({ progress, save, saving, pendingSave }) {
  const [state, setState] = useState({ phase: 'ready', left: 0, direction: 1, base: 25, width: 50, floors: 0 });
  const latest = useRef(state); latest.current = state;
  useEffect(() => {
    if (state.phase !== 'playing') return undefined;
    const id = setInterval(() => setState((s) => { const speed = Math.min(3.2, 1 + s.floors * .08); let left = s.left + s.direction * speed, direction = s.direction; if (left >= 100 - s.width) { left = 100 - s.width; direction = -1; } else if (left <= 0) { left = 0; direction = 1; } return { ...s, left, direction }; }), 35);
    return () => clearInterval(id);
  }, [state.phase]);
  const drop = () => {
    const s = latest.current; if (s.phase !== 'playing') return;
    const result = stackDrop(s.base, s.left, s.width);
    if (!result || result.width < 3) { const next = { ...s, phase: 'over' }; latest.current = next; setState(next); save({ game: 'stack', score: s.floors }); return; }
    const next = { ...s, base: result.left, width: result.width, floors: s.floors + 1 }; latest.current = next; setState(next);
  };
  const start = () => { const next = { phase: 'playing', left: 0, direction: 1, base: 25, width: 50, floors: 0 }; latest.current = next; setState(next); };
  return <div className="arcade-game"><h2>Vine Stack 🧱</h2><p>Drop the moving block onto the tower. Every floor counts!</p><div className="arcade-score">{state.floors} <small>FLOORS · BEST {Math.max(bestFor(progress, 'stack'), state.floors)}</small></div><div className="stack-stage"><div className="stack-block stack-moving" style={{ left: `${state.left}%`, width: `${state.width}%` }} /><div className="stack-block stack-base" style={{ left: `${state.base}%`, width: `${state.width}%` }} /><span>🌿</span></div>{state.phase === 'playing' ? <button className="arcade-action" onClick={drop}>Drop block ↓</button> : <button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={start}>{state.phase === 'over' ? 'Stack again' : 'Start stacking'}</button>}{state.phase === 'over' && <p className="arcade-result">Tower complete! You stacked {state.floors} floors.</p>}</div>;
}

const FRUITS = ['🍉', '🍊', '🍓', '🍍', '🍎'];
export function FruitSlice({ progress, save, saving, pendingSave }) {
  const [phase, setPhase] = useState('ready'); const [mode, setMode] = useState('timed'); const [time, setTime] = useState(60); const [items, setItems] = useState([]); const [score, setScore] = useState(0); const [combo, setCombo] = useState(0);
  const scoreRef = useRef(0), timeRef = useRef(60), comboRef = useRef(0), phaseRef = useRef('ready'), counter = useRef(0), hitRef = useRef(new Set());
  useEffect(() => {
    if (phase !== 'playing') return undefined;
    const timer = mode === 'timed' ? setInterval(() => { timeRef.current -= 1; setTime(Math.max(0, timeRef.current)); if (timeRef.current <= 0 && phaseRef.current === 'playing') { phaseRef.current = 'over'; setPhase('over'); save({ game: 'slice', score: scoreRef.current }); } }, 1000) : null;
    const spawn = setInterval(() => { const amount = scoreRef.current >= 200 ? 2 : 1; const fresh = Array.from({ length: amount }, () => ({ id: counter.current++, bomb: Math.random() < .14, icon: FRUITS[Math.floor(Math.random() * FRUITS.length)], x: 8 + Math.random() * 76, y: 12 + Math.random() * 64, created: Date.now() })); setItems((current) => [...current.filter((item) => Date.now() - item.created < 1800).slice(-6), ...fresh]); }, 500);
    return () => { clearInterval(timer); clearInterval(spawn); };
  }, [phase, mode]);
  const hit = (id, bomb) => { if (phaseRef.current !== 'playing' || hitRef.current.has(id)) return; if (hitRef.current.size > 500) hitRef.current.clear(); hitRef.current.add(id); setItems((current) => current.filter((item) => item.id !== id)); if (bomb) { phaseRef.current = 'over'; setPhase('over'); save({ game: 'slice', score: scoreRef.current }); } else { comboRef.current += 1; setCombo(comboRef.current); scoreRef.current += comboRef.current % 5 === 0 ? 20 : 10; setScore(scoreRef.current); } };
  const start = () => { scoreRef.current = 0; timeRef.current = 60; comboRef.current = 0; hitRef.current = new Set(); phaseRef.current = 'playing'; setScore(0); setCombo(0); setTime(60); setItems([]); setPhase('playing'); };
  return <div className="arcade-game"><h2>Fruit Slice 🍉</h2><p>Swipe or tap fruit for points. Every fifth fruit is worth 20; avoid the bombs!</p><div className="arcade-score">{score} <small>POINTS · {mode === 'timed' ? `${time}s` : 'ENDLESS'} · COMBO {combo} · BEST {Math.max(bestFor(progress, 'slice'), score)}</small></div><div className="slice-stage" onPointerMove={(event) => { if (!event.buttons && event.pointerType !== 'touch') return; const node = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-slice-id]'); if (node) hit(Number(node.dataset.sliceId), node.dataset.bomb === 'true'); }}>{phase === 'playing' ? items.map((item) => <button type="button" key={item.id} data-slice-id={item.id} data-bomb={item.bomb} style={{ left: `${item.x}%`, top: `${item.y}%` }} onPointerDown={(event) => { event.preventDefault(); hit(item.id, item.bomb); }} onClick={() => hit(item.id, item.bomb)} aria-label={item.bomb ? 'Bomb' : 'Slice fruit'}>{item.bomb ? '💣' : item.icon}</button>) : <span>{phase === 'over' ? `Round over · ${score} points` : 'Ready to slice? 🍉'}</span>}</div>{phase !== 'playing' && <><div className="arcade-modes" aria-label="Fruit Slice mode"><button type="button" aria-pressed={mode === 'timed'} onClick={() => setMode('timed')}>60 seconds</button><button type="button" aria-pressed={mode === 'endless'} onClick={() => setMode('endless')}>Endless</button></div><button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={start}>{phase === 'over' ? 'Play again' : 'Start slicing'}</button></>}</div>;
}

export function VineHoops({ progress, save, saving, pendingSave }) {
  const [phase, setPhase] = useState('ready'); const [marker, setMarker] = useState(0); const [balls, setBalls] = useState(10); const [score, setScore] = useState(0); const [message, setMessage] = useState('');
  const markerRef = useRef(0), direction = useRef(1), lock = useRef(false), swipeStart = useRef(null);
  const zoneCentre = 40 + ((10 - balls) % 5) * 5;
  useEffect(() => { if (phase !== 'playing') return undefined; const timer = setInterval(() => { let next = markerRef.current + direction.current * 2.4; if (next >= 100 || next <= 0) { next = Math.max(0, Math.min(100, next)); direction.current *= -1; } markerRef.current = next; setMarker(next); }, 30); return () => clearInterval(timer); }, [phase]);
  const shoot = () => { if (phase !== 'playing' || lock.current) return; lock.current = true; const scored = Math.abs(markerRef.current - zoneCentre) <= 10; const nextScore = score + (scored ? 10 : 0), remaining = balls - 1; setScore(nextScore); setBalls(remaining); setMessage(scored ? 'Nothing but net! 🏀' : 'Missed! Line up the green.'); if (!remaining) { setPhase('over'); save({ game: 'hoops', score: nextScore }); } lock.current = false; };
  const start = () => { markerRef.current = 0; direction.current = 1; setMarker(0); setBalls(10); setScore(0); setMessage(''); setPhase('playing'); };
  return <div className="arcade-game"><h2>Vine Hoops 🏀</h2><p>Swipe up or tap Shoot when the marker is in the green. You have 10 balls.</p><div className="arcade-score">{score} <small>POINTS · {balls} BALLS · BEST {Math.max(bestFor(progress, 'hoops'), score)}</small></div><div className="hoops-stage" onPointerDown={(event) => { if (phase !== 'playing') return; swipeStart.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerUp={(event) => { if (swipeStart.current !== null && swipeStart.current - event.clientY > 25) shoot(); swipeStart.current = null; }} onPointerCancel={() => { swipeStart.current = null; }}><span>🏀</span><strong style={{ transform: `translateX(${(zoneCentre - 50) * 2}px)` }}>🥅</strong></div><div className="hoops-meter" aria-label={`Shot meter ${Math.round(marker)} of 100`}><span className="hoops-zone" style={{ left: `${zoneCentre - 10}%` }} /><i style={{ left: `${marker}%` }} /></div>{phase === 'playing' ? <button className="arcade-action" onClick={shoot}>Shoot 🏀</button> : <button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={start}>{phase === 'over' ? 'Play again' : 'Start shooting'}</button>}<p className="arcade-hint" role="status">{message}</p></div>;
}

const randomPieces = () => Array.from({ length: 3 }, () => BLOCK_SHAPES[Math.floor(Math.random() * BLOCK_SHAPES.length)]);
export function VineBlocks({ progress, save, saving, pendingSave }) {
  const [board, setBoard] = useState(Array(36).fill(0)); const [pieces, setPieces] = useState(randomPieces); const [selected, setSelected] = useState(0); const [score, setScore] = useState(0); const [over, setOver] = useState(false);
  const drop = (index) => { if (over || saving || pendingSave || !pieces[selected]) return; const result = placeBlocks(board, pieces[selected], Math.floor(index / 6), index % 6); if (!result) return; const remaining = pieces.map((piece, i) => i === selected ? null : piece); const nextPieces = remaining.every((piece) => !piece) ? randomPieces() : remaining; const nextScore = score + result.points; setBoard(result.board); setScore(nextScore); setPieces(nextPieces); setSelected(Math.max(0, nextPieces.findIndex(Boolean))); if (!blocksCanPlace(result.board, nextPieces)) { setOver(true); save({ game: 'blocks', score: nextScore }); } };
  const reset = () => { setBoard(Array(36).fill(0)); setPieces(randomPieces()); setSelected(0); setScore(0); setOver(false); };
  return <div className="arcade-game"><h2>Vine Blocks 🧩</h2><p>Choose a shape, then tap its top-left position on the board. Fill rows or columns to clear them.</p><div className="arcade-score">{score} <small>POINTS · BEST {Math.max(bestFor(progress, 'blocks'), score)}</small></div><div className="blocks-board" aria-label="Blocks board">{board.map((cell, index) => <button type="button" key={index} className={cell ? 'filled' : ''} disabled={over} onClick={() => drop(index)} aria-label={`Row ${Math.floor(index / 6) + 1}, column ${index % 6 + 1}${cell ? ', occupied' : ''}`} />)}</div><div className="blocks-pieces" aria-label="Choose a block">{pieces.map((piece, i) => <button type="button" key={i} disabled={!piece || over} className={selected === i ? 'selected' : ''} aria-label={`Shape ${i + 1}${selected === i ? ', selected' : ''}`} onClick={() => setSelected(i)}><span className="blocks-mini">{Array.from({ length: 9 }, (_, n) => <i key={n} className={piece?.some(([y, x]) => y === Math.floor(n / 3) && x === n % 3) ? 'filled' : ''} />)}</span></button>)}</div>{over && <><p className="arcade-result">No more space! You scored {score}.</p><button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={reset}>Play again</button></>}</div>;
}
