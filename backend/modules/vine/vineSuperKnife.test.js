import test from 'node:test';
import assert from 'node:assert/strict';
import createVineDelightRouter from './vineDelightRoutes.js';

function setup({ score = 10000, legacyOwned = false, legacyEquipped = true } = {}) {
  let state = { spent: 0, knife: null, requests: new Map() };
  let tail = Promise.resolve();
  const query = async (sql, values) => {
    if (sql.includes('AS score')) return [[{ score }]];
    if (sql.startsWith('SELECT spent')) return [[{ spent: state.spent }]];
    if (sql.startsWith('INSERT IGNORE INTO vine_game_super_knives') && legacyOwned && !state.knife) state.knife = { remaining: 3, equipped: legacyEquipped ? 1 : 0 };
    if (sql.startsWith('SELECT remaining, equipped')) return [state.knife ? [{ ...state.knife }] : []];
    if (sql.startsWith('SELECT action, boosted')) return [state.requests.has(values[1]) ? [{ ...state.requests.get(values[1]) }] : []];
    if (sql.startsWith('UPDATE vine_game_shop SET spent')) state.spent += 3000;
    if (sql.startsWith('INSERT INTO vine_game_super_knives')) state.knife = { remaining: 3, equipped: 1 };
    if (sql.startsWith('UPDATE vine_game_super_knives SET equipped = IF')) {
      assert.ok(state.knife.remaining > 0);
      if (state.knife.remaining === 1) state.knife.equipped = 0;
      state.knife.remaining--;
    } else if (sql.startsWith('UPDATE vine_game_super_knives SET equipped = ?')) state.knife.equipped = values[0];
    if (sql.startsWith('INSERT INTO vine_game_knife_requests')) state.requests.set(values[1], { action: values[2], boosted: values[3] });
    return [[]];
  };
  const router = createVineDelightRouter({
    authenticate: (_req, _res, next) => next(), authOptional: (_req, _res, next) => next(),
    db: { query, getConnection: async () => {
      let unlock, snapshot;
      return {
        beginTransaction: async () => {},
        commit: async () => { unlock?.(); unlock = null; },
        rollback: async () => { if (snapshot) state = snapshot; unlock?.(); unlock = null; },
        release() { unlock?.(); },
        async query(sql, values) {
          if (sql.includes('FOR UPDATE')) {
            assert.deepEqual(values, [42]);
            const previous = tail;
            tail = new Promise((resolve) => { unlock = resolve; });
            await previous;
            snapshot = structuredClone(state);
          }
          return query(sql, values);
        },
      };
    } },
  });
  const getHandler = (path) => router.stack.find((layer) => layer.route?.path === path).route.stack.at(-1).handle;
  return {
    async act(action, requestId) {
      let status = 200, body;
      await getHandler('/games/shop/super-knife')({ user: { id: 42 }, body: { action, requestId } }, { status(value) { status = value; return this; }, json(value) { body = value; return this; } });
      return { status, body };
    },
    async wallet() {
      let body;
      await getHandler('/games/wallet')({ user: { id: 42 } }, { json(value) { body = value; return this; }, status() { return this; } });
      return body;
    },
  };
}

test('purchase grants three rounds, last use unequips, refill costs 3000 again', async () => {
  const shop = setup();
  const bought = await shop.act('buy', 'buy-1');
  assert.equal(bought.body.balance, 7000);
  assert.equal(bought.body.score, 10000);
  assert.deepEqual(bought.body.superKnife, { owned: true, remaining: 3, equipped: true });
  assert.equal((await shop.act('buy', 'too-soon')).status, 409);
  for (let i = 1; i <= 3; i++) {
    const used = await shop.act('consume', `round-${i}`);
    assert.equal(used.body.knifeRound.active, true);
    assert.equal(used.body.superKnife.remaining, 3 - i);
    assert.equal(used.body.superKnife.equipped, i < 3);
  }
  assert.equal((await shop.act('consume', 'round-4')).body.knifeRound.active, false);
  assert.equal((await shop.act('equip', 'empty-equip')).status, 403);
  const refill = await shop.act('buy', 'refill');
  assert.deepEqual(refill.body.superKnife, { owned: true, remaining: 3, equipped: true });
  assert.equal(refill.body.balance, 4000);
});

test('existing owners receive three rounds only once and retain equip preference', async () => {
  for (const equipped of [true, false]) {
    const shop = setup({ legacyOwned: true, legacyEquipped: equipped });
    assert.deepEqual((await shop.wallet()).superKnife, { owned: true, remaining: 3, equipped });
    assert.equal((await shop.wallet()).balance, 10000);
    if (!equipped) await shop.act('equip', 'equip');
    for (let i = 0; i < 3; i++) await shop.act('consume', `old-owner-${i}`);
    assert.equal((await shop.wallet()).superKnife.remaining, 0);
    assert.equal((await shop.wallet()).superKnife.remaining, 0);
  }
});

test('duplicate purchases and round activations are safe across retries and concurrent tabs', async () => {
  const shop = setup();
  const buys = await Promise.all([shop.act('buy', 'same-buy'), shop.act('buy', 'same-buy')]);
  assert.deepEqual(buys.map((r) => r.body.balance), [7000, 7000]);
  const first = await Promise.all([shop.act('consume', 'same-round'), shop.act('consume', 'same-round')]);
  assert.deepEqual(first.map((r) => r.body.superKnife.remaining), [2, 2]);
  assert.deepEqual(first.map((r) => r.body.knifeRound.active), [true, true]);
  const rest = await Promise.all([shop.act('consume', 'a'), shop.act('consume', 'b'), shop.act('consume', 'c')]);
  assert.deepEqual(rest.map((r) => r.body.knifeRound.active), [true, true, false]);
  // The last charge stays authorized for that round and its Zombix revives.
  assert.equal((await shop.act('consume', 'b')).body.knifeRound.active, true);
  assert.equal((await shop.act('consume', 'b')).body.superKnife.remaining, 0);
  assert.equal((await shop.act('buy', 'same-buy')).body.superKnife.remaining, 0);
  assert.equal((await shop.act('buy', 'same-round')).status, 409);
});

test('unequipped knives preserve charges and inactive round decisions stay inactive', async () => {
  const shop = setup();
  await shop.act('buy', 'buy');
  await shop.act('unequip', 'unequip');
  const plain = await shop.act('consume', 'plain-round');
  assert.equal(plain.body.knifeRound.active, false);
  assert.equal(plain.body.superKnife.remaining, 3);
  await shop.act('equip', 'equip');
  assert.equal((await shop.act('consume', 'plain-round')).body.knifeRound.active, false);
  assert.equal((await shop.wallet()).superKnife.remaining, 3);
});

test('rejects insufficient funds and invalid or missing request ids', async () => {
  const shop = setup({ score: 2999 });
  assert.equal((await shop.act('buy', 'buy')).status, 409);
  assert.equal((await shop.act('equip', 'equip')).status, 403);
  for (const [action, id] of [['free', 'abc'], ['buy', undefined], ['consume', ''], ['buy', 'x'.repeat(65)]]) {
    assert.equal((await shop.act(action, id)).status, 400);
  }
  assert.equal((await shop.wallet()).balance, 2990);
});
