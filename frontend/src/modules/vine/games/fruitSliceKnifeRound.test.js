import test from 'node:test';
import assert from 'node:assert/strict';
import { createFruitSliceKnifeRound } from './fruitSliceKnifeRound.js';
import { scoreFruitSliceHits } from './fruitSliceLevels.js';

test('opening or starting a round does not consume a knife, first activation charges once', async () => {
  let calls = 0;
  const round = createFruitSliceKnifeRound(true, 'round-1');
  const consume = async (id) => { assert.equal(id, 'round-1'); calls++; return true; };
  assert.equal(calls, 0);
  assert.equal(round.boosted, false);
  await Promise.all([round.activate(consume), round.activate(consume)]);
  assert.equal(calls, 1);
  assert.equal(round.boosted, true);
  // Later slices, including slices after a revive, keep the same round object.
  for (let i = 0; i < 10; i++) {
    await round.activate(consume);
    assert.equal(scoreFruitSliceHits(i, 1, round.boosted), (i + 1) % 5 === 0 ? 40 : 20);
  }
  assert.equal(calls, 1);
});

test('new levels and retries begin a new knife round, ordinary knives consume nothing', async () => {
  let calls = 0;
  const consume = async () => { calls++; return true; };
  for (const id of ['level-1', 'level-2', 'retry']) await createFruitSliceKnifeRound(true, id).activate(consume);
  assert.equal(calls, 3);
  const standard = createFruitSliceKnifeRound(false, 'standard');
  await standard.activate(consume);
  assert.equal(standard.boosted, false);
  assert.equal(calls, 3);
});

test('failed confirmation can retry the same round id and never grants an unconfirmed boost', async () => {
  const round = createFruitSliceKnifeRound(true, 'retry-safe');
  const ids = [];
  await assert.rejects(round.activate(async (id) => { ids.push(id); throw new Error('Offline'); }));
  assert.equal(round.needsActivation, true);
  assert.equal(round.boosted, false);
  await round.activate(async (id) => { ids.push(id); return true; });
  assert.deepEqual(ids, ['retry-safe', 'retry-safe']);
  assert.equal(round.boosted, true);
});

test('server depletion falls back to standard scoring for the whole round', async () => {
  const round = createFruitSliceKnifeRound(true, 'depleted');
  await round.activate(async () => false);
  assert.equal(round.boosted, false);
  assert.equal(round.needsActivation, false);
  await round.activate(() => { throw new Error('Must not retry a confirmed standard round'); });
  assert.equal(scoreFruitSliceHits(4, 1, round.boosted), 20);
});
