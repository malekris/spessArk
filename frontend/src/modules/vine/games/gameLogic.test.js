import test from 'node:test';
import assert from 'node:assert/strict';
import { moveMerge, mergeHasMoves, addMergeTile, scrambleWord, SCRAMBLE_WORDS } from './gameLogic.js';

test('merge combines each tile once and adds the combined value to score', () => {
  const result = moveMerge([2, 2, 2, 2, ...Array(12).fill(0)], 'left');
  assert.deepEqual(result.board.slice(0, 4), [4, 4, 0, 0]);
  assert.equal(result.score, 8);
  assert.equal(result.changed, true);
});
test('merge detects a finished board and adds new tiles only in empty cells', () => {
  assert.equal(mergeHasMoves([2,4,2,4,4,2,4,2,2,4,2,4,4,2,4,2]), false);
  const board = [2, ...Array(15).fill(0)];
  assert.deepEqual(addMergeTile(board, () => 0).slice(0, 2), [2, 2]);
});
test('each scramble puzzle rearranges its letters and changes their order', () => {
  for (const word of SCRAMBLE_WORDS) {
    const scrambled = scrambleWord(word);
    assert.notEqual(scrambled, word);
    assert.deepEqual([...scrambled].sort(), [...word].sort());
  }
});
