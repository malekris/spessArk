import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCADE_SCORE_SELECT, vineCashForScore } from './vineGameScore.js';
import createVineDelightRouter from './vineDelightRoutes.js';

test('Vine Cash awards ten dollars for each complete ten saved points', () => {
  for (const [score, balance] of [[0, 0], [9, 0], [10, 10], [19, 10], [20, 20], [108288, 108280], ['30', 30], [-1, 0], [NaN, 0], [Infinity, 0]]) {
    assert.equal(vineCashForScore(score), balance);
  }
});

test('wallet uses the shared leaderboard score for the authenticated owner', async () => {
  let query;
  let args;
  let body;
  const router = createVineDelightRouter({
    db: { query: async (sql, values) => {
      if (sql.includes('AS score')) { query = sql; args = values; return [[{ score: 47186 }]]; }
      return [[]];
    } },
    authenticate: (_req, _res, next) => next(),
    authOptional: (_req, _res, next) => next(),
  });
  const handler = router.stack.find((layer) => layer.route?.path === '/games/wallet').route.stack.at(-1).handle;
  await handler({ user: { id: 42 } }, { json(value) { body = value; }, status() { return this; } });
  assert.deepEqual(body, { score: 47186, balance: 47180, symbol: 'VC$', zombix: { remaining: 0 }, superKnife: { owned: false, remaining: 0, equipped: false } });
  assert.deepEqual(args, [42]);
  assert.equal(query, ARCADE_SCORE_SELECT + ' WHERE u.id = ?');
  assert.ok(!query.includes('u.is_private'));
});
