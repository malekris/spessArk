import test from 'node:test';
import assert from 'node:assert/strict';
import createVineDelightRouter from './vineDelightRoutes.js';

function setup(score = 5000) {
  let spent = 0, remaining = 0, charges = 0;
  let requests = new Map();
  let tail = Promise.resolve();
  const router = createVineDelightRouter({
    authenticate: (_req, _res, next) => next(), authOptional: (_req, _res, next) => next(),
    db: {
      query: async () => [[]],
      getConnection: async () => {
        let unlock, snapshot;
        return {
          beginTransaction: async () => {},
          commit: async () => { unlock?.(); unlock = null; },
          rollback: async () => {
            if (snapshot) ({ spent, remaining, charges, requests } = snapshot);
            unlock?.(); unlock = null;
          },
          release() { unlock?.(); },
          async query(sql, values) {
            if (sql.includes('FOR UPDATE')) {
              assert.deepEqual(values, [42]);
              const previous = tail;
              tail = new Promise((resolve) => { unlock = resolve; });
              await previous;
              snapshot = { spent, remaining, charges, requests: new Map(requests) };
            }
            if (sql.includes('AS score')) return [[{ score }]];
            if (sql.startsWith('SELECT spent')) return [[{ spent, super_knife_owned: 0, super_knife_equipped: 0 }]];
            if (sql.startsWith('SELECT remaining FROM vine_game_zombix')) return [[{ remaining }]];
            if (sql.startsWith('SELECT action')) return [requests.has(values[1]) ? [{ action: requests.get(values[1]) }] : []];
            if (sql.startsWith('UPDATE vine_game_shop SET spent')) {
              assert.ok(snapshot, 'spending must hold the account lock');
              spent += 1500; charges++;
            }
            if (sql.startsWith('INSERT INTO vine_game_zombix (')) remaining = 2;
            if (sql.startsWith('UPDATE vine_game_zombix SET remaining')) { assert.ok(remaining > 0); remaining--; }
            if (sql.startsWith('INSERT INTO vine_game_zombix_requests')) requests.set(values[1], values[2]);
            return [[]];
          },
        };
      },
    },
  });
  const handler = router.stack.find((layer) => layer.route?.path === '/games/shop/zombix').route.stack.at(-1).handle;
  return { get charges() { return charges; }, async act(action, requestId) {
    let status = 200, body;
    await handler({ user: { id: 42 }, body: { action, requestId } }, { status(value) { status = value; return this; }, json(value) { body = value; return this; } });
    return { status, body };
  } };
}

test('Zombix saves two revives and can be repurchased only when depleted', async () => {
  const shop = setup();
  const bought = await shop.act('buy', 'buy-1');
  assert.equal(bought.status, 200);
  assert.equal(bought.body.balance, 3500);
  assert.equal(bought.body.score, 5000);
  assert.equal(bought.body.zombix.remaining, 2);
  assert.equal((await shop.act('buy', 'buy-2')).status, 409);
  assert.equal((await shop.act('revive', 'revive-1')).body.zombix.remaining, 1);
  assert.equal((await shop.act('revive', 'revive-2')).body.zombix.remaining, 0);
  assert.equal((await shop.act('revive', 'revive-3')).status, 409);
  const refill = await shop.act('buy', 'buy-2');
  assert.equal(refill.body.zombix.remaining, 2);
  assert.equal(refill.body.balance, 2000);
  assert.equal(shop.charges, 2);
});

test('retries cannot double-charge, double-consume, or refill a spent potion', async () => {
  const shop = setup();
  const both = await Promise.all([shop.act('buy', 'same-buy'), shop.act('buy', 'same-buy')]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal(shop.charges, 1);
  const uses = await Promise.all([shop.act('revive', 'same-revive'), shop.act('revive', 'same-revive')]);
  assert.deepEqual(uses.map((r) => r.body.zombix.remaining), [1, 1]);
  await shop.act('revive', 'second-revive');
  assert.equal((await shop.act('buy', 'same-buy')).body.zombix.remaining, 0);
  assert.equal(shop.charges, 1);
  assert.equal((await shop.act('buy', 'same-revive')).status, 409);
});

test('concurrent purchases and uses respect inventory and balance', async () => {
  const shop = setup(1500);
  const buys = await Promise.all([shop.act('buy', 'buy-a'), shop.act('buy', 'buy-b')]);
  assert.deepEqual(buys.map((r) => r.status).sort(), [200, 409]);
  const uses = await Promise.all([shop.act('revive', 'use-a'), shop.act('revive', 'use-b'), shop.act('revive', 'use-c')]);
  assert.deepEqual(uses.map((r) => r.status).sort(), [200, 200, 409]);
  assert.equal((await shop.act('buy', 'refill')).status, 409);
  assert.equal(shop.charges, 1);
});

test('Zombix rejects insufficient funds, empty inventory and malformed requests', async () => {
  const shop = setup(1499);
  assert.equal((await shop.act('buy', 'buy')).status, 409);
  assert.equal((await shop.act('revive', 'use')).status, 409);
  for (const [action, id] of [['gift', 'x'], ['buy', ''], ['revive', null], ['buy', 'x'.repeat(65)]]) {
    assert.equal((await shop.act(action, id)).status, 400);
  }
  assert.equal(shop.charges, 0);
});
