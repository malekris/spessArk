import test from 'node:test';
import assert from 'node:assert/strict';
import { fruitSliceLevelSettings, getFruitSliceCheckpoint, MAX_SLICE_LEVEL } from './fruitSliceLevels.js';

test('starts new players at level one and restores a saved checkpoint', () => {
  assert.deepEqual(getFruitSliceCheckpoint({}), { level: 1, points: 0 });
  assert.deepEqual(getFruitSliceCheckpoint({ arcade: { slice: { best: 5480, state: { level: 3, points: 230 } } } }), { level: 3, points: 230 });
  assert.deepEqual(getFruitSliceCheckpoint({ arcade: { slice: { state: { level: 0, points: -3 } } } }), { level: 1, points: 0 });
});

test('levels get harder within playable limits', () => {
  const first = fruitSliceLevelSettings(1);
  const later = fruitSliceLevelSettings(10);
  assert.equal(first.target, 100);
  assert.ok(later.target > first.target);
  assert.ok(later.spawnMs < first.spawnMs);
  assert.ok(later.bombChance > first.bombChance);
  assert.equal(fruitSliceLevelSettings(MAX_SLICE_LEVEL).target, 400);
  assert.equal(fruitSliceLevelSettings(MAX_SLICE_LEVEL).spawnMs, 300);
});
