import { useEffect, useRef, useState } from 'react';
import { createClientRequestId } from '../../../utils/requestId';
import { createFruitSliceKnifeRound } from './fruitSliceKnifeRound';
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
const SPECIAL_PICKUPS = [
  { id: 'yigas-dagger', type: 'yiga-dagger', walletKey: 'yigasDagger', name: "Yiga's Dagger", icon: '🗡️', points: 15 },
  { id: 'onahs-dagger', type: 'onah-dagger', walletKey: 'onahsDagger', name: "Onah's Dagger", icon: '⚔️', points: 16 },
  { id: 'gideons-rain', type: 'gideon-rain', walletKey: 'gideonsRain', name: "Gideon's Rain", icon: '🌧️', points: 15 },
];
const POWERUP_PICKUPS = [
  { id: 'bomb-shield', walletKey: 'bombShield', name: 'Bomb Shield', icon: '🛡️' },
  { id: 'combo-juice', walletKey: 'comboJuice', name: 'Combo Juice', icon: '🧃' },
  { id: 'fruit-magnet', walletKey: 'fruitMagnet', name: 'Fruit Magnet', icon: '🧲' },
];
export function FruitSlice({ progress, save, saving, pendingSave, username, points, sliceTrail = '', superKnife = false, knifeRemaining = 0, onConsumeKnife, zombixRemaining = 0, onRevive, onPrepareZombix, specialItems = {}, onUseSpecialItem, powerups = {}, onUsePowerup, onExitGame }) {
  const [knifeChecking, setKnifeChecking] = useState(false);
  const [roundBoosted, setRoundBoosted] = useState(false);
  const knifeRound = useRef(createFruitSliceKnifeRound(false, ''));
  const knifeCheckingRef = useRef(false);
  const [reviving, setReviving] = useState(false);
  const [reviveError, setReviveError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [activeDagger, setActiveDagger] = useState('');
  const [daggerSeconds, setDaggerSeconds] = useState(0);
  const [specialChecking, setSpecialChecking] = useState(false);
  const revivePending = useRef(false);
  const specialCheckingRef = useRef(false);
  const activeDaggerRef = useRef('');
  const daggerEndsAt = useRef(0);
  const daggerPausedAt = useRef(null);
  const specialSpawned = useRef({});
  const specialSpawnAt = useRef(0);
  const powerupSpawned = useRef({});
  const powerupSpawnAt = useRef(0);
  const bombShieldActiveRef = useRef(false);
  const comboJuiceHitsRef = useRef(0);
  const fruitMagnetUntilRef = useRef(0);
  const [bombShieldActive, setBombShieldActive] = useState(false);
  const [comboJuiceHits, setComboJuiceHits] = useState(0);
  const [fruitMagnetSeconds, setFruitMagnetSeconds] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [showHowToPlay, setShowHowToPlay] = useState(false);
  const mobileQuery = '(max-width: 768px), (max-height: 500px) and (pointer: coarse)';
  const exitFullscreen = () => setFullscreen(false);
  const toggleFullscreen = () => {
    if (fullscreen) { exitFullscreen(); return; }
    if (!window.matchMedia(mobileQuery).matches) return;
    setFullscreen(true);
  };
  useEffect(() => {
    const query = window.matchMedia(mobileQuery);
    const onResize = () => { if (!query.matches) exitFullscreen(); };
    const onKey = (event) => { if (event.key === 'Escape') exitFullscreen(); };
    query.addEventListener('change', onResize);
    document.addEventListener('keydown', onKey);
    return () => {
      query.removeEventListener('change', onResize);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => {
    if (!fullscreen) return undefined;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, [fullscreen]);
  useEffect(() => {
    if (!showHowToPlay) return undefined;
    const closeOnEscape = (event) => { if (event.key === 'Escape') setShowHowToPlay(false); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [showHowToPlay]);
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
  const [idlePaused, setIdlePaused] = useState(false);
  const [message, setMessage] = useState('');
  const announcementKey = `vine_fruit_slice_powerups_v2:${String(username || 'player').toLowerCase()}`;
  const [showAnnouncement, setShowAnnouncement] = useState(() => {
    try { return localStorage.getItem(announcementKey) !== 'seen'; } catch { return true; }
  });
  const scoreRef = useRef(0), timeRef = useRef(60), comboRef = useRef(0), phaseRef = useRef('ready'), counter = useRef(0);
  const itemsRef = useRef([]), frozenAt = useRef(null), freezeTimer = useRef(null), freezeDeadline = useRef(null), freezeRemaining = useRef(0), freezeElapsed = useRef(0), idlePausedRef = useRef(false), idlePausedAt = useRef(null), timeMachineUsed = useRef(false), timeMachineSpawned = useRef(false), mysteryMilestone = useRef(0);
  const settings = fruitSliceLevelSettings(phase === 'cleared' ? checkpoint.level - 1 : checkpoint.level);
  const busy = saving || Boolean(pendingSave);
  const setBoard = (next) => { itemsRef.current = next; setItems(next); };
  const newFruit = (type = 'fruit', specialId = '', powerupId = '') => ({ id: counter.current++, type, specialId, powerupId, icon: FRUITS[Math.floor(Math.random() * FRUITS.length)], x: 8 + Math.random() * 76, y: 12 + Math.random() * 64, created: Date.now() });
  const stopFreeze = () => { stopFrozenSound(); clearTimeout(freezeTimer.current); freezeTimer.current = null; freezeDeadline.current = null; freezeRemaining.current = 0; freezeElapsed.current = 0; frozenAt.current = null; setFrozen(false); };
  const finishTimeMachine = () => {
    if (frozenAt.current !== null) setBoard(itemsRef.current.map((item) => ({ ...item, created: item.created + freezeElapsed.current + Date.now() - frozenAt.current })));
    stopFrozenSound(); frozenAt.current = null; freezeTimer.current = null; freezeDeadline.current = null; freezeRemaining.current = 0; freezeElapsed.current = 0; setFrozen(false); setMessage('Time is moving again!');
  };
  const scheduleTimeMachineEnd = (duration) => {
    clearTimeout(freezeTimer.current);
    freezeRemaining.current = duration;
    freezeDeadline.current = Date.now() + duration;
    freezeTimer.current = setTimeout(finishTimeMachine, duration);
  };
  const pauseForIdle = () => {
    if (phaseRef.current !== 'playing' || idlePausedRef.current) return;
    idlePausedRef.current = true; idlePausedAt.current = Date.now(); setIdlePaused(true);
    if (activeDaggerRef.current) daggerPausedAt.current = Date.now();
    if (freezeTimer.current) { freezeRemaining.current = Math.max(0, (freezeDeadline.current || Date.now()) - Date.now()); freezeElapsed.current += Date.now() - (frozenAt.current || Date.now()); clearTimeout(freezeTimer.current); freezeTimer.current = null; }
  };
  const resumeFromIdle = () => {
    if (!idlePausedRef.current) return;
    const pausedFor = Date.now() - (idlePausedAt.current || Date.now());
    if (daggerPausedAt.current) { daggerEndsAt.current += Date.now() - daggerPausedAt.current; daggerPausedAt.current = null; }
    if (pausedFor > 0) setBoard(itemsRef.current.map((item) => ({ ...item, created: item.created + pausedFor })));
    if (frozenAt.current !== null) { frozenAt.current = Date.now(); scheduleTimeMachineEnd(freezeRemaining.current); }
    idlePausedRef.current = false; idlePausedAt.current = null; setIdlePaused(false);
  };
  const pauseGame = () => {
    if (phaseRef.current === 'playing' && !knifeCheckingRef.current) pauseForIdle();
  };
  const leaveToArcade = async () => {
    if (leaving || !onExitGame) return;
    pauseGame();
    setLeaving(true);
    try {
      await journey.flush();
      await save({ game: 'slice', score: scoreRef.current });
    } finally {
      onExitGame();
    }
  };
  useEffect(() => () => clearTimeout(freezeTimer.current), []);
  useEffect(() => {
    if (phase !== 'playing' || idlePaused) return undefined;
    let idleTimer;
    const pause = () => { clearTimeout(idleTimer); pauseForIdle(); };
    const activity = () => { clearTimeout(idleTimer); idleTimer = setTimeout(pause, 15000); };
    const visibility = () => { if (document.hidden) pause(); };
    activity();
    document.addEventListener('pointerdown', activity, true);
    document.addEventListener('pointermove', activity, true);
    document.addEventListener('keydown', activity, true);
    document.addEventListener('visibilitychange', visibility);
    return () => { clearTimeout(idleTimer); document.removeEventListener('pointerdown', activity, true); document.removeEventListener('pointermove', activity, true); document.removeEventListener('keydown', activity, true); document.removeEventListener('visibilitychange', visibility); };
  }, [phase, idlePaused]);
  useEffect(() => {
    if (!activeDagger) return undefined;
    const timer = setInterval(() => {
      const remaining = Math.max(0, daggerEndsAt.current - Date.now());
      setDaggerSeconds(Math.ceil(remaining / 1000));
      if (!remaining) {
        activeDaggerRef.current = '';
        setActiveDagger('');
        setDaggerSeconds(0);
        if (phaseRef.current === 'playing') setMessage('The dagger charge has faded.');
      }
    }, 250);
    return () => clearInterval(timer);
  }, [activeDagger]);
  useEffect(() => {
    if (!fruitMagnetSeconds) return undefined;
    const timer = setInterval(() => {
      const remaining = Math.max(0, fruitMagnetUntilRef.current - Date.now());
      setFruitMagnetSeconds(Math.ceil(remaining / 1000));
      if (!remaining) setFruitMagnetSeconds(0);
    }, 250);
    return () => clearInterval(timer);
  }, [fruitMagnetSeconds]);
  useEffect(() => {
    if (phase !== 'playing') return undefined;
    const timer = mode === 'timed' ? setInterval(() => {
      if (idlePausedRef.current || frozenAt.current !== null || knifeCheckingRef.current) return;
      timeRef.current -= 1;
      setTime(Math.max(0, timeRef.current));
      if (timeRef.current <= 0 && phaseRef.current === 'playing') {
        phaseRef.current = 'over'; setPhase('over'); save({ game: 'slice', score: scoreRef.current });
      }
    }, 1000) : null;
    const spawn = setInterval(() => {
      if (phaseRef.current !== 'playing' || idlePausedRef.current || frozenAt.current !== null || knifeCheckingRef.current) return;
      const now = Date.now();
      const timeFruit = itemsRef.current.filter((item) => item.type === 'time');
      const currentItems = itemsRef.current.filter((item) => {
        if (item.type === 'time') return false;
        const lifetime = item.powerupId ? 5000 : 1800;
        return now - item.created < lifetime;
      });
      const current = [...currentItems.slice(-6), ...timeFruit].map((item) => {
        if (fruitMagnetUntilRef.current <= now || !['fruit', 'mystery'].includes(item.type)) return item;
        return { ...item, x: item.x + (50 - item.x) * 0.18, y: item.y + (42 - item.y) * 0.18 };
      });
      POWERUP_PICKUPS.forEach((powerup) => {
        if (powerupSpawned.current[powerup.id] && !current.some((item) => item.powerupId === powerup.id)) powerupSpawned.current[powerup.id] = false;
      });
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
      const availableSpecials = SPECIAL_PICKUPS.filter((special) => Number(specialItems?.[special.walletKey] || 0) > 0 && !specialSpawned.current[special.id] && !current.some((item) => item.specialId === special.id) && (!activeDaggerRef.current || special.id === 'gideons-rain'));
      if (availableSpecials.length && now >= specialSpawnAt.current) {
        const special = availableSpecials[Math.floor(Math.random() * availableSpecials.length)];
        fresh.push(newFruit(special.type, special.id));
        specialSpawned.current[special.id] = true;
        specialSpawnAt.current = now + 5000;
      }
      const availablePowerups = POWERUP_PICKUPS.filter((powerup) => Number(powerups?.[powerup.walletKey] || 0) > 0 && !powerupSpawned.current[powerup.id] && !current.some((item) => item.powerupId === powerup.id));
      if (availablePowerups.length && now >= powerupSpawnAt.current) {
        const powerup = availablePowerups[Math.floor(Math.random() * availablePowerups.length)];
        fresh.push(newFruit('powerup', '', powerup.id));
        powerupSpawned.current[powerup.id] = true;
        powerupSpawnAt.current = now + 5000;
      }
      setBoard([...current, ...fresh]);
    }, mode === 'levels' ? settings.spawnMs : 500);
    return () => { clearInterval(timer); clearInterval(spawn); };
  }, [phase, mode, settings.bombChance, settings.spawnMs, specialItems, powerups]);
  const activateTimeMachine = () => {
    playSound('freeze');
    playSound('frozenTime');
    timeMachineUsed.current = true;
    freezeElapsed.current = 0; frozenAt.current = Date.now(); setFrozen(true); setMessage('⏳ Time Machine! Slice the frozen fruit.');
    // Give the player a wave to slice if the last hit cleared the screen.
    if (!itemsRef.current.some((item) => item.type !== 'bomb')) setBoard([...itemsRef.current, newFruit(), newFruit(), newFruit()]);
    scheduleTimeMachineEnd(FRUIT_SLICE_FREEZE_MS);
  };
  const activateSpecialPickup = async (target) => {
    const special = SPECIAL_PICKUPS.find((item) => item.id === target.specialId);
    if (!special || !onUseSpecialItem || specialCheckingRef.current) return;
    specialCheckingRef.current = true;
    setSpecialChecking(true);
    try {
      const data = await onUseSpecialItem(special.id);
      if (!data?.usedSpecialItem) throw new Error('Could not activate this item. Please try again.');
      const boardBefore = itemsRef.current;
      specialSpawned.current[special.id] = false;
      specialSpawnAt.current = Date.now() + 5000;
      if (special.id === 'gideons-rain') {
        const destroyed = boardBefore.length;
        const gained = destroyed * special.points;
        comboRef.current += destroyed;
        setCombo(comboRef.current);
        journey.add(gained);
        scoreRef.current += gained;
        setScore(scoreRef.current);
        setBoard([]);
        playSound('mystery');
        setMessage(`🌧️ Gideon's Rain! ${destroyed} items washed away for ${gained} points.`);
        if (mode === 'levels' && scoreRef.current >= settings.target) {
          const next = { level: checkpoint.level + 1, points: checkpoint.points + scoreRef.current };
          void journey.flush();
          stopFreeze();
          phaseRef.current = 'cleared';
          setPhase('cleared');
          setCheckpoint(next);
          save({ game: 'slice', score: scoreRef.current, slice_level: next.level, slice_points: next.points });
        }
      } else {
        activeDaggerRef.current = special.id;
        daggerEndsAt.current = Date.now() + 30000;
        setDaggerSeconds(30);
        setActiveDagger(special.id);
        playSound('mystery');
        setMessage(`${special.icon} ${special.name} active for 30 seconds · ${special.points} points per slice.`);
      }
    } catch (error) {
      setMessage(error.message || `Could not activate ${special.name}. Tap it again.`);
    } finally {
      specialCheckingRef.current = false;
      setSpecialChecking(false);
    }
  };
  const activatePowerup = async (target) => {
    const powerup = POWERUP_PICKUPS.find((item) => item.id === target.powerupId);
    if (!powerup || !onUsePowerup || specialCheckingRef.current) return;
    specialCheckingRef.current = true;
    setSpecialChecking(true);
    try {
      const data = await onUsePowerup(powerup.id);
      if (!data?.usedPowerup) throw new Error('Could not activate this power-up. Please try again.');
      powerupSpawned.current[powerup.id] = false;
      powerupSpawnAt.current = Date.now() + 5000;
      if (powerup.id === 'bomb-shield') {
        bombShieldActiveRef.current = true;
        setBombShieldActive(true);
        setMessage('🛡️ Bomb Shield active. Your next bomb hit is absorbed.');
      } else if (powerup.id === 'combo-juice') {
        comboJuiceHitsRef.current = 10;
        setComboJuiceHits(10);
        setMessage('🧃 Combo Juice active. Your next 10 fruit count twice toward your combo.');
      } else {
        fruitMagnetUntilRef.current = Date.now() + 12000;
        setFruitMagnetSeconds(12);
        setMessage('🧲 Fruit Magnet active. Nearby fruit is being pulled toward the slice zone.');
      }
      setBoard(itemsRef.current.filter((item) => item.id !== target.id));
    } catch (error) {
      setMessage(error.message || `Could not activate ${powerup.name}. Tap it again.`);
    } finally {
      specialCheckingRef.current = false;
      setSpecialChecking(false);
    }
  };
  const hit = async (id) => {
    if (phaseRef.current !== 'playing' || idlePausedRef.current || knifeCheckingRef.current || specialCheckingRef.current) return;
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    if (target?.type === 'time') {
      setBoard(itemsRef.current.filter((item) => item.id !== id));
      activateTimeMachine();
      return;
    }
    if (target.powerupId) {
      await activatePowerup(target);
      return;
    }
    if (target.specialId) {
      await activateSpecialPickup(target);
      return;
    }
    const round = knifeRound.current;
    if (target.type !== 'bomb' && round.needsActivation) {
      knifeCheckingRef.current = true; setKnifeChecking(true);
      const startedAt = Date.now();
      try {
        setRoundBoosted(await round.activate(onConsumeKnife));
      } catch (error) {
        setMessage(error.message || 'Could not activate Super Knife. Tap a fruit to retry.');
        return;
      } finally {
        // Preserve fruit lifetime while the server confirms the first slice.
        const pausedMs = Date.now() - startedAt;
        setBoard(itemsRef.current.map((item) => ({ ...item, created: item.created + pausedMs })));
        knifeCheckingRef.current = false; setKnifeChecking(false);
      }
      if (knifeRound.current !== round || phaseRef.current !== 'playing') return;
    }
    const result = resolveFruitSliceHit(itemsRef.current, id);
    if (!result) return;
    if (result.bomb) playSound('bomb');
    else if (result.mystery) playSound('mystery');
    else playSound('slice');
    setBoard(result.remaining);
    if (result.bomb) {
      if (bombShieldActiveRef.current) {
        bombShieldActiveRef.current = false;
        setBombShieldActive(false);
        setMessage('🛡️ Bomb Shield absorbed the hit. Keep slicing!');
        return;
      }
      void journey.flush();
      stopFreeze(); phaseRef.current = 'over'; setPhase('over'); setMessage('');
      save({ game: 'slice', score: scoreRef.current });
      return;
    }
    const oldCombo = comboRef.current;
    const juiceHits = comboJuiceHitsRef.current;
    const comboBonus = juiceHits > 0 ? result.fruitCount : 0;
    comboRef.current += result.fruitCount + comboBonus; setCombo(comboRef.current);
    const activeDaggerMeta = SPECIAL_PICKUPS.find((item) => item.id === activeDaggerRef.current);
    const gained = activeDaggerMeta ? result.fruitCount * activeDaggerMeta.points : scoreFruitSliceHits(oldCombo + comboBonus, result.fruitCount, round.boosted);
    if (juiceHits > 0) {
      comboJuiceHitsRef.current = Math.max(0, juiceHits - result.fruitCount);
      setComboJuiceHits(comboJuiceHitsRef.current);
    }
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
  const revive = async () => {
    if (phaseRef.current !== 'over' || revivePending.current || busy || zombixRemaining < 1) return;
    revivePending.current = true; setReviving(true); setReviveError('');
    try {
      await onRevive();
      stopFreeze(); setBoard([]);
      if (mode === 'timed' && timeRef.current <= 0) { timeRef.current = 15; setTime(15); }
      phaseRef.current = 'playing'; setPhase('playing'); setMessage('🧪 Zombix revived you! Your score lives on.');
    } catch (error) { setReviveError(error.message || 'Could not revive. Please try again.'); }
    finally { revivePending.current = false; setReviving(false); }
  };
  const resetPowerupsForRun = () => {
    bombShieldActiveRef.current = false; setBombShieldActive(false);
    comboJuiceHitsRef.current = 0; setComboJuiceHits(0);
    fruitMagnetUntilRef.current = 0; setFruitMagnetSeconds(0);
    powerupSpawned.current = {}; powerupSpawnAt.current = Date.now() + 1500;
  };
  const start = () => {
    knifeRound.current = createFruitSliceKnifeRound(superKnife, createClientRequestId('knife-round')); setRoundBoosted(false);
    idlePausedRef.current = false; idlePausedAt.current = null; setIdlePaused(false);
    activeDaggerRef.current = ''; daggerEndsAt.current = 0; daggerPausedAt.current = null; setActiveDagger(''); setDaggerSeconds(0); specialSpawned.current = {}; specialSpawnAt.current = Date.now() + 2500; resetPowerupsForRun(); specialCheckingRef.current = false; setSpecialChecking(false);
    setReviveError(''); stopFreeze(); scoreRef.current = 0; timeRef.current = 60; comboRef.current = 0; timeMachineUsed.current = false; timeMachineSpawned.current = false; mysteryMilestone.current = 0; phaseRef.current = 'playing';
    setScore(0); setCombo(0); setTime(60); setBoard([]); setMessage(''); setPhase('playing');
  };
  const changeMode = (nextMode) => { knifeRound.current = createFruitSliceKnifeRound(false, ''); setRoundBoosted(false); activeDaggerRef.current = ''; daggerEndsAt.current = 0; daggerPausedAt.current = null; setActiveDagger(''); setDaggerSeconds(0); specialSpawned.current = {}; specialSpawnAt.current = 0; resetPowerupsForRun(); setReviveError(''); stopFreeze(); setMode(nextMode); setPhase('ready'); phaseRef.current = 'ready'; setScore(0); setCombo(0); setTime(60); setBoard([]); setMessage(''); };
  const dismissAnnouncement = () => { try { localStorage.setItem(announcementKey, 'seen'); } catch { /* Dismiss for this visit. */ } setShowAnnouncement(false); };
  const complete = checkpoint.level > MAX_SLICE_LEVEL;
  const levelTotal = journey.total;
  const knifeReady = phase === 'ready' ? superKnife : phase === 'playing' && knifeRound.current.needsActivation;
  const activeDaggerMeta = SPECIAL_PICKUPS.find((item) => item.id === activeDagger);
  return <div className={`arcade-game slice-game${fullscreen ? ' slice-fullscreen' : ''}`}><div className="slice-heading"><h2>Fruit Slice 🍉</h2>
    {(phase !== 'over' || fullscreen) && <button type="button" className="slice-fullscreen-toggle" aria-pressed={fullscreen} onClick={toggleFullscreen}>{fullscreen ? '↙ Exit fullscreen' : '⛶ Fullscreen'}</button>}<button type="button" aria-label="Fruit Slice sound" aria-pressed={soundOn} onClick={toggleSound}>{soundOn ? '🔊 Sound on' : '🔇 Sound off'}</button></div>
    {showAnnouncement && <div className="slice-whats-new" role="region" aria-label="New in Fruit Slice"><div><strong>New power-ups! ✨</strong><p>Build a streak to find the mystery fruit—it slices every regular fruit on screen. At level 10 and every five levels after, slice 10 fruit to reveal the Time Machine fruit. Slice it to freeze the board for six seconds!</p></div><button type="button" onClick={dismissAnnouncement} aria-label="Dismiss Fruit Slice update">✕</button></div>}
    <p className="arcade-hint" role="status">{journey.total.toLocaleString()} journey points · {journey.status || 'Every fruit counts'}</p>
    <div className={`slice-knife-status${roundBoosted || knifeReady ? ' active' : ''}`} role="status"><span aria-hidden="true">🔪</span><strong>{knifeChecking ? 'Activating Super Knife…' : specialChecking ? 'Activating item…' : roundBoosted ? 'SUPER KNIFE ON' : knifeReady ? 'Super Knife ready' : 'Standard knife'}</strong><span>{roundBoosted ? '×2 this round' : knifeReady ? 'First fruit uses 1 round' : '×1 slice points'}</span><small>{knifeRemaining} rounds left{roundBoosted ? ' · Current round stays boosted' : ''}</small></div>
    {activeDaggerMeta && <div className="slice-dagger-status" role="status"><span aria-hidden="true">{activeDaggerMeta.icon}</span><strong>{activeDaggerMeta.name} ACTIVE</strong><span>{daggerSeconds}s left · {activeDaggerMeta.points} points per slice</span></div>}
    <button type="button" className="slice-learn-button" onClick={() => setShowHowToPlay(true)}>📖 Learn how to play</button>
    {showHowToPlay && <div className="slice-guide-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) setShowHowToPlay(false); }}>
      <section className="slice-guide-dialog" role="dialog" aria-modal="true" aria-labelledby="slice-guide-title">
        <header className="slice-guide-heading"><div><small>FRUIT SLICE GUIDE</small><h3 id="slice-guide-title">Ready to slice? 🍉</h3></div><button type="button" onClick={() => setShowHowToPlay(false)} aria-label="Close guide">✕</button></header>
        <div className="slice-guide-grid">
          <article><span aria-hidden="true">👆</span><div><strong>How to play</strong><p>Tap fruit or swipe across it to slice. Regular fruit earns 10 points. Every fifth fruit in your streak earns 20 points. Super Knife doubles your slice points.</p></div></article>
          <article><span aria-hidden="true">🎮</span><div><strong>Game modes</strong><p><b>Levels:</b> reach the point goal shown for your current level to unlock the next one. Your level is saved, so you can retry from your checkpoint. <b>60 seconds:</b> score as much as you can before the timer ends. <b>Endless:</b> there is no timer. Keep slicing for a high score until a bomb ends your run. Choose a mode first, then press the separate start button.</p></div></article>
          <article><span aria-hidden="true">🔪</span><div><strong>Super Knife</strong><p>Load it before a run from Vine Shop. Each purchase gives you three boosted rounds. The first fruit you slice in a round uses one charge and doubles your points for that round.</p></div></article>
          <article><span aria-hidden="true">💣</span><div><strong>Bombs and Zombix</strong><p>A sliced bomb ends your current run. Load Zombix before playing to carry two revives. If you have one left after a bomb, use it to continue with your score. In 60 seconds mode, a revive after time runs out also gives you 15 more seconds.</p></div></article>
          <article><span aria-hidden="true">🛡️</span><div><strong>Fruit Slice power-ups</strong><p>Load Bomb Shield, Combo Juice, or Fruit Magnet in Vine Shop before you start. Each loaded item appears as a glowing collectible during the run. Tap Bomb Shield to absorb one bomb, Combo Juice to make your next 10 fruit count twice toward your combo, or Fruit Magnet to pull nearby fruit toward the centre.</p></div></article>
          <article><span aria-hidden="true">🍇</span><div><strong>Mystery Fruit</strong><p>Build a streak and a purple mystery fruit may appear. Slice it to clear every regular fruit on screen at once and score for those fruit. Bombs and the Time Machine fruit stay on the board.</p></div></article>
          <article><span aria-hidden="true">🍊</span><div><strong>Time Machine</strong><p>In Levels mode, it can appear after your first 10 fruit slices on level 10 and every fifth level after that. Slice it to freeze the board for six seconds so you can safely slice the fruit on screen.</p></div></article>
          <article><span aria-hidden="true">🗡️</span><div><strong>Dedication collection</strong><p>Yiga's Dagger and Onah's Dagger appear as tappable pickups when loaded. They score 15 or 16 points per fruit for 30 seconds. Gideon's Rain clears every item on screen, including bombs, for 15 points per item.</p></div></article>
          <article><span aria-hidden="true">🏆</span><div><strong>What you earn</strong><p>Every slice adds journey points toward the arcade leaderboard and Vine Cash. Every 10 lifetime points earns VC$10. Each 10,000 point milestone unlocks a crate. Opening it gives VC$10,000 and game items.</p></div></article>
        </div>
        <button type="button" className="slice-guide-done" onClick={() => setShowHowToPlay(false)}>Got it, let’s play</button>
      </section>
    </div>}
    {mode === 'levels' ? <section className="slice-level-card" aria-label="Fruit Slice level progress">
      <div className="slice-level-topline">
        <div className="slice-level-current"><span>YOUR FRUIT JOURNEY</span><strong>{complete ? 'Journey complete' : `Level ${phase === 'cleared' ? checkpoint.level - 1 : checkpoint.level}`}</strong></div>
        <div className="slice-level-total"><span>LIFETIME POINTS</span><strong>{levelTotal.toLocaleString()}</strong></div>
      </div>
      <div className="slice-level-progress">
        <div className="slice-level-progress-label"><span>{phase === 'cleared' ? 'Level goal reached' : 'Level goal'}</span><strong>{phase === 'cleared' ? `${settings.target.toLocaleString()} / ${settings.target.toLocaleString()} pts` : `${Math.min(score, settings.target).toLocaleString()} / ${settings.target.toLocaleString()} pts`}</strong></div>
        <progress max={settings.target} value={phase === 'cleared' ? settings.target : Math.min(score, settings.target)} aria-label="Current level goal progress" />
      </div>
      <div className="slice-level-footer"><span><i aria-hidden="true">✓</i> Saved checkpoint <strong>{checkpoint.points.toLocaleString()}</strong></span><span><i aria-hidden="true">★</i> Best round <strong>{bestFor(progress, 'slice').toLocaleString()}</strong></span></div>
    </section> : <div className="arcade-score">{score} <small>POINTS · {mode === 'timed' ? `${time}s` : 'ENDLESS'} · COMBO {combo} · BEST {Math.max(bestFor(progress, 'slice'), score)}</small></div>}
    <div className="slice-zombix-inventory" role="status" aria-label={`Zombix, ${zombixRemaining} uses left`}><span>🧪 Zombix ({zombixRemaining})</span></div>
    <div className="slice-powerup-inventory" role="status" aria-label="Fruit Slice power-up inventory">{POWERUP_PICKUPS.map((powerup) => <span key={powerup.id}>{powerup.icon} {powerups?.[powerup.walletKey] || 0}</span>)}</div>
    {(bombShieldActive || comboJuiceHits > 0 || fruitMagnetSeconds > 0) && <div className="slice-powerup-status" role="status">{bombShieldActive && <span>🛡️ Shield ready</span>}{comboJuiceHits > 0 && <span>🧃 Combo ×2 · {comboJuiceHits} fruit</span>}{fruitMagnetSeconds > 0 && <span>🧲 Magnet · {fruitMagnetSeconds}s</span>}</div>}
    {phase === 'over' && <div className="slice-revive-card"><strong>Keep your score alive.</strong><p>{zombixRemaining > 0 ? `Use one Zombix revive to continue with ${score} points${mode === 'timed' && time <= 0 ? ' and 15 more seconds' : ''}.` : 'No Zombix loaded. Pick up two revives in Vine Shop before your next run.'}</p>{zombixRemaining > 0 ? <button type="button" disabled={busy || reviving} onClick={revive}>{reviving ? 'Reviving…' : '🧪 Revive · use 1 Zombix'}</button> : <button type="button" disabled={busy || reviving} onClick={onPrepareZombix}>🛍️ Load Zombix for next run</button>}{reviveError && <p role="alert">{reviveError}</p>}</div>}
    {phase === 'playing' && <div className="slice-stage-toolbar"><span>LIVE RUN</span><button type="button" className="slice-pause-toggle" onClick={pauseGame}>⏸ Pause</button></div>}
    <div className={`slice-stage${frozen ? ' slice-stage-frozen' : ''}${fruitMagnetSeconds > 0 ? ' slice-stage-magnet' : ''}`} onPointerMove={(event) => { if (!event.buttons && event.pointerType !== 'touch') return; const node = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-slice-id]'); if (!node) return; const id = Number(node.dataset.sliceId); const target = itemsRef.current.find((item) => item.id === id); if (target && !target.specialId && !target.powerupId) hit(id); }}>
      {phase === 'playing' ? items.map((item) => { const special = item.specialId ? SPECIAL_PICKUPS.find((pickup) => pickup.id === item.specialId) : null; const powerup = item.powerupId ? POWERUP_PICKUPS.find((pickup) => pickup.id === item.powerupId) : null; const itemClass = special ? `slice-special-pickup slice-special-${special.id}` : powerup ? `slice-powerup-pickup slice-powerup-${powerup.id}` : item.type === 'mystery' ? 'slice-mystery' : item.type === 'time' ? 'slice-time-fruit' : item.type === 'fruit' && sliceTrail ? `slice-trail-${sliceTrail.split('-')[1]}` : ''; return <button type="button" key={item.id} data-slice-id={item.id} className={itemClass} style={{ left: `${item.x}%`, top: `${item.y}%` }} onPointerDown={(event) => { event.preventDefault(); hit(item.id); }} onClick={() => hit(item.id)} aria-label={special ? `${special.name}: tap to activate` : powerup ? `${powerup.name}: tap to activate` : item.type === 'bomb' ? 'Bomb' : item.type === 'mystery' ? 'Mystery fruit: slice all fruit' : item.type === 'time' ? 'Time Machine fruit: slice to freeze time' : 'Slice fruit'}>{special ? special.icon : powerup ? powerup.icon : item.type === 'bomb' ? '💣' : item.type === 'mystery' ? '🍇' : item.type === 'time' ? '🍊' : item.icon}</button>; }) : <span>{phase === 'cleared' ? complete ? 'Fruit Slice champion! 🏆' : `Level ${checkpoint.level - 1} cleared! 🍉` : phase === 'over' ? mode === 'levels' ? 'Bomb! Try this level again 🍉' : `Round over · ${score} points` : 'Ready to slice? 🍉'}</span>}
      {idlePaused && phase === 'playing' && <div className="slice-idle-pause" role="dialog" aria-label="Fruit Slice paused"><div><strong>⏸ Game paused</strong><p>Your run is safe. Resume when you’re ready.</p><div className="slice-pause-actions"><button type="button" onClick={resumeFromIdle} disabled={leaving}>Continue playing</button><button type="button" className="slice-pause-exit" onClick={leaveToArcade} disabled={leaving}>{leaving ? 'Saving run…' : 'Back to Arcade'}</button></div></div></div>}
      {phase === 'playing' && frozen && <div className="slice-freeze-badge">❄️ TIME FROZEN</div>}
    </div>
    {phase === 'playing' && <p className="slice-power-message" role="status">{knifeChecking ? 'Confirming your knife use. Board and timer paused…' : message || (mode === 'levels' && isFruitSliceTimeLevel(checkpoint.level) && !timeMachineUsed.current ? `Time Machine: ${Math.min(combo, 10)}/10 fruit` : `Streak: ${combo} fruit`)}</p>}
    {phase !== 'playing' && <><section className="slice-mode-picker" aria-label="Choose a Fruit Slice game mode"><span className="slice-section-label">GAME MODE</span><div className="arcade-modes" role="group" aria-label="Select Fruit Slice mode"><button type="button" disabled={busy || reviving} aria-pressed={mode === 'levels'} onClick={() => changeMode('levels')}>Levels</button><button type="button" disabled={busy || reviving} aria-pressed={mode === 'timed'} onClick={() => changeMode('timed')}>60 seconds</button><button type="button" disabled={busy || reviving} aria-pressed={mode === 'endless'} onClick={() => changeMode('endless')}>Endless</button></div></section>{!(mode === 'levels' && complete) && <div className="slice-start-panel"><span className="slice-section-label">READY TO PLAY</span><button className="arcade-action" disabled={busy || reviving} onClick={start}>{mode === 'levels' ? phase === 'cleared' ? `Next: Level ${checkpoint.level} →` : phase === 'over' ? `Retry level ${checkpoint.level}` : `Play level ${checkpoint.level}` : phase === 'over' ? 'Play again' : 'Start slicing'}</button></div>}{mode === 'levels' && <p className="arcade-hint">Clear each level to save your total and unlock the next. If you hit a bomb, retry from your last checkpoint. Every sliced fruit adds to your journey points and leaderboard score, even if you hit a bomb.</p>}</>}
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
