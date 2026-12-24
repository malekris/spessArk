import test from 'node:test';
import assert from 'node:assert/strict';
import { warfareConfig, warfareShotHeight, startWarfare, stepWarfare, WARFARE_MAX_LEVEL } from './warfareLogic.js';

test('wanted stars and intensity progress through fifty stages', () => {
  assert.equal(warfareConfig(1).shots, 5);
  assert.equal(warfareConfig(1).wanted, 1);
  assert.equal(warfareConfig(2).wanted, 1);
  assert.equal(warfareConfig(3).wanted, 2);
  assert.ok(warfareConfig(2).speed > warfareConfig(1).speed);
  assert.ok(warfareConfig(3).damage > warfareConfig(1).damage);
  assert.equal(warfareConfig(10).wanted, 5);
  assert.equal(WARFARE_MAX_LEVEL, 50);
  for (const level of [11, 20, 30, 40, 50]) {
    const previous = warfareConfig(level - 1), current = warfareConfig(level);
    assert.ok(current.speed > previous.speed);
    assert.ok(current.interval < previous.interval);
    assert.ok(current.shots >= previous.shots);
    assert.ok(current.damage >= previous.damage);
  }
  assert.equal(startWarfare(11).level, 11);
  assert.equal(startWarfare(100).level, 50);
});

test('advanced waves remain dodgeable at phone and desktop widths', () => {
  for (const level of [11, 25, 50]) for (const width of [320, 700]) {
    let state = startWarfare(level);
    for (let elapsed = 0; elapsed < 60 && state.status === 'playing'; elapsed += .01) {
      const bullet = state.bullets[0];
      const time = bullet ? ((bullet.x - state.x) * width / 100 - 10) / (warfareConfig(level).speed * width / 100) : Infinity;
      state = stepWarfare(state, { jump: bullet?.height === 23 && time < .2 && time > -.1 && state.jumpY === 0, duck: bullet?.height === 58 && time < .3 }, .01, width);
    }
    assert.equal(state.status, 'won', `level ${level}, width ${width}`);
    assert.equal(state.health, 100);
  }
});
test('low shots hit standing players and can be jumped, high shots can be ducked', () => {
  const incoming = { ...startWarfare(3), shotTimer: 10, bullets: [{ id: 0, x: 20, height: 23 }] };
  assert.ok(stepWarfare(incoming, {}, .05).health < 100);
  assert.equal(stepWarfare({ ...incoming, jumpY: 50, jumpVelocity: 0 }, {}, .05).health, 100);
  assert.equal(stepWarfare({ ...incoming, bullets: [{ id: 0, x: 20, height: 58 }] }, { duck: true }, .05).health, 100);
});
test('fruit heals when reached and wave ends only after all shots pass', () => {
  const injured = { ...startWarfare(1), health: 60, x: 51, shotTimer: 10 };
  const healed = stepWarfare(injured, {}, .05);
  assert.equal(healed.health, 90); assert.equal(healed.fruitAvailable, false);
  assert.equal(stepWarfare({ ...healed, fired: 5, bullets: [] }, {}, .05).status, 'won');
});

test('collision follows visible pixel bounds at different playfield widths', () => {
  for (const width of [320, 700]) {
    const state = { ...startWarfare(1), x: 20, shotTimer: 10 };
    const farEdge = 20 + 19 / width * 100;
    assert.equal(stepWarfare({ ...state, bullets: [{ id: 0, x: farEdge + 2, height: 23 }] }, {}, .001, width).health, 100);
    assert.equal(stepWarfare({ ...state, bullets: [{ id: 0, x: 20 + 9 / width * 100, height: 23 }] }, {}, .001, width).health, 92);
    assert.equal(stepWarfare({ ...state, bullets: [{ id: 0, x: 20 + 15 / width * 100, height: 58 }] }, {}, .001, width).health, 100);
  }
});

test('fruit returns after a cooldown and can be collected after leaving', () => {
  let state = stepWarfare({ ...startWarfare(1), health: 40, x: 51, shotTimer: 100 }, {}, .05);
  assert.equal(state.health, 70);
  for (let i = 0; i < 161; i += 1) state = stepWarfare(state, {}, .05);
  assert.equal(state.fruitAvailable, true);
  assert.equal(state.health, 70);
  state = stepWarfare({ ...state, x: 30 }, {}, .05);
  state = stepWarfare({ ...state, x: 51 }, {}, .05);
  assert.equal(state.health, 100);
  assert.equal(state.fruitAvailable, false);
});

test('level nine is a complete dodgeable wave at mobile and desktop widths', () => {
  assert.deepEqual(Array.from({ length: 9 }, (_, index) => warfareShotHeight(9, index)), [23, 58, 23, 58, 23, 58, 23, 58, 23]);
  for (const width of [320, 700]) {
    let state = startWarfare(9);
    for (let elapsed = 0; elapsed < 20 && state.status === 'playing'; elapsed += .01) {
      const bullet = state.bullets[0];
      const timeToPlayer = bullet ? ((bullet.x - state.x) * width / 100 - 18) / (warfareConfig(9).speed * width / 100) : Infinity;
      const controls = {
        jump: bullet?.height === 23 && timeToPlayer < .22 && timeToPlayer > -.1 && state.jumpY === 0,
        duck: bullet?.height === 58 && timeToPlayer < .25,
      };
      state = stepWarfare(state, controls, .01, width);
    }
    assert.equal(state.status, 'won');
    assert.equal(state.health, 100);
  }
});

test('fast levels keep the player a reaction distance from the firing point', () => {
  for (const width of [320, 700]) {
    const state = stepWarfare({ ...startWarfare(9), x: 76, shotTimer: 0 }, { right: true }, .01, width);
    const gap = (91 - state.x) * width / 100 - 18;
    assert.ok(gap / (warfareConfig(9).speed * width / 100) >= .44);
    assert.equal(state.health, 100);
  }
});

test('a dodged bullet awards progress once while a hit awards none', () => {
  const state = startWarfare(1);
  const escaped = stepWarfare({ ...state, bullets: [{ id: 0, x: -3.9, height: 23 }] }, {}, .05);
  assert.equal(escaped.dodged, 1);
  assert.equal(stepWarfare(escaped, {}, .05).dodged, 1);
  const hit = stepWarfare({ ...state, bullets: [{ id: 0, x: 18, height: 23 }] }, {}, .05);
  assert.equal(hit.dodged, 0);
  assert.ok(hit.health < state.health);
});
