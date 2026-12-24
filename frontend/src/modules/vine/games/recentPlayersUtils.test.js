import test from 'node:test';
import assert from 'node:assert/strict';
import { groupRecentPlays, relativePlayTime } from './recentPlayersUtils.js';

test('groups consecutive nearby repeats, including across loaded pages', () => {
  const rows = [
    { id: 4, username: 'a', game: 'runner', played_at: '2026-12-24T08:05:00Z' },
    { id: 3, username: 'a', game: 'runner', played_at: '2026-12-24T08:03:00Z' },
    { id: 2, username: 'b', game: 'runner', played_at: '2026-12-24T08:02:00Z' },
    { id: 1, username: 'a', game: 'runner', played_at: '2026-12-24T08:01:00Z' },
  ];
  assert.deepEqual(groupRecentPlays(rows).map(({ id, count }) => [id, count]), [[4, 2], [2, 1], [1, 1]]);
  assert.equal(rows[0].count, undefined);
});

test('keeps distant and privacy-distinct entries separate', () => {
  const rows = [
    { id: 3, username: 'a', game: 'runner', only_you: 1, played_at: '2026-12-24T08:10:00Z' },
    { id: 2, username: 'a', game: 'runner', only_you: 0, played_at: '2026-12-24T08:09:00Z' },
    { id: 1, username: 'a', game: 'runner', only_you: 0, played_at: '2026-12-24T08:01:00Z' },
  ];
  assert.equal(groupRecentPlays(rows).length, 3);
});

test('shows relative and exact times with a safe fallback', () => {
  const now = Date.parse('2026-12-24T08:00:00Z');
  const result = relativePlayTime('2026-12-24T07:58:00Z', now);
  assert.ok(result.relative.includes('2'));
  assert.ok(result.exact);
  assert.deepEqual(relativePlayTime('bad date', now), { relative: 'Recently', exact: '' });
});
