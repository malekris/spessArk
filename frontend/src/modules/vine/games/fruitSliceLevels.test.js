import test from 'node:test';
import assert from 'node:assert/strict';
import { fruitSliceLevelSettings, getFruitSliceCheckpoint, isFruitSliceTimeLevel, shouldSpawnTimeFruit, resolveFruitSliceHit, scoreFruitSliceHits, MAX_SLICE_LEVEL } from './fruitSliceLevels.js';

test('starts new players at level one and restores a saved checkpoint', () => {
  assert.deepEqual(getFruitSliceCheckpoint({}), { level: 1, points: 0 });
  assert.deepEqual(getFruitSliceCheckpoint({ arcade: { slice: { best: 5480, state: { level: 3, points: 230 } } } }), { level: 3, points: 230 });
  assert.deepEqual(getFruitSliceCheckpoint({ arcade: { slice: { state: { level: 0, points: -3 } } } }), { level: 1, points: 0 });
});

test('levels get harder within playable limits', () => {
  const first = fruitSliceLevelSettings(1);
  const later = fruitSliceLevelSettings(10);
  assert.equal(first.target, 400);
  assert.equal(fruitSliceLevelSettings(9).target, 400);
  assert.equal(fruitSliceLevelSettings(10).target, 400);
  assert.equal(fruitSliceLevelSettings(11).target, 800);
  assert.equal(fruitSliceLevelSettings(20).target, 800);
  assert.equal(fruitSliceLevelSettings(21).target, 1200);
  assert.equal(fruitSliceLevelSettings(30).target, 1200);
  assert.equal(fruitSliceLevelSettings(31).target, 1600);
  assert.equal(later.target, 400);
  assert.ok(later.spawnMs < first.spawnMs);
  assert.ok(later.bombChance > first.bombChance);
  assert.equal(fruitSliceLevelSettings(MAX_SLICE_LEVEL).target, 40000);
  assert.equal(fruitSliceLevelSettings(MAX_SLICE_LEVEL).spawnMs, 300);
});

test('mystery fruit clears fruit but leaves bombs untouched and scores each fruit', () => {
  const items = [{ id: 1, type: 'fruit' }, { id: 2, type: 'mystery' }, { id: 3, type: 'bomb' }, { id: 4, type: 'fruit' }, { id: 5, type: 'time' }];
  assert.deepEqual(resolveFruitSliceHit(items, 2), { bomb: false, remaining: [{ id: 3, type: 'bomb' }, { id: 5, type: 'time' }], fruitCount: 3, mystery: true });
  assert.equal(scoreFruitSliceHits(4, 3), 40);
  assert.equal(resolveFruitSliceHit(items, 99), null);
  assert.equal(resolveFruitSliceHit(items, 3).bomb, true);
  assert.equal(resolveFruitSliceHit(items, 1).fruitCount, 1);
});

test('Time Machine is available every five levels starting at ten', () => {
  for (const level of [10, 15, 20, 995]) assert.equal(isFruitSliceTimeLevel(level), true);
  for (const level of [0, 5, 9, 11, 1000, 10.5]) assert.equal(isFruitSliceTimeLevel(level), false);
});

test('Time Machine fruit appears once after ten fruit in eligible levels', () => {
  assert.equal(shouldSpawnTimeFruit('levels', 10, 9, false), false);
  assert.equal(shouldSpawnTimeFruit('levels', 10, 10, false), true);
  assert.equal(shouldSpawnTimeFruit('levels', 10, 11, true), false);
  assert.equal(shouldSpawnTimeFruit('levels', 15, 12, false), true);
  assert.equal(shouldSpawnTimeFruit('levels', 11, 10, false), false);
  assert.equal(shouldSpawnTimeFruit('timed', 10, 10, false), false);
});

test('Super Knife doubles regular fruit, streak bonuses and Mystery Fruit clears', () => {
  assert.equal(scoreFruitSliceHits(0, 1, true), 20);
  assert.equal(scoreFruitSliceHits(4, 1, true), 40);
  assert.equal(scoreFruitSliceHits(4, 3, true), 80);
  assert.equal(scoreFruitSliceHits(0, 0, true), 0);
  assert.equal(scoreFruitSliceHits(4, 3, false), 40);
});
