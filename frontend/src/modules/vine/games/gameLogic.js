export const SCRAMBLE_WORDS = ["VINE", "LEAF", "BLOOM", "GARDEN", "FRIEND", "SUNSHINE", "FOREST", "BRANCH", "SCHOOL", "RIVER", "FLOWER", "BASKET", "ORANGE", "BUTTERFLY", "JOURNEY", "RAINBOW", "MUSIC", "MORNING", "HARVEST", "ADVENTURE", "SPARKLE", "HARMONY", "KINDNESS", "TOGETHER", "ELEPHANT", "COMMUNITY", "EQUATOR", "LEARNING", "MOUNTAIN", "DISCOVERY"];

export function scrambleWord(word) {
  const letters = [...word];
  let seed = [...word].reduce((value, letter) => ((value * 31) + letter.charCodeAt(0)) >>> 0, 7);
  for (let i = letters.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const index = seed % (i + 1);
    [letters[i], letters[index]] = [letters[index], letters[i]];
  }
  const mixed = letters.join('');
  return mixed === word ? word.slice(1) + word[0] : mixed;
}

export function addMergeTile(board, random = Math.random) {
  const empty = board.map((value, index) => value === 0 ? index : -1).filter((index) => index >= 0);
  if (!empty.length) return board.slice();
  const next = board.slice();
  next[empty[Math.floor(random() * empty.length)]] = random() < .9 ? 2 : 4;
  return next;
}

export function moveMerge(board, direction) {
  if (!['up', 'down', 'left', 'right'].includes(direction)) return { board: board.slice(), score: 0, changed: false };
  const next = board.slice();
  let score = 0;
  for (let line = 0; line < 4; line += 1) {
    const indexes = Array.from({ length: 4 }, (_, i) => direction === 'left' ? line * 4 + i : direction === 'right' ? line * 4 + 3 - i : direction === 'up' ? i * 4 + line : (3 - i) * 4 + line);
    const values = indexes.map((index) => board[index]).filter(Boolean);
    const merged = [];
    for (let i = 0; i < values.length; i += 1) {
      if (values[i] === values[i + 1]) { const value = values[i] * 2; merged.push(value); score += value; i += 1; }
      else merged.push(values[i]);
    }
    indexes.forEach((index, i) => { next[index] = merged[i] || 0; });
  }
  return { board: next, score, changed: next.some((value, index) => value !== board[index]) };
}

export function mergeHasMoves(board) {
  return ['up', 'down', 'left', 'right'].some((direction) => moveMerge(board, direction).changed);
}

export function validMergeState(state) {
  return Boolean(state && Number.isInteger(state.score) && state.score >= 0 && state.score <= 10000000 && Array.isArray(state.board) && state.board.length === 16 && state.board.every((value) => Number.isInteger(value) && value >= 0 && value <= 1048576 && (value === 0 || (value >= 2 && (value & (value - 1)) === 0))));
}
