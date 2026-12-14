export const STAR_THRESHOLDS = [0, 5, 15, 35, 65, 100];

const wholeNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
};

export function getPlayerLevel(progress = {}) {
  const points = wholeNumber(progress.word_wins) * 2
    + Math.max(0, wholeNumber(progress.memory_level) - 1)
    + Math.floor(wholeNumber(progress.runner_best) / 100)
    + Math.floor(wholeNumber(progress.merge_best) / 100)
    + Math.max(0, wholeNumber(progress.scramble_level) - 1)
    + Math.min(50, wholeNumber(progress.warfare_cleared))
    + Math.floor(wholeNumber(progress.arcade?.garden?.best) / 10);
  let level = 1;
  while (level < STAR_THRESHOLDS.length && points >= STAR_THRESHOLDS[level]) level += 1;
  const currentThreshold = STAR_THRESHOLDS[level - 1];
  const nextThreshold = STAR_THRESHOLDS[level] ?? null;
  return { points, level, nextThreshold, remaining: nextThreshold === null ? 0 : nextThreshold - points, percent: nextThreshold === null ? 100 : Math.min(100, Math.floor((points - currentThreshold) * 100 / (nextThreshold - currentThreshold))) };
}
