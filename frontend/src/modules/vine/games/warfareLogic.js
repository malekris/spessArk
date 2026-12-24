export const WARFARE_MAX_LEVEL = 50;
const FRUIT_RESPAWN_SECONDS = 8;

export function warfareConfig(level) {
  const stage = Math.min(WARFARE_MAX_LEVEL, Math.max(1, Math.floor(Number(level) || 1)));
  const advanced = Math.max(0, stage - 10);
  return { level: stage, wanted: Math.min(5, Math.ceil(stage / 2)), shots: 5 + Math.floor((stage - 1) / 2), speed: 22 + Math.min(stage - 1, 9) * 4 + advanced * .6, damage: stage < 3 ? 8 : stage <= 10 ? 8 + stage * 2 : Math.round(28 + advanced * .4), interval: stage <= 10 ? 1.8 - (stage - 1) * .1 : .9 - advanced * .003 };
}

export function warfareShotHeight(level, shotIndex) {
  return level === 1 || shotIndex % 2 === 0 ? 23 : 58;
}

export function startWarfare(level) {
  const config = warfareConfig(level);
  return { level: config.level, health: 100, x: 18, jumpY: 0, jumpVelocity: 0, ducking: false, bullets: [], fired: 0, dodged: 0, shotTimer: .9, invulnerable: 0, fruitAvailable: true, fruitTimer: 0, fruitNeedsExit: false, status: 'playing' };
}

export function stepWarfare(state, controls, elapsed, playfieldWidth = 360) {
  if (state.status !== 'playing') return state;
  const dt = Math.min(.05, Math.max(0, Number(elapsed) || 0));
  const config = warfareConfig(state.level);
  const next = { ...state, bullets: state.bullets.map((bullet) => ({ ...bullet })) };
  const width = Math.max(1, playfieldWidth || 360);
  // Keep enough distance from the firing point to react, even on the fastest level.
  const rightLimit = Math.max(40, Math.min(76, 91 - config.speed * .45 - 18 / width * 100));
  next.x = Math.min(rightLimit, Math.max(5, state.x + ((controls.right ? 1 : 0) - (controls.left ? 1 : 0)) * 28 * dt));
  next.ducking = Boolean(controls.duck && state.jumpY === 0);
  if (controls.jump && state.jumpY === 0 && state.jumpVelocity === 0 && !next.ducking) next.jumpVelocity = 300;
  next.jumpY = Math.max(0, state.jumpY + next.jumpVelocity * dt);
  next.jumpVelocity = next.jumpY === 0 && next.jumpVelocity <= 0 ? 0 : next.jumpVelocity - 880 * dt;
  next.invulnerable = Math.max(0, state.invulnerable - dt);
  next.shotTimer -= dt;
  if (next.fired < config.shots && next.shotTimer <= 0) {
    // The first level teaches jumping. Later levels alternate low and high shots.
    next.bullets.push({ id: next.fired, x: 91, height: warfareShotHeight(next.level, next.fired) });
    next.fired += 1;
    next.shotTimer += config.interval;
  }
  const playerHeight = next.ducking ? 30 : 67;
  // Match the drawn character's body, not the wider layout box around it.
  const playerLeft = Math.min(state.x, next.x) * width / 100 - 10;
  const playerRight = Math.max(state.x, next.x) * width / 100 + 10;
  next.bullets = next.bullets.filter((bullet) => {
    const oldX = bullet.x;
    bullet.x -= config.speed * dt;
    const overlapsX = bullet.x * width / 100 <= playerRight && oldX * width / 100 + 14 >= playerLeft;
    const overlapsY = bullet.height < next.jumpY + playerHeight && bullet.height + 6 > next.jumpY;
    if (overlapsX && overlapsY) {
      if (next.invulnerable <= 0) { next.health = Math.max(0, next.health - config.damage); next.invulnerable = .45; }
      return false;
    }
    if (bullet.x <= -4) next.dodged = (next.dodged || 0) + 1;
    return bullet.x > -4;
  });
  const nearFruit = Math.abs(next.x - 51) * width / 100 < 25;
  if (!nearFruit) next.fruitNeedsExit = false;
  if (!next.fruitAvailable) {
    next.fruitTimer = Math.max(0, (state.fruitTimer || 0) - dt);
    if (next.fruitTimer === 0) next.fruitAvailable = true;
  }
  if (next.fruitAvailable && !next.fruitNeedsExit && next.health > 0 && next.health < 100 && next.jumpY < 30 && nearFruit) {
    next.health = Math.min(100, next.health + 30);
    next.fruitAvailable = false;
    next.fruitTimer = FRUIT_RESPAWN_SECONDS;
    next.fruitNeedsExit = true;
  }
  if (next.health <= 0) next.status = 'lost';
  else if (next.fired === config.shots && next.bullets.length === 0) next.status = 'won';
  return next;
}
