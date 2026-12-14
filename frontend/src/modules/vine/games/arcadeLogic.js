export const BLOCK_SHAPES = [[[0, 0]], [[0, 0], [0, 1]], [[0, 0], [1, 0]], [[0, 0], [0, 1], [1, 0]], [[0, 0], [0, 1], [1, 0], [1, 1]], [[0, 0], [0, 1], [0, 2]]];
export function placeBlocks(board, shape, row, col) {
  const cells = shape.map(([y, x]) => [row + y, col + x]);
  if (cells.some(([y, x]) => y < 0 || x < 0 || y >= 6 || x >= 6 || board[y * 6 + x])) return null;
  const next = [...board]; cells.forEach(([y, x]) => { next[y * 6 + x] = 1; });
  const rows = Array.from({ length: 6 }, (_, y) => y).filter((y) => Array.from({ length: 6 }, (_, x) => next[y * 6 + x]).every(Boolean));
  const cols = Array.from({ length: 6 }, (_, x) => x).filter((x) => Array.from({ length: 6 }, (_, y) => next[y * 6 + x]).every(Boolean));
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (rows.includes(y) || cols.includes(x)) next[y * 6 + x] = 0;
  return { board: next, points: cells.length + (rows.length + cols.length) * 10 };
}
export const blocksCanPlace = (board, shapes) => shapes.some((shape) => shape && board.some((_, index) => placeBlocks(board, shape, Math.floor(index / 6), index % 6)));
export function stackDrop(previous, current, width) {
  const left = Math.max(previous, current), right = Math.min(previous + width, current + width);
  return right <= left ? null : { left, width: right - left };
}
