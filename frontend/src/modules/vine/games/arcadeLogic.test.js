import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksCanPlace, placeBlocks, stackDrop } from './arcadeLogic.js';

test('blocks reject overlaps and clear completed rows and columns together', () => {
  const board = Array(36).fill(0);
  for (let i = 1; i < 6; i++) { board[i] = 1; board[i * 6] = 1; }
  assert.equal(placeBlocks(board, [[0, 0]], 0, 1), null);
  const result = placeBlocks(board, [[0, 0]], 0, 0);
  assert.equal(result.points, 21);
  assert.equal(result.board.reduce((sum, cell) => sum + cell, 0), 0);
  assert.equal(blocksCanPlace(Array(36).fill(1), [[[0, 0]]]), false);
});
test('stack scoring uses the actual overlap and detects a miss', () => {
  assert.deepEqual(stackDrop(25, 30, 50), { left: 30, width: 45 });
  assert.equal(stackDrop(25, 80, 50), null);
});
