import test from 'node:test';
import assert from 'node:assert/strict';
import { newMatch, playTurn, publicMatch, scoreArcheryShot } from './vineMultiplayerLogic.js';

test('archery enforces turns and keeps a shared score over five rounds', () => {
  let state = newMatch('archery', [1, 2]);
  delete state.rulesVersion;
  assert.throws(() => playTurn(state, 2, { x: 0, y: 0 }), /turn/);
  for (let i = 0; i < 10; i++) state = playTurn(state, state.turn, { x: -state.wind, y: 0 });
  assert.deepEqual(state.scores, [50, 50]);
  assert.equal(state.status, 'finished');
  assert.throws(() => playTurn(state, 1, { x: 0, y: 0 }), /turn/);
});
test('new archery matches use continuous aim, wind and three-arrow turns', () => {
  assert.deepEqual(scoreArcheryShot(0, 0, 0, 50), { x: 0, y: 0, points: 10 });
  assert.equal(scoreArcheryShot(0, 0, 1, 90).x, .144);
  assert.equal(scoreArcheryShot(1, 1, 0, 50).points, 0);
  let state = newMatch('archery', [1, 2]);
  assert.throws(() => playTurn(state, 1, { x: null, y: 0 }), /aim/);
  assert.throws(() => playTurn(state, 1, { x: 1.1, y: 0 }), /aim/);
  for (let i = 0; i < 3; i++) { state = playTurn(state, 1, { x: 0, y: 0 }); assert.equal(state.turn, i < 2 ? 1 : 2); }
  for (let i = 0; i < 3; i++) state = playTurn(state, 2, { x: 0, y: 0 });
  assert.equal(state.round, 2); assert.equal(state.distance, 70); assert.equal(state.history.length, 6);
  assert.equal(state.setResults.length, 1);
  for (let i = 0; i < 6; i++) state = playTurn(state, state.turn, { x: 0, y: 0 });
  assert.equal(state.round, 3); assert.equal(state.distance, 90);
  for (let i = 0; i < 6; i++) state = playTurn(state, state.turn, { x: 0, y: 0 });
  assert.equal(state.status, 'finished'); assert.equal(state.winner, null);
});
test('penalty choices stay hidden until the keeper has responded', () => {
  let state = playTurn(newMatch('penalty', [1, 2]), 1, { direction: 'left' });
  assert.equal(publicMatch(state, 2).shot, undefined);
  assert.equal(publicMatch(state, 2).awaitingSave, true);
  state = playTurn(state, 2, { direction: 'right' });
  assert.deepEqual(state.scores, [1, 0]);
  assert.equal(state.turn, 2);
  state = playTurn(state, 2, { direction: 'centre' });
  state = playTurn(state, 1, { direction: 'centre' });
  assert.deepEqual(state.scores, [1, 0]);
});
test('word duel hides the answer and first guess until both have played', () => {
  let state = newMatch('word', [1, 2]);
  const word = state.word;
  state = playTurn(state, 1, { guess: word });
  const view = publicMatch(state, 2);
  assert.equal(view.word, undefined);
  assert.equal(view.guesses, undefined);
  assert.deepEqual(view.guessed, [1]);
  state = playTurn(state, 2, { guess: 'ZZZZZ' });
  assert.deepEqual(state.scores, [1, 0]);
  assert.equal(state.history[0].answer, word);
  assert.equal(state.turn, 1);
  for (let round = 1; round < 5; round++) {
    state = playTurn(state, 1, { guess: state.word });
    state = playTurn(state, 2, { guess: state.word });
  }
  assert.equal(state.status, 'finished');
  assert.deepEqual(state.scores, [5, 4]);
});
