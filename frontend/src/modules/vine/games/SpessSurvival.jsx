import { useEffect, useRef, useState } from 'react';
import './SpessSurvival.css';
import { createRunnerSounds } from './runnerSounds';

const MAZE = [
  '##################',
  '#................#',
  '#.BBBB....LLLL...#',
  '#.BBBB....LLLL...#',
  '#................#',
  '#...SSSS....KKK..#',
  '#...SSSS....KKK..#',
  '#................#',
  '#................#',
  '##################',
];

const LEVELS = [
  { duration: 20, quota: 4, spawnMs: 1500, moveMs: 1050, playerMs: 750, maxZex: 4 },
  { duration: 23, quota: 6, spawnMs: 1250, moveMs: 900, playerMs: 650, maxZex: 5 },
  { duration: 26, quota: 8, spawnMs: 1050, moveMs: 780, playerMs: 550, maxZex: 6 },
  { duration: 29, quota: 10, spawnMs: 900, moveMs: 680, playerMs: 450, maxZex: 7 },
  { duration: 32, quota: 13, spawnMs: 780, moveMs: 590, playerMs: 360, maxZex: 8 },
];

const WIDTH = MAZE[0].length;
const HEIGHT = MAZE.length;
const AUTO_MOVE_MS = 360;
const SPAWN_POINTS = [
  { x: 1, y: 1 }, { x: WIDTH - 2, y: 1 },
  { x: 1, y: HEIGHT - 2 }, { x: WIDTH - 2, y: HEIGHT - 2 },
  { x: 5, y: 1 }, { x: 9, y: HEIGHT - 2 },
];
const LOCATIONS = [
  { name: 'Boys Dormitory', icon: '🛏️', x: 3, y: 2, cell: 'B' },
  { name: 'Laboratory Block', icon: '🧪', x: 12, y: 2, cell: 'L' },
  { name: 'Senior Four Block', icon: '📚', x: 5, y: 5, cell: 'S' },
  { name: 'Kitchen Area', icon: '🍽️', x: 13, y: 5, cell: 'K' },
];
const COLLECTIBLE_SPOTS = [{ x: 2, y: 1 }, { x: 15, y: 1 }, { x: 2, y: 8 }];
const SURVIVAL_COLLECTIBLE_META = {
  kayabwexin: { icon: '💊', label: 'Kayabwexin' },
  guardianAngel: { icon: '👼', label: 'Guardian Angel' },
  spessNuke: { icon: '☢️', label: 'Spess Nuke' },
};

const isWall = (x, y) => !MAZE[y] || MAZE[y][x] !== '.';
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const inBounds = (x, y) => x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;

function hasLineOfSight(from, to) {
  if (from.x !== to.x && from.y !== to.y) return false;
  const stepX = Math.sign(to.x - from.x);
  const stepY = Math.sign(to.y - from.y);
  let x = from.x + stepX;
  let y = from.y + stepY;
  while (x !== to.x || y !== to.y) {
    if (isWall(x, y)) return false;
    x += stepX;
    y += stepY;
  }
  return true;
}

function nextZexStep(zex, player, occupied) {
  const options = [
    { x: zex.x + Math.sign(player.x - zex.x), y: zex.y },
    { x: zex.x, y: zex.y + Math.sign(player.y - zex.y) },
    { x: zex.x, y: zex.y + (player.y === zex.y ? 1 : -1) },
    { x: zex.x + (player.x === zex.x ? 1 : -1), y: zex.y },
  ].filter((candidate) => inBounds(candidate.x, candidate.y) && !isWall(candidate.x, candidate.y));
  options.sort((a, b) => distance(a, player) - distance(b, player));
  return options.find((candidate) => !occupied.has(`${candidate.x}:${candidate.y}`) || (candidate.x === player.x && candidate.y === player.y)) || zex;
}

const levelFor = (progress) => {
  const saved = Number(progress?.arcade?.survival?.state?.level || 1);
  return Math.min(LEVELS.length, Math.max(1, Number.isInteger(saved) ? saved : 1));
};

const makeCollectibles = (items) => Object.entries(SURVIVAL_COLLECTIBLE_META)
  .filter(([item]) => Number(items?.[item] || 0) > 0)
  .map(([item, meta], index) => ({ id: `collectible-${item}`, item, ...meta, ...(COLLECTIBLE_SPOTS[index] || COLLECTIBLE_SPOTS[0]) }));

const makeRun = (level, phase = 'ready') => ({
  phase,
  level,
  elapsed: 0,
  kills: 0,
  score: 0,
  health: 3,
  armor: 0,
  zombies: [],
  collectibles: [],
  guardianUntil: 0,
  nukeUntil: 0,
  message: phase === 'ready' ? 'Enter the maze and keep the Zex at range.' : 'Zex incoming.',
  lastSpawnAt: 0,
  lastMoveAt: 0,
  lastPlayerMoveAt: 0,
  lastAttackAt: 0,
});

export default function SpessSurvival({ progress, save, saving, pendingSave, points, survivalItems = {}, onUseSurvivalItem }) {
  const savedLevel = levelFor(progress);
  const [player, setPlayer] = useState({ x: 6, y: 1 });
  const playerRef = useRef(player);
  const directionRef = useRef({ x: 1, y: 0 });
  const survivalSounds = useRef(null);
  const firingTimer = useRef(null);
  const collectingRef = useRef(false);
  const [firing, setFiring] = useState(false);
  if (!survivalSounds.current) survivalSounds.current = createRunnerSounds();
  useEffect(() => () => {
    if (firingTimer.current) window.clearTimeout(firingTimer.current);
    survivalSounds.current?.close();
  }, []);
  const [run, setRun] = useState(() => makeRun(savedLevel));
  const runRef = useRef(run);
  const counter = useRef(0);
  const best = Number(progress?.arcade?.survival?.best || 0);
  const busy = saving || Boolean(pendingSave);

  const syncRun = (next) => {
    runRef.current = next;
    setRun(next);
  };

  const finishRun = (next, cleared = false) => {
    const level = next.level;
    const nextLevel = cleared ? Math.min(LEVELS.length, level + 1) : level;
    syncRun({ ...next, phase: cleared ? 'cleared' : 'wasted', message: cleared ? (level === LEVELS.length ? 'SPESS Survival champion! All five levels cleared.' : `Level ${level} secured. The next Zex wave is waiting.`) : 'The Zex overran the maze.' });
    void points.flush();
    void save({ game: 'survival', score: Math.max(best, next.score), survival_level: nextLevel });
  };

  const start = (level = runRef.current.level) => {
    const now = Date.now();
    playerRef.current = { x: 6, y: 1 };
    directionRef.current = { x: 1, y: 0 };
    setPlayer(playerRef.current);
    syncRun({ ...makeRun(level, 'playing'), collectibles: level >= 5 ? makeCollectibles(survivalItems) : [], lastSpawnAt: now, lastMoveAt: now, lastPlayerMoveAt: now, lastAttackAt: now });
  };

  const changeDirection = (dx, dy) => {
    if (runRef.current.phase !== 'playing') return;
    directionRef.current = { x: dx, y: dy };
    syncRun({ ...runRef.current, message: 'Direction changed. Keep moving and watch the lanes.' });
  };

  const collectItem = async (item) => {
    const current = runRef.current;
    if (current.phase !== 'playing' || collectingRef.current || !current.collectibles.some((collectible) => collectible.item === item)) return;
    collectingRef.current = true;
    try {
      if (!onUseSurvivalItem) throw new Error('This collectible is not available yet.');
      await onUseSurvivalItem(item);
      const latest = runRef.current;
      if (latest.phase !== 'playing' || !latest.collectibles.some((collectible) => collectible.item === item)) return;
      const now = Date.now();
      const remaining = latest.collectibles.filter((collectible) => collectible.item !== item);
      let next = { ...latest, collectibles: remaining };
      if (item === 'kayabwexin') {
        next.armor = latest.armor + 3;
        next.message = 'Kayabwexin active. Three Zex bites can be absorbed.';
      } else if (item === 'guardianAngel') {
        const cleared = latest.zombies.length;
        const gained = cleared * 25 * latest.level;
        if (gained) points.add('survival', gained);
        next.guardianUntil = now + 30000;
        next.zombies = [];
        next.kills = latest.kills + cleared;
        next.score = latest.score + gained;
        next.message = `Guardian Angel deployed for 30 seconds${cleared ? `. ${cleared} Zex cleared.` : '.'}`;
      } else if (item === 'spessNuke') {
        const cleared = latest.zombies.length;
        const gained = cleared * 25 * latest.level;
        if (gained) points.add('survival', gained);
        next.nukeUntil = now + 10000;
        next.zombies = [];
        next.kills = latest.kills + cleared;
        next.score = latest.score + gained;
        next.message = `Spess Nuke active for 10 seconds${cleared ? `. ${cleared} Zex erased.` : '.'}`;
      }
      syncRun(next);
    } catch (error) {
      syncRun({ ...runRef.current, message: error.message || 'Could not activate that collectible.' });
    } finally {
      collectingRef.current = false;
    }
  };

  const shoot = (zexId = null) => {
    const current = runRef.current;
    if (current.phase !== 'playing') return;
    const sound = survivalSounds.current;
    if (sound) void sound.unlock().then(() => sound.play('survivalFire')).catch(() => {});
    setFiring(true);
    if (firingTimer.current) window.clearTimeout(firingTimer.current);
    firingTimer.current = window.setTimeout(() => setFiring(false), 150);
    const clickedTarget = zexId ? current.zombies.find((zex) => zex.id === zexId) : null;
    const targets = clickedTarget
      ? (hasLineOfSight(playerRef.current, clickedTarget) ? [clickedTarget] : [])
      : current.zombies.filter((zex) => hasLineOfSight(playerRef.current, zex));
    if (!targets.length) {
      syncRun({ ...current, message: 'No Zex in line of sight. Move to a clear lane.' });
      return;
    }
    const targetIds = new Set(targets.map((zex) => zex.id));
    const gained = 25 * current.level * targets.length;
    points.add('survival', gained);
    const next = { ...current, zombies: current.zombies.filter((zex) => !targetIds.has(zex.id)), kills: current.kills + targets.length, score: current.score + gained, message: targets.length > 1 ? `Minigun burst. ${targets.length} Zex down. +${gained} points.` : `Zex down. +${gained} points.` };
    syncRun(next);
  };

  useEffect(() => {
    if (run.phase !== 'playing') return undefined;
    const level = LEVELS[run.level - 1];
    const timer = window.setInterval(() => {
      const current = runRef.current;
      if (current.phase !== 'playing') return;
      const now = Date.now();
      let next = { ...current, elapsed: Math.min(level.duration, current.elapsed + 0.25) };
      let zombies = current.zombies.map((zex) => ({ ...zex }));
      let message = current.message;
      const guardianActive = current.guardianUntil > now;
      const nukeActive = current.nukeUntil > now;
      next.guardianUntil = guardianActive ? current.guardianUntil : 0;
      next.nukeUntil = nukeActive ? current.nukeUntil : 0;

      if (now - current.lastPlayerMoveAt >= (level.playerMs || AUTO_MOVE_MS)) {
        const attempted = { x: playerRef.current.x + directionRef.current.x, y: playerRef.current.y + directionRef.current.y };
        if (inBounds(attempted.x, attempted.y) && !isWall(attempted.x, attempted.y)) {
          playerRef.current = attempted;
          setPlayer(attempted);
        } else {
          message = 'Wall ahead. Turn to keep your run alive.';
        }
        next.lastPlayerMoveAt = now;
      }

      if (now - current.lastSpawnAt >= level.spawnMs && zombies.length < level.maxZex) {
        const available = SPAWN_POINTS.filter((point) => !zombies.some((zex) => zex.x === point.x && zex.y === point.y));
        if (available.length) {
          const point = available[(counter.current++) % available.length];
          zombies.push({ id: `zex-${counter.current}`, x: point.x, y: point.y });
          message = 'Zex incoming from the perimeter.';
          next.lastSpawnAt = now;
        }
      }

      if (now - current.lastMoveAt >= level.moveMs) {
        const occupied = new Set(zombies.map((zex) => `${zex.x}:${zex.y}`));
        zombies = zombies.map((zex) => {
          occupied.delete(`${zex.x}:${zex.y}`);
          const step = nextZexStep(zex, playerRef.current, occupied);
          occupied.add(`${step.x}:${step.y}`);
          return { ...zex, ...step };
        });
        next.lastMoveAt = now;
      }

      if (guardianActive || nukeActive) {
        if (zombies.length) {
          const cleared = zombies.length;
          const gained = cleared * 25 * current.level;
          points.add('survival', gained);
          next.kills = current.kills + cleared;
          next.score = current.score + gained;
          message = guardianActive ? `Guardian Angel cleared ${cleared} incoming Zex.` : `Spess Nuke erased ${cleared} incoming Zex.`;
          zombies = [];
        }
      }

      const adjacent = zombies.some((zex) => distance(zex, playerRef.current) <= 1);
      if (adjacent && now - current.lastAttackAt >= 900) {
        next.lastAttackAt = now;
        if (current.armor > 0) {
          next.armor = current.armor - 1;
          message = `Kayabwexin absorbed a bite. ${next.armor} armour charges left.`;
        } else {
          next.health = Math.max(0, current.health - 1);
          message = next.health ? `A Zex hit you. ${next.health} armour left.` : 'The Zex subdued you.';
        }
      }

      next.zombies = zombies;
      next.message = message;
      if (next.health <= 0) {
        finishRun(next, false);
        return;
      }
      if (next.elapsed >= level.duration && next.kills >= level.quota) {
        const bonus = 50 * next.level;
        points.add('survival', bonus);
        finishRun({ ...next, score: next.score + bonus, message: `Wave cleared. +${bonus} survival bonus.` }, true);
        return;
      }
      syncRun(next);
    }, 250);
    return () => window.clearInterval(timer);
  }, [run.phase, run.level]);

  useEffect(() => {
    const onKey = (event) => {
      if (runRef.current.phase !== 'playing') return;
      const keys = { ArrowUp: [0, -1], w: [0, -1], W: [0, -1], ArrowDown: [0, 1], s: [0, 1], S: [0, 1], ArrowLeft: [-1, 0], a: [-1, 0], A: [-1, 0], ArrowRight: [1, 0], d: [1, 0], D: [1, 0] };
      if (keys[event.key]) { event.preventDefault(); changeDirection(...keys[event.key]); }
      if (event.code === 'Space') { event.preventDefault(); shoot(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const level = LEVELS[run.level - 1];
  const progressPercent = Math.min(100, Math.round((run.elapsed / level.duration) * 100));
  const tiles = MAZE.flatMap((row, y) => [...row].map((cell, x) => {
    const isPlayer = player.x === x && player.y === y;
    const zex = run.zombies.find((enemy) => enemy.x === x && enemy.y === y);
    const collectible = run.collectibles.find((item) => item.x === x && item.y === y);
    const targetable = zex && hasLineOfSight(player, zex);
    const isBuilding = cell !== '.' && cell !== '#';
    return <div className={`spess-survival-tile ${cell === '#' ? 'is-wall' : isBuilding ? 'is-building' : 'is-floor'}`} key={`${x}-${y}`}>
      {isPlayer && <span className="spess-survival-player" aria-label="You">🧍</span>}
      {collectible && <button type="button" className="spess-survival-collectible" onClick={() => collectItem(collectible.item)} aria-label={`Collect ${collectible.label}`}>{collectible.icon}</button>}
      {zex && <button type="button" className={`spess-survival-zex${targetable ? ' is-targetable' : ''}`} onClick={() => shoot(zex.id)} aria-label={targetable ? 'Shoot Zex in line of sight' : 'Zex blocked by cover'}>🧟</button>}
    </div>;
  }));
  const now = Date.now();
  const guardianSeconds = Math.max(0, Math.ceil((run.guardianUntil - now) / 1000));
  const nukeSeconds = Math.max(0, Math.ceil((run.nukeUntil - now) / 1000));

  return <div className="arcade-game spess-survival-game">
    <div className="spess-survival-heading"><div><small>TOP-DOWN SURVIVAL</small><h2>SPESS Survival 🧟</h2></div><span>MINIGUN ONLINE</span></div>
    <p>Your runner moves continuously. Change direction at the right moment and shoot Zex before they reach you.</p>
    <div className="spess-survival-hud" aria-label="SPESS Survival status"><span><small>LEVEL</small><strong>{run.level}/5</strong></span><span><small>ARMOUR</small><strong>{'❤️'.repeat(run.health)}<i>{'🖤'.repeat(3 - run.health)}</i></strong></span><span><small>SHIELD</small><strong>{run.armor ? `🛡️ ${run.armor}` : '—'}</strong></span><span><small>ZEX</small><strong>{run.kills}/{level.quota}</strong></span><span><small>SCORE</small><strong>{run.score}</strong></span></div>
    <div className="spess-survival-progress"><span style={{ width: `${progressPercent}%` }} /></div>
    <p className="spess-survival-message" role="status">{run.message}</p>
    {(guardianSeconds > 0 || nukeSeconds > 0) && <div className="spess-survival-effects" role="status">{guardianSeconds > 0 && <span>👼 Guardian Angel · {guardianSeconds}s</span>}{nukeSeconds > 0 && <span>☢️ Spess Nuke · {nukeSeconds}s</span>}</div>}
    <div className={`spess-survival-arena${firing ? ' is-firing' : ''}`} style={{ '--survival-cols': WIDTH }} aria-label="SPESS Survival campus map">{tiles}{LOCATIONS.map((location) => <span key={location.name} className="spess-survival-location-label" style={{ left: `${((location.x + .5) / WIDTH) * 100}%`, top: `${((location.y + .5) / HEIGHT) * 100}%` }}><span aria-hidden="true">{location.icon}</span>{location.name}</span>)}{guardianSeconds > 0 && <span className="spess-survival-guardian" style={{ left: `${((player.x + .5) / WIDTH) * 100}%`, top: `${((player.y + .5) / HEIGHT) * 100}%` }} aria-label="Guardian Angel active">👼</span>}{run.phase === 'wasted' && <div className="spess-survival-overlay is-wasted"><strong>WASTED</strong><span>The Zex subdued you.</span></div>}{run.phase === 'cleared' && <div className="spess-survival-overlay is-cleared"><strong>{run.level === LEVELS.length ? 'SURVIVOR' : 'WAVE CLEAR'}</strong><span>{run.level === LEVELS.length ? 'All five levels are clear.' : `Level ${run.level} complete.`}</span></div>}</div>
    <div className="spess-survival-controls" aria-label="Survival controls"><div className="spess-survival-dpad"><button type="button" onClick={() => changeDirection(0, -1)} aria-label="Turn up">▲</button><button type="button" onClick={() => changeDirection(-1, 0)} aria-label="Turn left">◀</button><button type="button" onClick={() => changeDirection(0, 1)} aria-label="Turn down">▼</button><button type="button" onClick={() => changeDirection(1, 0)} aria-label="Turn right">▶</button></div><button type="button" className="spess-survival-fire" onClick={() => shoot()} disabled={run.phase !== 'playing'} aria-label="Fire minigun burst in all clear lanes">{firing ? '💥 Firing!' : '🔫 Fire minigun burst'}</button></div>
    {run.phase !== 'playing' && <div className="spess-survival-start"><small>{run.phase === 'ready' ? `Level ${run.level}: survive ${level.duration} seconds and clear ${level.quota} Zex.` : run.phase === 'wasted' ? `Retry Level ${run.level}. Best score: ${Math.max(best, run.score)}.` : run.level === LEVELS.length ? `All levels cleared. Best score: ${Math.max(best, run.score)}.` : `Next wave: Level ${run.level + 1}.`}</small><button type="button" className="arcade-action" disabled={busy} onClick={() => start(run.phase === 'cleared' && run.level < LEVELS.length ? run.level + 1 : run.level)}>{run.phase === 'ready' ? `Start Level ${run.level}` : run.phase === 'wasted' ? 'Retry level' : run.level === LEVELS.length ? 'Replay level 5' : `Start Level ${run.level + 1}`}</button></div>}
    <p className="arcade-hint">You move automatically like classic Snake. Use the arrows or WASD to turn; a glowing Zex is in line of sight and can be tapped or fired at.</p>
  </div>;
}
