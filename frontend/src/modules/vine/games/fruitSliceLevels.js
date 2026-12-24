export const MAX_SLICE_LEVEL = 999;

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
    target: Math.min(400, 100 + (stage - 1) * 20),
    spawnMs: Math.max(300, 500 - (stage - 1) * 10),
    bombChance: Math.min(.23, .1 + (stage - 1) * .005),
  };
}
