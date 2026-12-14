import test from 'node:test';
import assert from 'node:assert/strict';
import { getPlayerLevel } from './playerLevel.js';

test('player starts at one star and earns points across all games', () => {
  assert.deepEqual(getPlayerLevel({}), { points: 0, level: 1, nextThreshold: 5, remaining: 5, percent: 0 });
  const level = getPlayerLevel({ word_wins: 2, memory_level: 3, runner_best: 580, merge_best: 250, scramble_level: 3 });
  assert.equal(level.points, 15);
  assert.equal(level.level, 3);
  assert.equal(level.remaining, 20);
  assert.equal(getPlayerLevel({ warfare_cleared: 5 }).points, 5);
  assert.equal(getPlayerLevel({ warfare_cleared: 50 }).points, 50);
  assert.equal(getPlayerLevel({ arcade: { garden: { best: 30 } } }).points, 3);
});

test('player progress is capped at six stars and ignores invalid values', () => {
  assert.equal(getPlayerLevel({ runner_best: 10000 }).level, 6);
  assert.equal(getPlayerLevel({ word_wins: -3, runner_best: 'invalid', memory_level: null }).points, 0);
  assert.equal(getPlayerLevel({ runner_best: 10000 }).percent, 100);
});
