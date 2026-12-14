import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import createRouter from './vineMultiplayerRoutes.js';

test('two players can invite, accept and play with server-checked turns', async (t) => {
  let match = null;
  const notifications = [];
  const db = { query: async (sql, args = []) => {
    if (sql.includes('CREATE TABLE') || sql.includes('INSERT INTO vine_multiplayer_presence') || sql.includes('INSERT IGNORE INTO vine_game_plays')) return [[]];
    if (sql.includes('SELECT u.id FROM vine_multiplayer_presence')) return [[{ id: 2 }]];
    if (sql.includes('SELECT id FROM vine_multiplayer_matches')) return [[]];
    if (sql.includes('INSERT INTO vine_multiplayer_matches')) { match = { id: 1, player1: args[0], player2: args[1], game: args[2], status: 'pending', state_json: null, version: 0, player1_name: 'One', player2_name: 'Two' }; return [{ affectedRows: 1, insertId: 1 }]; }
    if (sql.includes('SELECT m.*')) return [[...(match && (args[1] === match.player1 || args[1] === match.player2) ? [structuredClone(match)] : [])]];
    if (sql.includes('UPDATE vine_multiplayer_matches')) { if (args[2] !== match.id || args[3] !== match.version) return [{ affectedRows: 0 }]; [match.status, match.state_json] = args; match.version++; return [{ affectedRows: 1 }]; }
    throw new Error(`Unexpected query ${sql}`);
  } };
  const app = express(); app.use(express.json());
  app.use(createRouter({ db, notifyUser: async (notification) => { notifications.push(notification); }, authenticate: (req, _res, next) => { req.user = { id: Number(req.headers['x-test-user']) }; next(); } }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const base = `http://127.0.0.1:${server.address().port}/games/multiplayer`;
  const post = (path, user, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': String(user) }, body: JSON.stringify(body) });
  assert.equal((await post('/invite', 1, { userId: 2, game: 'archery' })).status, 201);
  assert.equal((await post('/1', 1, { action: 'accept' })).status, 409);
  assert.equal((await post('/1', 3, { action: 'accept' })).status, 404);
  assert.equal((await post('/1', 2, { action: 'accept' })).status, 200);
  assert.equal(notifications[0].type, 'game_invite');
  assert.equal(notifications[1].userId, 1);
  assert.equal((await post('/1', 2, { action: 'play', x: 0, y: 0 })).status, 400);
  const shot = await post('/1', 1, { action: 'play', x: 0, y: 0 });
  assert.equal(shot.status, 200);
  assert.equal((await shot.json()).match.state.turn, 1);
  await post('/1', 1, { action: 'play', x: 0, y: 0 });
  const third = await post('/1', 1, { action: 'play', x: 0, y: 0 });
  assert.equal((await third.json()).match.state.turn, 2);
  assert.equal(notifications.length, 3);
  assert.equal(notifications[2].userId, 2);
});
