import { useEffect, useRef, useState } from 'react';
import { startWarfare, stepWarfare, warfareConfig, warfareShotHeight, WARFARE_MAX_LEVEL } from './warfareLogic';
import { createRunnerSounds } from './runnerSounds';
import './VineWarfare.css';

export default function VineWarfare({ progress, save, saving, pendingSave, points }) {
  const unlocked = Math.min(WARFARE_MAX_LEVEL, (progress.warfare_cleared || 0) + 1);
  const [chosenLevel, setChosenLevel] = useState(unlocked);
  const [scene, setScene] = useState(() => ({ ...startWarfare(unlocked), status: 'ready' }));
  const sceneRef = useRef(scene);
  const playfieldRef = useRef(null);
  const controls = useRef({ left: false, right: false, duck: false, jump: false });
  const sounds = useRef(null);
  if (!sounds.current) sounds.current = createRunnerSounds();
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem('vine_warfare_sound') !== 'off'; } catch { return true; }
  });
  const busy = saving || Boolean(pendingSave);
  const config = warfareConfig(scene.level);

  const start = (level) => {
    sounds.current.setEnabled(soundOn);
    sounds.current.unlock();
    const next = startWarfare(level);
    controls.current = { left: false, right: false, duck: false, jump: false };
    sceneRef.current = next; setScene(next);
  };

  const toggleSound = () => {
    const enabled = !soundOn;
    setSoundOn(enabled);
    sounds.current.setEnabled(enabled);
    if (enabled) sounds.current.unlock();
    try { localStorage.setItem('vine_warfare_sound', enabled ? 'on' : 'off'); } catch { /* Optional preference. */ }
  };

  useEffect(() => {
    const audio = sounds.current;
    return () => audio.close();
  }, []);

  useEffect(() => {
    if (scene.status !== 'playing') return undefined;
    let frame; let lastTime = null;
    const tick = (time) => {
      if (document.hidden) { lastTime = null; frame = requestAnimationFrame(tick); return; }
      const elapsed = lastTime === null ? 0 : (time - lastTime) / 1000;
      lastTime = time;
      const previous = sceneRef.current;
      const next = stepWarfare(previous, controls.current, elapsed, playfieldRef.current?.clientWidth);
      if (next.dodged > previous.dodged) points.add('warfare', next.dodged - previous.dodged);
      if (next.fired > previous.fired) sounds.current.play('warfareShot');
      if (previous.jumpY === 0 && next.jumpY > 0) sounds.current.play('warfareJump');
      if (next.invulnerable > previous.invulnerable) sounds.current.play('warfareHit');
      if (previous.fruitAvailable && !next.fruitAvailable) sounds.current.play('warfareFruit');
      if (next.status === 'won') sounds.current.play('warfareWin');
      if (next.status === 'lost') sounds.current.play('warfareLose');
      controls.current.jump = false;
      sceneRef.current = next; setScene(next);
      if (next.status === 'won') { save({ game: 'warfare', level: next.level }); return; }
      if (next.status === 'lost') return;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scene.status]);

  useEffect(() => {
    const directions = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowDown: 'duck', KeyS: 'duck', ArrowUp: 'jump', KeyW: 'jump', Space: 'jump' };
    const down = (event) => {
      if (sceneRef.current.status !== 'playing' || !directions[event.code] || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)) return;
      event.preventDefault();
      if (directions[event.code] === 'jump') { if (!event.repeat) controls.current.jump = true; }
      else controls.current[directions[event.code]] = true;
    };
    const up = (event) => { if (directions[event.code]) controls.current[directions[event.code]] = false; };
    const clear = () => { controls.current = { left: false, right: false, duck: false, jump: false }; };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', clear);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', clear); };
  }, []);

  const controlProps = (name) => ({
    onPointerDown: (event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); controls.current[name] = true; },
    onPointerUp: () => { controls.current[name] = false; },
    onPointerCancel: () => { controls.current[name] = false; },
    onLostPointerCapture: () => { controls.current[name] = false; },
  });

  return <div className="vine-warfare">
    <div className="warfare-title"><div><span className="warfare-kicker">DODGE · SURVIVE · GROW</span><h2>Vine Warfare 🎯</h2></div><div className="warfare-heading-actions"><button type="button" className="warfare-sound" onClick={toggleSound} aria-pressed={soundOn} aria-label={soundOn ? 'Mute game sounds' : 'Enable game sounds'}>{soundOn ? '🔊 Sound on' : '🔇 Muted'}</button><span className="warfare-level-tag">LEVEL {scene.level} / {WARFARE_MAX_LEVEL}</span></div></div>
    <p>Jump over low shots, hold duck for high shots, and move to collect fruit for health.</p>
    <div className="warfare-hud">
      <div className="warfare-health"><div><span>HEALTH</span><strong>{scene.health}%</strong></div><div className="warfare-health-track" role="progressbar" aria-label="Health" aria-valuemin={0} aria-valuemax={100} aria-valuenow={scene.health}><span style={{ width: `${scene.health}%` }} /></div></div>
      <div className="warfare-wanted"><span>WANTED</span><strong aria-label={`${config.wanted} out of 5 wanted stars`}>{'★'.repeat(config.wanted)}<i>{'★'.repeat(5 - config.wanted)}</i></strong></div>
      <div className="warfare-shots"><span>SHOTS</span><strong>{scene.fired} / {config.shots}</strong></div>
    </div>
    <div ref={playfieldRef} className="warfare-scene" aria-label="Warfare playfield">
      <span className="warfare-cloud cloud-one" aria-hidden="true">☁</span><span className="warfare-cloud cloud-two" aria-hidden="true">☁</span>
      {scene.status === 'playing' && scene.fired < config.shots && <span className="warfare-warning" aria-live="off">NEXT SHOT: {warfareShotHeight(scene.level, scene.fired) === 23 ? 'LOW · JUMP' : 'HIGH · DUCK'}</span>}
      <div className="warfare-hills" aria-hidden="true" /><div className="warfare-police" aria-hidden="true"><span>👮</span><small>POLICE</small></div>
      {scene.fruitAvailable && <span className="warfare-fruit" aria-label="Fruit restores health" style={{ left: '51%' }}>🍎</span>}
      <div className={`warfare-player ${scene.ducking ? 'ducking' : ''} ${scene.invulnerable > 0 ? 'hit' : ''}`} style={{ left: `${scene.x}%`, bottom: `${24 + scene.jumpY}px` }} aria-label="Player"><svg viewBox="0 0 36 67" preserveAspectRatio="none" aria-hidden="true"><circle cx="18" cy="9" r="9" fill="#f5c69f" /><path d="M8 33 Q8 20 18 19 Q28 20 28 33 L28 47 L8 47 Z" fill="#195a47" /><path d="M10 47 L10 63 Q10 66 14 66 Q18 66 18 63 L18 48 M18 48 L18 63 Q18 66 22 66 Q26 66 26 63 L26 47" fill="#233e4c" /><path d="M8 28 L5 41 M28 28 L31 41" stroke="#f5c69f" strokeWidth="5" strokeLinecap="round" /></svg>{scene.invulnerable > 0 && <span className="warfare-hit-label" aria-hidden="true">−{config.damage}</span>}</div>
      {scene.bullets.map((bullet) => <span key={bullet.id} className={`warfare-bullet ${bullet.height === 58 ? 'warfare-bullet-high' : 'warfare-bullet-low'}`} aria-hidden="true" style={{ left: `${bullet.x}%`, bottom: `${24 + bullet.height}px` }} />)}
      <div className="warfare-ground" aria-hidden="true" />
      {scene.status !== 'playing' && <div className="warfare-overlay">
        {scene.status === 'ready' && <><strong>Ready to dodge?</strong><span>Level {chosenLevel} · {warfareConfig(chosenLevel).shots} shots</span><label>Choose level <select value={chosenLevel} onChange={(event) => setChosenLevel(Number(event.target.value))}>{Array.from({ length: unlocked }, (_, index) => <option value={index + 1} key={index + 1}>Level {index + 1}</option>)}</select></label><button type="button" onClick={() => start(chosenLevel)}>Start level</button></>}
        {scene.status === 'lost' && <><strong>Out of health</strong><span>Take a breath and try again 🌿</span><button type="button" onClick={() => start(scene.level)}>Try again</button></>}
        {scene.status === 'won' && <><strong>{scene.level === WARFARE_MAX_LEVEL ? 'All levels cleared! 🏆' : 'Level cleared! 🌟'}</strong><span>{busy ? 'Saving your progress…' : 'Your progress is saved.'}</span>{scene.level < WARFARE_MAX_LEVEL ? <button type="button" disabled={busy} onClick={() => start(scene.level + 1)}>Next level →</button> : <button type="button" disabled={busy} onClick={() => start(1)}>Play again</button>}</>}
      </div>}
    </div>
    <div className="warfare-controls" aria-label="Game controls">
      <div><button type="button" disabled={scene.status !== 'playing'} aria-label="Move left" {...controlProps('left')}>←</button><button type="button" disabled={scene.status !== 'playing'} aria-label="Move right" {...controlProps('right')}>→</button></div>
      <div><button type="button" disabled={scene.status !== 'playing'} className="warfare-duck" {...controlProps('duck')}>Duck <small>HOLD</small></button><button type="button" disabled={scene.status !== 'playing'} className="warfare-jump" onClick={() => { controls.current.jump = true; }}>Jump ↑</button></div>
    </div>
    <p className="warfare-help">On desktop: ← → or A / D to move, Space / ↑ to jump, and ↓ / S to duck. Fruit restores up to 30 health and returns after 8 seconds. Move away and back to collect it again.</p>
  </div>;
}
