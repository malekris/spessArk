import test from 'node:test';
import assert from 'node:assert/strict';
import createVineDelightRouter from './vineDelightRoutes.js';

const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';

function setup() {
  const totals = new Map([['slice', 100], ['runner', 0], ['word', 0]]);
  const sessions = new Map();
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql, values) => {
      if (sql.startsWith('SELECT game, points FROM vine_arcade_totals')) return [[...totals].map(([game, points]) => ({ game, points }))];
      if (sql.startsWith('INSERT IGNORE INTO vine_arcade_sessions')) sessions.set(values[1] + values[2], sessions.get(values[1] + values[2]) || 0);
      else if (sql.startsWith('SELECT points FROM vine_arcade_sessions')) return [[{ points: sessions.get(values[1] + values[2]) }]];
      else if (sql.startsWith('UPDATE vine_arcade_sessions')) sessions.set(values[2] + values[3], Math.max(sessions.get(values[2] + values[3]), values[0]));
      else if (sql.startsWith('UPDATE vine_arcade_totals')) totals.set(values[2], totals.get(values[2]) + values[0]);
      return [[]];
    },
  };
  const router = createVineDelightRouter({
    db: { query: async () => [[]], getConnection: async () => connection },
    authenticate: (_req, _res, next) => next(),
    authOptional: (_req, _res, next) => next(),
  });
  const handler = router.stack.find((layer) => layer.route?.path === '/games/points').route.stack.at(-1).handle;
  return async (sessions) => {
    let status = 200;
    let body;
    const res = { status(code) { status = code; return this; }, json(value) { body = value; return this; } };
    await handler({ user: { id: 1 }, body: { sessions } }, res);
    return { status, body };
  };
}

test('slice points retain prior progress and credit only new points on retries and stale requests', async () => {
  const save = setup();
  for (const [points, expected] of [[20, 120], [20, 120], [10, 120], [45, 145]]) {
    const response = await save([{ id: first, game: 'slice', points }]);
    assert.equal(response.status, 200);
    assert.equal(response.body.total, expected);
  }
});

test('different play sessions accumulate and repeated batches cannot duplicate points', async () => {
  const save = setup();
  const batch = [{ id: first, game: 'slice', points: 10 }, { id: second, game: 'runner', points: 30 }];
  assert.equal((await save(batch)).body.total, 140);
  assert.equal((await save(batch)).body.total, 140);
  assert.equal((await save([{ id: first, game: 'runner', points: -1 }])).status, 400);
});

test('sessions in separate games contribute independently even with the same session id', async () => {
  const save = setup();
  assert.equal((await save([{ id: first, game: 'slice', points: 10 }])).body.total, 110);
  assert.equal((await save([{ id: first, game: 'runner', points: 20 }])).body.total, 130);
  assert.equal((await save([{ id: first, game: 'slice', points: 10 }])).body.total, 130);
});

test('fixed word events are credited once and malformed progress is rejected', async () => {
  const save = setup();
  const event = [{ id: 'word:2026-12-24:0', game: 'word', points: 1 }];
  assert.equal((await save(event)).body.total, 101);
  assert.equal((await save(event)).body.total, 101);
  for (const entry of [null, { id: first, game: 'unknown', points: 1 }, { id: first, game: 'slice', points: 1.5 }]) {
    assert.equal((await save([entry])).status, 400);
  }
});

test('leaderboard combines saved contributions and both multiplayer players while retaining privacy filters', async () => {
  let leaderboardSql = '';
  const router = createVineDelightRouter({
    db: { query: async (sql) => {
      if (sql.includes('AS score')) {
        leaderboardSql = sql;
        return [[{ username: 'player', score: 240, game: 'all' }]];
      }
      return [[]];
    } },
    authenticate: (_req, _res, next) => next(),
    authOptional: (_req, _res, next) => next(),
    ensureAdvancedSettingsSchema: async () => {},
  });
  const handler = router.stack.find((layer) => layer.route?.path === '/games/leaderboard').route.stack.at(-1).handle;
  let body;
  await handler({ user: { id: 1 } }, { json(value) { body = value; }, status() { return this; } });
  assert.equal(body.entries[0].score, 240);
  assert.equal(body.entries[0].game, 'all');
  for (const game of ['word', 'memory', 'runner', 'merge', 'scramble', 'warfare', 'garden', 'slice', 'survival', 'stack', 'hoops', 'blocks']) {
    assert.ok(leaderboardSql.includes('COALESCE(totals.' + game));
  }
  assert.ok(leaderboardSql.includes('$.scores[0]'));
  assert.ok(leaderboardSql.includes('$.scores[1]'));
  assert.ok(leaderboardSql.includes('COALESCE(u.is_private, 0) = 0'));
  assert.ok(leaderboardSql.includes('FROM vine_blocks'));
});
