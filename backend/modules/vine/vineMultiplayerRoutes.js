import express from 'express';
import { MULTIPLAYER_GAMES, newMatch, playTurn, publicMatch } from './vineMultiplayerLogic.js';

export default function createVineMultiplayerRouter({ db, authenticate, notifyUser }) {
  const router = express.Router();
  let schema;
  const ensure = () => schema ||= (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS vine_multiplayer_presence (user_id INT PRIMARY KEY, seen_at DATETIME NOT NULL, INDEX (seen_at))`);
    await db.query(`CREATE TABLE IF NOT EXISTS vine_multiplayer_matches (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, player1 INT NOT NULL, player2 INT NOT NULL, game VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL, state_json TEXT NULL, version INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX (player1, status), INDEX (player2, status))`);
    await db.query(`CREATE TABLE IF NOT EXISTS vine_game_plays (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, game VARCHAR(30) NOT NULL, session_key VARCHAR(64) NULL, played_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY vine_game_play_session (user_id, session_key), INDEX vine_game_plays_recent (id))`);
  })().catch((error) => { schema = null; throw error; });
  const run = (fn) => async (req, res) => { try { await ensure(); await fn(req, res); } catch (error) { console.error('Vine multiplayer error:', error); res.status(500).json({ message: 'Could not reach multiplayer. Please try again.' }); } };
  const format = (row, user) => ({ id: row.id, player1: row.player1, player2: row.player2, player1_name: row.player1_name, player2_name: row.player2_name, game: row.game, status: row.status, state: row.state_json ? publicMatch(JSON.parse(row.state_json), user) : null });
  const select = `SELECT m.*, a.display_name AS player1_name, b.display_name AS player2_name FROM vine_multiplayer_matches m JOIN vine_users a ON a.id=m.player1 JOIN vine_users b ON b.id=m.player2`;
  router.get('/games/multiplayer', authenticate, run(async (req, res) => {
    const id = Number(req.user.id);
    await db.query('INSERT INTO vine_multiplayer_presence (user_id, seen_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE seen_at=NOW()', [id]);
    const [players] = await db.query(`SELECT u.id, u.username, u.display_name, u.avatar_url FROM vine_multiplayer_presence p JOIN vine_users u ON u.id=p.user_id WHERE p.seen_at > DATE_SUB(NOW(), INTERVAL 120 SECOND) AND u.id <> ? AND COALESCE(u.show_last_active,1) = 1 AND u.deactivated_at IS NULL AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?)) ORDER BY u.display_name LIMIT 50`, [id, id, id]);
    const [rows] = await db.query(`${select} WHERE (m.player1=? OR m.player2=?) AND m.status IN ('pending','playing','finished') AND m.updated_at > DATE_SUB(NOW(), INTERVAL 30 DAY) AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id=m.player1 AND b.blocked_id=m.player2) OR (b.blocker_id=m.player2 AND b.blocked_id=m.player1)) ORDER BY m.updated_at DESC LIMIT 20`, [id, id]);
    res.json({ players, matches: rows.map((row) => format(row, id)) });
  }));
  router.post('/games/multiplayer/invite', authenticate, run(async (req, res) => {
    const id = Number(req.user.id), target = Number(req.body?.userId), game = req.body?.game;
    if (!Number.isSafeInteger(target) || target <= 0 || target === id || !MULTIPLAYER_GAMES.includes(game)) return res.status(400).json({ message: 'Choose a player and a game.' });
    const [available] = await db.query(`SELECT u.id FROM vine_multiplayer_presence p JOIN vine_users u ON u.id=p.user_id WHERE u.id=? AND p.seen_at > DATE_SUB(NOW(), INTERVAL 120 SECOND) AND COALESCE(u.show_last_active,1)=1 AND u.deactivated_at IS NULL AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?))`, [target, id, id]);
    if (!available.length) return res.status(409).json({ message: 'That player is no longer available.' });
    const [existing] = await db.query(`SELECT id FROM vine_multiplayer_matches WHERE ((player1=? AND player2=?) OR (player1=? AND player2=?)) AND status IN ('pending','playing') AND updated_at > DATE_SUB(NOW(), INTERVAL 30 DAY) LIMIT 1`, [id, target, target, id]);
    if (existing.length) return res.status(409).json({ message: 'You already have an invitation or match with this player.' });
    const [created] = await db.query("INSERT INTO vine_multiplayer_matches (player1,player2,game,status) VALUES (?,?,?,'pending')", [id, target, game]);
    if (game === 'archery' && notifyUser) await notifyUser({ userId: target, actorId: id, type: 'game_invite', meta: { match_id: created.insertId } }).catch((error) => console.error('Archery invite notification error:', error));
    res.status(201).json({ ok: true });
  }));
  router.post('/games/multiplayer/:id', authenticate, run(async (req, res) => {
    const id = Number(req.user.id), matchId = Number(req.params.id);
    const [rows] = await db.query(`${select} WHERE m.id=? AND (m.player1=? OR m.player2=?) AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id=m.player1 AND b.blocked_id=m.player2) OR (b.blocker_id=m.player2 AND b.blocked_id=m.player1))`, [matchId, id, id]);
    const row = rows[0]; if (!row) return res.status(404).json({ message: 'Match not found.' });
    let status = row.status, state = row.state_json ? JSON.parse(row.state_json) : null;
    const action = req.body?.action;
    if (action === 'accept' && status === 'pending' && id === row.player2) { status = 'playing'; state = newMatch(row.game, [row.player1, row.player2]); }
    else if (action === 'decline' && status === 'pending' && (id === row.player2 || id === row.player1)) status = 'declined';
    else if (action === 'leave' && status === 'playing') { status = 'finished'; state.status = 'finished'; state.turn = null; state.forfeit = id; }
    else if (action === 'play' && status === 'playing') { try { state = playTurn(state, id, req.body); status = state.status; } catch (error) { return res.status(400).json({ message: error.message }); } }
    else return res.status(409).json({ message: 'That action is no longer available.' });
    const [result] = await db.query('UPDATE vine_multiplayer_matches SET status=?, state_json=?, version=version+1 WHERE id=? AND version=?', [status, state ? JSON.stringify(state) : null, matchId, row.version]);
    if (!result.affectedRows) return res.status(409).json({ message: 'Match changed. Please try again.' });
    if (action === 'play') await db.query('INSERT IGNORE INTO vine_game_plays (user_id, game, session_key) VALUES (?, ?, ?)', [id, `multi-${row.game}`, `match:${matchId}`]).catch((error) => console.error('Multiplayer activity recording error:', error));
    if (notifyUser && row.game === 'archery' && state?.rulesVersion === 2 && state.status === 'playing' && state.turn !== id && (action === 'accept' || action === 'play')) await notifyUser({ userId: state.turn, actorId: id, type: 'game_turn', meta: { match_id: matchId } }).catch((error) => console.error('Archery turn notification error:', error));
    if (notifyUser && row.game === 'archery' && state?.rulesVersion === 2 && state.status === 'finished' && action === 'play') await notifyUser({ userId: state.players.find((player) => player !== id), actorId: id, type: 'game_finished', meta: { match_id: matchId } }).catch((error) => console.error('Archery result notification error:', error));
    res.json({ match: format({ ...row, status, state_json: state ? JSON.stringify(state) : null }, id) });
  }));
  return router;
}
