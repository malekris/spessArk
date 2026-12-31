export const MAX_SLICE_LEVEL = 999;
export const FRUIT_SLICE_FREEZE_MS = 6000;

export function isFruitSliceTimeLevel(level) {
  return Number.isInteger(level) && level >= 10 && level <= MAX_SLICE_LEVEL && level % 5 === 0;
}

export function shouldSpawnTimeFruit(mode, level, fruitCount, alreadySpawned) {
  return mode === 'levels' && isFruitSliceTimeLevel(level) && fruitCount >= 10 && !alreadySpawned;
}

export function resolveFruitSliceHit(items, id) {
  const hit = items.find((item) => item.id === id);
  if (!hit) return null;
  if (hit.type === 'bomb') return { bomb: true, remaining: items.filter((item) => item.id !== id), fruitCount: 0, mystery: false };
  if (hit.type === 'mystery') {
    return { bomb: false, remaining: items.filter((item) => item.type === 'bomb' || item.type === 'time'), fruitCount: items.filter((item) => item.type !== 'bomb' && item.type !== 'time').length, mystery: true };
  }
  return { bomb: false, remaining: items.filter((item) => item.id !== id), fruitCount: 1, mystery: false };
}

export function scoreFruitSliceHits(combo, count, superKnife = false) {
  let points = 0;
  for (let i = 1; i <= count; i += 1) points += (combo + i) % 5 === 0 ? 20 : 10;
  return points * (superKnife ? 2 : 1);
}

export function getFruitSliceCheckpoint(progress) {
  const state = progress?.arcade?.slice?.state;
  return {
    level: Number.isInteger(state?.level) && state.level >= 1 && state.level <= MAX_SLICE_LEVEL + 1 ? state.level : 1,
    points: Number.isInteger(state?.points) && state.points >= 0 && state.points <= 100000000 ? state.points : 0,
  };
}

export function fruitSliceLevelSettings(level) {
  const stage = Math.max(1, Math.min(MAX_SLICE_LEVEL, Math.floor(level) || 1));
  return {
    target: Math.ceil(stage / 10) * 400,
    spawnMs: Math.max(300, 500 - (stage - 1) * 10),
    bombChance: Math.min(.23, .1 + (stage - 1) * .005),
  };
}
