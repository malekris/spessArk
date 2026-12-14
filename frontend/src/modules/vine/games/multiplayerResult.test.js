import test from 'node:test';
import assert from 'node:assert/strict';
import { multiplayerResult } from './multiplayerResult.js';

test('shows each player the correct penalty result and draw', () => {
  const state = { players: [1, 2], scores: [3, 2] };
  assert.equal(multiplayerResult(state, 1).outcome, 'win');
  assert.equal(multiplayerResult(state, 2).outcome, 'loss');
  assert.equal(multiplayerResult({ ...state, scores: [2, 2] }, 1).outcome, 'draw');
});
test('uses archery set winner rather than total points and handles forfeits', () => {
  const state = { players: [1, 2], scores: [50, 65], rulesVersion: 2, winner: 1 };
  assert.equal(multiplayerResult(state, 1).outcome, 'win');
  assert.equal(multiplayerResult(state, 2).outcome, 'loss');
  assert.equal(multiplayerResult({ ...state, forfeit: 2 }, 1).title, 'Your opponent left');
  assert.equal(multiplayerResult({ ...state, forfeit: 2 }, 2).title, 'You left the match');
});
