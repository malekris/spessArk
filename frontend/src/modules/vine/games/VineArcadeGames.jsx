import { useEffect, useRef, useState } from 'react';
import { BLOCK_SHAPES, blocksCanPlace, placeBlocks, stackDrop } from './arcadeLogic';
import './VineArcadeGames.css';
import sliceSound from './sounds/fruit-slice.wav';
import bombSound from './sounds/bomb.wav';
import freezeSound from './sounds/freeze.wav';
import frozenTimeSound from './sounds/frozen-time.wav';
import mysterySound from './sounds/mystery.wav';
import { fruitSliceLevelSettings, getFruitSliceCheckpoint, isFruitSliceTimeLevel, shouldSpawnTimeFruit, resolveFruitSliceHit, scoreFruitSliceHits, FRUIT_SLICE_FREEZE_MS, MAX_SLICE_LEVEL } from './fruitSliceLevels';

const bestFor = (progress, game) => progress.arcade?.[game]?.best || 0;

export function GardenBuilder({ progress, save, saving, pendingSave, points: bank }) {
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
    bank.add('garden', harvested ? 10 : 1);
    setGarden(plots); setPoints(nextPoints); save({ game: 'garden', score: nextPoints, garden: plots, garden_style: style });
  };
  const flowers = ['🌻', '🌷', '🌺', '🌹']; const unlock = [0, 30, 80, 150];
  const stages = ['🟫', '🌱', '🌿', flowers[style]]; const actions = ['Plant seed', 'Water seed', 'Grow plant', 'Harvest flower'];
  return <div className="arcade-game"><h2>Garden Builder 🌱</h2><p>Plant, water, grow, and harvest. Each flower earns 10 garden points.</p><div className="arcade-score">{points} <small>GARDEN POINTS · {Math.floor(points / 50) + 1} GARDEN LEVEL</small></div><div className="garden-plots">{garden.map((plot, index) => <button key={index} type="button" disabled={busy} aria-label={`${actions[plot]} in plot ${index + 1}`} onClick={() => tend(index)}><span>{stages[plot]}</span><small>{actions[plot]}</small></button>)}</div><div className="garden-styles" aria-label="Choose flower style">{flowers.map((flower, index) => <button type="button" key={flower} disabled={busy || points < unlock[index]} aria-pressed={style === index} aria-label={points < unlock[index] ? `Unlock flower at ${unlock[index]} points` : `Choose flower ${index + 1}`} onClick={() => { setStyle(index); save({ game: 'garden', score: points, garden, garden_style: index }); }}>{flower}<small>{points < unlock[index] ? `${unlock[index]} pts` : style === index ? 'Selected' : 'Choose'}</small></button>)}</div><p className="arcade-hint">Unlock flowers as you earn points. Your garden is saved to your account.</p></div>;
}

export function VineStack({ progress, save, saving, pendingSave, points }) {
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
    points.add('stack', 1);
    const next = { ...s, base: result.left, width: result.width, floors: s.floors + 1 }; latest.current = next; setState(next);
  };
  const start = () => { const next = { phase: 'playing', left: 0, direction: 1, base: 25, width: 50, floors: 0 }; latest.current = next; setState(next); };
  return <div className="arcade-game"><h2>Vine Stack 🧱</h2><p>Drop the moving block onto the tower. Every floor counts!</p><div className="arcade-score">{state.floors} <small>FLOORS · BEST {Math.max(bestFor(progress, 'stack'), state.floors)}</small></div><div className="stack-stage"><div className="stack-block stack-moving" style={{ left: `${state.left}%`, width: `${state.width}%` }} /><div className="stack-block stack-base" style={{ left: `${state.base}%`, width: `${state.width}%` }} /><span>🌿</span></div>{state.phase === 'playing' ? <button className="arcade-action" onClick={drop}>Drop block ↓</button> : <button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={start}>{state.phase === 'over' ? 'Stack again' : 'Start stacking'}</button>}{state.phase === 'over' && <p className="arcade-result">Tower complete! You stacked {state.floors} floors.</p>}</div>;
}

const FRUITS = ['🍉', '🍊', '🍓', '🍍', '🍎'];
export function FruitSlice({ progress, save, saving, pendingSave, username, points }) {
  const screenRef = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);
  const mobileQuery = '(max-width: 768px), (max-height: 500px) and (pointer: coarse)';
  const exitFullscreen = () => {
    setFullscreen(false);
    if (document.fullscreenElement === screenRef.current) void document.exitFullscreen().catch(() => {});
  };
  const toggleFullscreen = () => {
    if (fullscreen) { exitFullscreen(); return; }
    if (!window.matchMedia(mobileQuery).matches) return;
    setFullscreen(true);
    // The fixed layout also fills the viewport when native fullscreen is unavailable.
    if (screenRef.current?.requestFullscreen) void screenRef.current.requestFullscreen().catch(() => {});
  };
  useEffect(() => {
    const screen = screenRef.current;
    const query = window.matchMedia(mobileQuery);
    const onResize = () => { if (!query.matches) exitFullscreen(); };
    const onFullscreen = () => { if (document.fullscreenElement !== screen) setFullscreen(false); };
    const onKey = (event) => { if (event.key === 'Escape') exitFullscreen(); };
    query.addEventListener('change', onResize);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('keydown', onKey);
    return () => {
      query.removeEventListener('change', onResize);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('keydown', onKey);
      if (document.fullscreenElement === screen) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!fullscreen) return undefined;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, [fullscreen]);
  const journey = { total: points.totalFor('slice'), status: points.status, add: (amount) => points.add('slice', amount), flush: points.flush };
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem('vine_fruit_slice_muted') !== 'true'; } catch { return true; }
  });
  const sounds = useRef(null);
  useEffect(() => {
    if (!soundOn) return;
    const clips = {
      slice: new Audio(sliceSound),
      bomb: new Audio(bombSound),
      freeze: new Audio(freezeSound),
      frozenTime: new Audio(frozenTimeSound),
      mystery: new Audio(mysterySound),
    };
    clips.frozenTime.volume = 0.45;
    sounds.current = clips;
    return () => {
      Object.values(clips).forEach((clip) => clip.pause());
      sounds.current = null;
    };
  }, [soundOn]);
  const playSound = (name) => {
    const clip = sounds.current?.[name];
    if (!clip) return;
    clip.currentTime = 0;
    clip.play().catch(() => {}); // Gameplay continues if the browser blocks playback.
  };
  const stopFrozenSound = () => {
    const clip = sounds.current?.frozenTime;
    if (!clip) return;
    clip.pause();
    clip.currentTime = 0;
  };
  const toggleSound = () => {
    setSoundOn(!soundOn);
    try { localStorage.setItem('vine_fruit_slice_muted', String(soundOn)); } catch { /* Use the setting for this visit. */ }
  };
  const [checkpoint, setCheckpoint] = useState(() => getFruitSliceCheckpoint(progress));
  const [phase, setPhase] = useState('ready');
  const [mode, setMode] = useState('levels');
  const [time, setTime] = useState(60);
  const [items, setItems] = useState([]);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [frozen, setFrozen] = useState(false);
  const [message, setMessage] = useState('');
  const announcementKey = `vine_fruit_slice_powerups_v2:${String(username || 'player').toLowerCase()}`;
  const [showAnnouncement, setShowAnnouncement] = useState(() => {
    try { return localStorage.getItem(announcementKey) !== 'seen'; } catch { return true; }
  });
  const scoreRef = useRef(0), timeRef = useRef(60), comboRef = useRef(0), phaseRef = useRef('ready'), counter = useRef(0);
  const itemsRef = useRef([]), frozenAt = useRef(null), freezeTimer = useRef(null), timeMachineUsed = useRef(false), timeMachineSpawned = useRef(false), mysteryMilestone = useRef(0);
  const settings = fruitSliceLevelSettings(phase === 'cleared' ? checkpoint.level - 1 : checkpoint.level);
  const busy = saving || Boolean(pendingSave);
  const setBoard = (next) => { itemsRef.current = next; setItems(next); };
  const newFruit = (type = 'fruit') => ({ id: counter.current++, type, icon: FRUITS[Math.floor(Math.random() * FRUITS.length)], x: 8 + Math.random() * 76, y: 12 + Math.random() * 64, created: Date.now() });
  const stopFreeze = () => { stopFrozenSound(); clearTimeout(freezeTimer.current); freezeTimer.current = null; frozenAt.current = null; setFrozen(false); };
  useEffect(() => () => clearTimeout(freezeTimer.current), []);
  useEffect(() => {
    if (phase !== 'playing') return undefined;
    const timer = mode === 'timed' ? setInterval(() => {
      if (frozenAt.current !== null) return;
      timeRef.current -= 1;
      setTime(Math.max(0, timeRef.current));
      if (timeRef.current <= 0 && phaseRef.current === 'playing') {
        phaseRef.current = 'over'; setPhase('over'); save({ game: 'slice', score: scoreRef.current });
      }
    }, 1000) : null;
    const spawn = setInterval(() => {
      if (phaseRef.current !== 'playing' || frozenAt.current !== null) return;
      const timeFruit = itemsRef.current.filter((item) => item.type === 'time');
      const current = [...itemsRef.current.filter((item) => item.type !== 'time' && Date.now() - item.created < 1800).slice(-6), ...timeFruit];
      const amount = scoreRef.current >= 200 ? 2 : 1;
      const milestone = Math.floor(comboRef.current / 5);
      let hasMystery = current.some((item) => item.type === 'mystery');
      const fresh = Array.from({ length: amount }, () => {
        let type = Math.random() < (mode === 'levels' ? settings.bombChance : .14) ? 'bomb' : 'fruit';
        if (type === 'fruit' && !hasMystery && milestone > mysteryMilestone.current && Math.random() < .25) {
          type = 'mystery'; hasMystery = true; mysteryMilestone.current = milestone;
        }
        return newFruit(type);
      });
      setBoard([...current, ...fresh]);
    }, mode === 'levels' ? settings.spawnMs : 500);
    return () => { clearInterval(timer); clearInterval(spawn); };
  }, [phase, mode, settings.bombChance, settings.spawnMs]);
  const activateTimeMachine = () => {
    playSound('freeze');
    playSound('frozenTime');
    timeMachineUsed.current = true;
    frozenAt.current = Date.now(); setFrozen(true); setMessage('⏳ Time Machine! Slice the frozen fruit.');
    // Give the player a wave to slice if the last hit cleared the screen.
    if (!itemsRef.current.some((item) => item.type !== 'bomb')) setBoard([...itemsRef.current, newFruit(), newFruit(), newFruit()]);
    freezeTimer.current = setTimeout(() => {
      const pausedFor = Date.now() - frozenAt.current;
      setBoard(itemsRef.current.map((item) => ({ ...item, created: item.created + pausedFor })));
      stopFrozenSound();
      frozenAt.current = null; freezeTimer.current = null; setFrozen(false); setMessage('Time is moving again!');
    }, FRUIT_SLICE_FREEZE_MS);
  };
  const hit = (id) => {
    if (phaseRef.current !== 'playing') return;
    const target = itemsRef.current.find((item) => item.id === id);
    if (target?.type === 'time') {
      setBoard(itemsRef.current.filter((item) => item.id !== id));
      activateTimeMachine();
      return;
    }
    const result = resolveFruitSliceHit(itemsRef.current, id);
    if (!result) return;
    if (result.bomb) playSound('bomb');
    else if (result.mystery) playSound('mystery');
    else playSound('slice');
    setBoard(result.remaining);
    if (result.bomb) {
      void journey.flush();
      stopFreeze(); phaseRef.current = 'over'; setPhase('over'); setMessage('');
      save({ game: 'slice', score: scoreRef.current });
      return;
    }
    const oldCombo = comboRef.current;
    comboRef.current += result.fruitCount; setCombo(comboRef.current);
    const gained = scoreFruitSliceHits(oldCombo, result.fruitCount);
    journey.add(gained);
    scoreRef.current += gained; setScore(scoreRef.current);
    if (result.mystery) setMessage(`✨ Mystery fruit! ${result.fruitCount} fruit sliced.`);
    if (mode === 'levels' && scoreRef.current >= settings.target) {
      const next = { level: checkpoint.level + 1, points: checkpoint.points + scoreRef.current };
      void journey.flush();
      stopFreeze(); phaseRef.current = 'cleared'; setPhase('cleared'); setBoard([]); setCheckpoint(next); setMessage('');
      save({ game: 'slice', score: scoreRef.current, slice_level: next.level, slice_points: next.points });
      return;
    }
    if (shouldSpawnTimeFruit(mode, checkpoint.level, comboRef.current, timeMachineSpawned.current)) {
      timeMachineSpawned.current = true;
      setBoard([...itemsRef.current, newFruit('time')]);
      setMessage('⏳ Time Machine fruit is here! Slice it to freeze time.');
    }
  };
  const start = () => {
    stopFreeze(); scoreRef.current = 0; timeRef.current = 60; comboRef.current = 0; timeMachineUsed.current = false; timeMachineSpawned.current = false; mysteryMilestone.current = 0; phaseRef.current = 'playing';
    setScore(0); setCombo(0); setTime(60); setBoard([]); setMessage(''); setPhase('playing');
  };
  const changeMode = (nextMode) => { stopFreeze(); setMode(nextMode); setPhase('ready'); phaseRef.current = 'ready'; setScore(0); setCombo(0); setTime(60); setBoard([]); setMessage(''); };
  const dismissAnnouncement = () => { try { localStorage.setItem(announcementKey, 'seen'); } catch { /* Dismiss for this visit. */ } setShowAnnouncement(false); };
  const complete = checkpoint.level > MAX_SLICE_LEVEL;
  const levelTotal = journey.total;
  return <div ref={screenRef} className={`arcade-game slice-game${fullscreen ? ' slice-fullscreen' : ''}`}><div className="slice-heading"><h2>Fruit Slice 🍉</h2>
    {(phase === 'playing' || fullscreen) && <button type="button" className="slice-fullscreen-toggle" aria-pressed={fullscreen} onClick={toggleFullscreen}>{fullscreen ? '↙ Exit fullscreen' : '⛶ Fullscreen'}</button>}<button type="button" aria-label="Fruit Slice sound" aria-pressed={soundOn} onClick={toggleSound}>{soundOn ? '🔊 Sound on' : '🔇 Sound off'}</button></div>
    {showAnnouncement && <div className="slice-whats-new" role="region" aria-label="New in Fruit Slice"><div><strong>New power-ups! ✨</strong><p>Build a streak to find the mystery fruit—it slices every regular fruit on screen. At level 10 and every five levels after, slice 10 fruit to reveal the Time Machine fruit. Slice it to freeze the board for six seconds!</p></div><button type="button" onClick={dismissAnnouncement} aria-label="Dismiss Fruit Slice update">✕</button></div>}
    <p className="arcade-hint" role="status">{journey.total.toLocaleString()} journey points · {journey.status || 'Every fruit counts'}</p>
    <p>Swipe or tap fruit for points. Every fifth fruit is worth 20; avoid the bombs!</p>
    {mode === 'levels' ? <div className="slice-level-card"><div><span>YOUR FRUIT JOURNEY</span><strong>{complete ? 'All levels cleared!' : `Level ${phase === 'cleared' ? checkpoint.level - 1 : checkpoint.level}`}</strong></div><div><span>TOTAL POINTS</span><strong>{levelTotal.toLocaleString()}</strong></div><div className="slice-level-progress"><span>{phase === 'cleared' ? 'Level cleared!' : `${Math.min(score, settings.target)} / ${settings.target} points`}</span><progress max={settings.target} value={phase === 'cleared' ? settings.target : Math.min(score, settings.target)} aria-label="Level progress" /></div><small>Saved checkpoint: {checkpoint.points.toLocaleString()} points · Best round: {bestFor(progress, 'slice').toLocaleString()}</small></div> : <div className="arcade-score">{score} <small>POINTS · {mode === 'timed' ? `${time}s` : 'ENDLESS'} · COMBO {combo} · BEST {Math.max(bestFor(progress, 'slice'), score)}</small></div>}
    <div className={`slice-stage${frozen ? ' slice-stage-frozen' : ''}`} onPointerMove={(event) => { if (!event.buttons && event.pointerType !== 'touch') return; const node = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-slice-id]'); if (node) hit(Number(node.dataset.sliceId)); }}>
      {phase === 'playing' ? items.map((item) => <button type="button" key={item.id} data-slice-id={item.id} className={item.type === 'mystery' ? 'slice-mystery' : item.type === 'time' ? 'slice-time-fruit' : undefined} style={{ left: `${item.x}%`, top: `${item.y}%` }} onPointerDown={(event) => { event.preventDefault(); hit(item.id); }} onClick={() => hit(item.id)} aria-label={item.type === 'bomb' ? 'Bomb' : item.type === 'mystery' ? 'Mystery fruit: slice all fruit' : item.type === 'time' ? 'Time Machine fruit: slice to freeze time' : 'Slice fruit'}>{item.type === 'bomb' ? '💣' : item.type === 'mystery' ? '🍇' : item.type === 'time' ? '🍊' : item.icon}</button>) : <span>{phase === 'cleared' ? complete ? 'Fruit Slice champion! 🏆' : `Level ${checkpoint.level - 1} cleared! 🍉` : phase === 'over' ? mode === 'levels' ? 'Bomb! Try this level again 🍉' : `Round over · ${score} points` : 'Ready to slice? 🍉'}</span>}
      {phase === 'playing' && frozen && <div className="slice-freeze-badge">❄️ TIME FROZEN</div>}
    </div>
    {phase === 'playing' && <p className="slice-power-message" role="status">{message || (mode === 'levels' && isFruitSliceTimeLevel(checkpoint.level) && !timeMachineUsed.current ? `Time Machine: ${Math.min(combo, 10)}/10 fruit` : `Streak: ${combo} fruit`)}</p>}
    {phase !== 'playing' && <><div className="arcade-modes" aria-label="Fruit Slice mode"><button type="button" disabled={busy} aria-pressed={mode === 'levels'} onClick={() => changeMode('levels')}>Levels</button><button type="button" disabled={busy} aria-pressed={mode === 'timed'} onClick={() => changeMode('timed')}>60 seconds</button><button type="button" disabled={busy} aria-pressed={mode === 'endless'} onClick={() => changeMode('endless')}>Endless</button></div>{!(mode === 'levels' && complete) && <button className="arcade-action" disabled={busy} onClick={start}>{mode === 'levels' ? phase === 'cleared' ? `Next: Level ${checkpoint.level} →` : phase === 'over' ? `Retry level ${checkpoint.level}` : `Play level ${checkpoint.level}` : phase === 'over' ? 'Play again' : 'Start slicing'}</button>}{mode === 'levels' && <p className="arcade-hint">Clear each level to save your total and unlock the next. If you hit a bomb, retry from your last checkpoint. Every sliced fruit adds to your journey points and leaderboard score, even if you hit a bomb.</p>}</>}
  </div>;
}

export function VineHoops({ progress, save, saving, pendingSave, points }) {
  const [phase, setPhase] = useState('ready'); const [marker, setMarker] = useState(0); const [balls, setBalls] = useState(10); const [score, setScore] = useState(0); const [message, setMessage] = useState('');
  const markerRef = useRef(0), direction = useRef(1), lock = useRef(false), swipeStart = useRef(null);
  const zoneCentre = 40 + ((10 - balls) % 5) * 5;
  useEffect(() => { if (phase !== 'playing') return undefined; const timer = setInterval(() => { let next = markerRef.current + direction.current * 2.4; if (next >= 100 || next <= 0) { next = Math.max(0, Math.min(100, next)); direction.current *= -1; } markerRef.current = next; setMarker(next); }, 30); return () => clearInterval(timer); }, [phase]);
  const shoot = () => { if (phase !== 'playing' || lock.current) return; lock.current = true; const scored = Math.abs(markerRef.current - zoneCentre) <= 10; const nextScore = score + (scored ? 10 : 0), remaining = balls - 1; if (scored) points.add('hoops', 10); setScore(nextScore); setBalls(remaining); setMessage(scored ? 'Nothing but net! 🏀' : 'Missed! Line up the green.'); if (!remaining) { setPhase('over'); save({ game: 'hoops', score: nextScore }); } lock.current = false; };
  const start = () => { markerRef.current = 0; direction.current = 1; setMarker(0); setBalls(10); setScore(0); setMessage(''); setPhase('playing'); };
  return <div className="arcade-game"><h2>Vine Hoops 🏀</h2><p>Swipe up or tap Shoot when the marker is in the green. You have 10 balls.</p><div className="arcade-score">{score} <small>POINTS · {balls} BALLS · BEST {Math.max(bestFor(progress, 'hoops'), score)}</small></div><div className="hoops-stage" onPointerDown={(event) => { if (phase !== 'playing') return; swipeStart.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerUp={(event) => { if (swipeStart.current !== null && swipeStart.current - event.clientY > 25) shoot(); swipeStart.current = null; }} onPointerCancel={() => { swipeStart.current = null; }}><span>🏀</span><strong style={{ transform: `translateX(${(zoneCentre - 50) * 2}px)` }}>🥅</strong></div><div className="hoops-meter" aria-label={`Shot meter ${Math.round(marker)} of 100`}><span className="hoops-zone" style={{ left: `${zoneCentre - 10}%` }} /><i style={{ left: `${marker}%` }} /></div>{phase === 'playing' ? <button className="arcade-action" onClick={shoot}>Shoot 🏀</button> : <button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={start}>{phase === 'over' ? 'Play again' : 'Start shooting'}</button>}<p className="arcade-hint" role="status">{message}</p></div>;
}

const randomPieces = () => Array.from({ length: 3 }, () => BLOCK_SHAPES[Math.floor(Math.random() * BLOCK_SHAPES.length)]);
export function VineBlocks({ progress, save, saving, pendingSave, points }) {
  const [board, setBoard] = useState(Array(36).fill(0)); const [pieces, setPieces] = useState(randomPieces); const [selected, setSelected] = useState(0); const [score, setScore] = useState(0); const [over, setOver] = useState(false);
  const drop = (index) => { if (over || saving || pendingSave || !pieces[selected]) return; const result = placeBlocks(board, pieces[selected], Math.floor(index / 6), index % 6); if (!result) return; const remaining = pieces.map((piece, i) => i === selected ? null : piece); const nextPieces = remaining.every((piece) => !piece) ? randomPieces() : remaining; const nextScore = score + result.points; points.add('blocks', result.points); setBoard(result.board); setScore(nextScore); setPieces(nextPieces); setSelected(Math.max(0, nextPieces.findIndex(Boolean))); if (!blocksCanPlace(result.board, nextPieces)) { setOver(true); save({ game: 'blocks', score: nextScore }); } };
  const reset = () => { setBoard(Array(36).fill(0)); setPieces(randomPieces()); setSelected(0); setScore(0); setOver(false); };
  return <div className="arcade-game"><h2>Vine Blocks 🧩</h2><p>Choose a shape, then tap its top-left position on the board. Fill rows or columns to clear them.</p><div className="arcade-score">{score} <small>POINTS · BEST {Math.max(bestFor(progress, 'blocks'), score)}</small></div><div className="blocks-board" aria-label="Blocks board">{board.map((cell, index) => <button type="button" key={index} className={cell ? 'filled' : ''} disabled={over} onClick={() => drop(index)} aria-label={`Row ${Math.floor(index / 6) + 1}, column ${index % 6 + 1}${cell ? ', occupied' : ''}`} />)}</div><div className="blocks-pieces" aria-label="Choose a block">{pieces.map((piece, i) => <button type="button" key={i} disabled={!piece || over} className={selected === i ? 'selected' : ''} aria-label={`Shape ${i + 1}${selected === i ? ', selected' : ''}`} onClick={() => setSelected(i)}><span className="blocks-mini">{Array.from({ length: 9 }, (_, n) => <i key={n} className={piece?.some(([y, x]) => y === Math.floor(n / 3) && x === n % 3) ? 'filled' : ''} />)}</span></button>)}</div>{over && <><p className="arcade-result">No more space! You scored {score}.</p><button className="arcade-action" disabled={saving || Boolean(pendingSave)} onClick={reset}>Play again</button></>}</div>;
}
