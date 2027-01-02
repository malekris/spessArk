import { ARCADE_SCORE_SELECT, ARCADE_TOTAL_SQL, vineCashForScore } from "./vineGameScore.js";
import express from "express";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { getQuestProgress, resolveFriendshipCharms } from "./vineDelightLogic.js";
import {
  getAnniversaryPeriod,
  getMonthlyRewindPeriod,
  getWeeklyRewindPeriod,
  getYearlyRewindPeriod,
  renderRewindCardSvg,
} from "./weeklyRewindCard.js";

const GUESTBOOK_MESSAGE_LIMIT = 180;
const QUEST_TITLE_LIMIT = 120;
const QUEST_EMOJIS = ["🏆", "🌱", "📚", "💪", "✨", "🤝"];
const BACKEND_UPLOADS_DIR = fileURLToPath(new URL("../../uploads/", import.meta.url));

const parseDate = (value) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// The New Year Sale runs through January 30, 2027 (UTC), then pricing returns
// to the regular catalogue automatically on both the API and the client.
const NEW_YEAR_SALE_START_MS = Date.UTC(2027, 0, 1);
const NEW_YEAR_SALE_END_MS = Date.UTC(2027, 0, 31);
const isNewYearSaleActive = () => Date.now() >= NEW_YEAR_SALE_START_MS && Date.now() < NEW_YEAR_SALE_END_MS;
const newYearSalePrice = (price) => isNewYearSaleActive() ? Math.floor(Number(price) / 2) : Number(price);

export default function createVineDelightRouter({
  db,
  authenticate,
  authOptional,
  ensureCommunitySchema,
  ensurePokeSchema,
  ensureAdvancedSettingsSchema,
  getCommunityRole,
  isCommunityModOrOwner,
  isUserBlocked,
  notifyUser,
  notifyUsersBulk,
  uploadBufferToCloudinary,
  deleteCloudinaryByUrl,
  emitVineFeedUpdated,
  clearVineReadCache,
  onArcadeProgress,
  onArcadeOpened,
}) {
  const router = express.Router();
  let gamesSchemaPromise;
  const ensureGamesSchema = () => {
    if (!gamesSchemaPromise) gamesSchemaPromise = (async () => { await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_progress (
        user_id INT NOT NULL PRIMARY KEY,
        word_day VARCHAR(10) NOT NULL DEFAULT '',
        word_guesses TEXT NULL,
        word_wins INT NOT NULL DEFAULT 0,
        memory_level INT NOT NULL DEFAULT 1,
        runner_best INT NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_extra_progress (
        user_id INT NOT NULL PRIMARY KEY,
        merge_best INT NOT NULL DEFAULT 0,
        merge_state TEXT NULL,
        scramble_level INT NOT NULL DEFAULT 1,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_warfare_progress (
        user_id INT NOT NULL PRIMARY KEY,
        levels_cleared INT NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_plays (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        game VARCHAR(30) NOT NULL,
        session_key VARCHAR(64) NULL,
        played_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY vine_game_play_session (user_id, session_key),
        INDEX vine_game_plays_recent (id)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_arcade_visits (
        user_id INT NOT NULL PRIMARY KEY,
        first_opened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_live_presence (
        user_id INT NOT NULL PRIMARY KEY,
        game VARCHAR(30) NOT NULL,
        level INT NULL,
        seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX vine_game_live_seen (seen_at)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_arcade_progress (
        user_id INT NOT NULL,
        game VARCHAR(20) NOT NULL,
        best_score INT NOT NULL DEFAULT 0,
        game_state TEXT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, game)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_arcade_totals (
        user_id INT NOT NULL,
        game VARCHAR(20) NOT NULL,
        points BIGINT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, game)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_arcade_sessions (
        user_id INT NOT NULL,
        session_id VARCHAR(64) NOT NULL,
        game VARCHAR(20) NOT NULL,
        points INT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, session_id, game)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_shop (
        user_id INT NOT NULL PRIMARY KEY,
        spent BIGINT UNSIGNED NOT NULL DEFAULT 0,
        super_knife_owned TINYINT NOT NULL DEFAULT 0,
        super_knife_equipped TINYINT NOT NULL DEFAULT 0
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_cosmetics (
        user_id INT NOT NULL PRIMARY KEY,
        owned TEXT NOT NULL,
        equipped TEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_reward_crates (
        user_id INT NOT NULL,
        milestone_points BIGINT UNSIGNED NOT NULL,
        crate_tier VARCHAR(20) NOT NULL,
        opened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, milestone_points)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_reward_wallet (
        user_id INT NOT NULL PRIMARY KEY,
        cash_earned BIGINT UNSIGNED NOT NULL DEFAULT 0
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_super_knives (
        user_id INT NOT NULL PRIMARY KEY,
        remaining TINYINT UNSIGNED NOT NULL DEFAULT 0,
        equipped TINYINT NOT NULL DEFAULT 0
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_knife_requests (
        user_id INT NOT NULL,
        request_id VARCHAR(64) NOT NULL,
        action VARCHAR(10) NOT NULL,
        boosted TINYINT NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, request_id)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_zombix (
        user_id INT NOT NULL PRIMARY KEY,
        remaining TINYINT UNSIGNED NOT NULL DEFAULT 0
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_zombix_requests (
        user_id INT NOT NULL,
        request_id VARCHAR(64) NOT NULL,
        action VARCHAR(10) NOT NULL,
        PRIMARY KEY (user_id, request_id)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_powerups (
        user_id INT NOT NULL PRIMARY KEY,
        bomb_shield INT UNSIGNED NOT NULL DEFAULT 0,
        combo_juice INT UNSIGNED NOT NULL DEFAULT 0,
        fruit_magnet INT UNSIGNED NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_powerup_requests (
        user_id INT NOT NULL,
        request_id VARCHAR(64) NOT NULL,
        item VARCHAR(30) NOT NULL,
        PRIMARY KEY (user_id, request_id)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_special_items (
        user_id INT NOT NULL PRIMARY KEY,
        yigas_dagger INT UNSIGNED NOT NULL DEFAULT 0,
        onahs_dagger INT UNSIGNED NOT NULL DEFAULT 0,
        gideons_rain INT UNSIGNED NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_special_item_requests (
        user_id INT NOT NULL,
        request_id VARCHAR(64) NOT NULL,
        item VARCHAR(30) NOT NULL,
        action VARCHAR(10) NOT NULL,
        PRIMARY KEY (user_id, request_id)
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_survival_items (
        user_id INT NOT NULL PRIMARY KEY,
        kayabwexin INT UNSIGNED NOT NULL DEFAULT 0,
        guardian_angel INT UNSIGNED NOT NULL DEFAULT 0,
        spess_nuke INT UNSIGNED NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `); await db.query(`
      CREATE TABLE IF NOT EXISTS vine_game_survival_item_requests (
        user_id INT NOT NULL,
        request_id VARCHAR(64) NOT NULL,
        item VARCHAR(30) NOT NULL,
        action VARCHAR(10) NOT NULL,
        PRIMARY KEY (user_id, request_id)
      )
    `); await db.query(`CREATE TABLE IF NOT EXISTS vine_multiplayer_matches (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, player1 INT NOT NULL, player2 INT NOT NULL, game VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL, state_json TEXT NULL, version INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX (player1, status), INDEX (player2, status))`); })().catch((error) => { gamesSchemaPromise = null; throw error; });
    return gamesSchemaPromise;
  };

  router.get('/games/progress', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      const [rows] = await db.query('SELECT word_day, word_guesses, word_wins, memory_level, runner_best FROM vine_game_progress WHERE user_id = ?', [Number(req.user.id)]);
      const row = rows[0];
      const [extraRows] = await db.query('SELECT merge_best, merge_state, scramble_level FROM vine_game_extra_progress WHERE user_id = ?', [Number(req.user.id)]);
      const extra = extraRows[0];
      const [warfareRows] = await db.query('SELECT levels_cleared FROM vine_game_warfare_progress WHERE user_id = ?', [Number(req.user.id)]);
      const [arcadeRows] = await db.query('SELECT game, best_score, game_state FROM vine_game_arcade_progress WHERE user_id = ?', [Number(req.user.id)]);
      const arcade = {};
      for (const item of arcadeRows) {
        let savedState = null;
        try { savedState = JSON.parse(item.game_state || 'null'); } catch { /* Ignore invalid saved state. */ }
        arcade[item.game] = { best: Number(item.best_score || 0), state: savedState };
      }
      const baselines = {
        word: Number(row?.word_wins || 0), memory: Math.max(0, Number(row?.memory_level || 1) - 1),
        runner: Number(row?.runner_best || 0), merge: Number(extra?.merge_best || 0),
        scramble: Math.max(0, Number(extra?.scramble_level || 1) - 1), warfare: Number(warfareRows[0]?.levels_cleared || 0),
        ...Object.fromEntries(['garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'].map((game) =>
          [game, Number(game === 'slice' ? arcade.slice?.state?.points ?? arcade.slice?.best ?? 0 : arcade[game]?.best || 0)])),
      };
      await db.query('INSERT IGNORE INTO vine_arcade_totals (user_id, game, points) VALUES ?', [
        Object.entries(baselines).map(([game, points]) => [Number(req.user.id), game, points]),
      ]);
      const [savedTotals] = await db.query('SELECT game, points FROM vine_arcade_totals WHERE user_id = ?', [Number(req.user.id)]);
      const game_totals = Object.fromEntries(savedTotals.map((entry) => [entry.game, Number(entry.points)]));
      arcade.slice = { ...arcade.slice, total: game_totals.slice || 0 };
      let guesses = [];
      let mergeState = null;
      try { guesses = JSON.parse(row?.word_guesses || '[]'); } catch { /* Older invalid data is ignored. */ }
      try { mergeState = JSON.parse(extra?.merge_state || 'null'); } catch { /* Invalid saved games are ignored. */ }
      return res.json({ game_totals, word_day: row?.word_day || '', word_guesses: Array.isArray(guesses) ? guesses : [], word_wins: Number(row?.word_wins || 0), memory_level: Number(row?.memory_level || 1), runner_best: Number(row?.runner_best || 0), merge_best: Number(extra?.merge_best || 0), merge_state: mergeState, scramble_level: Number(extra?.scramble_level || 1), warfare_cleared: Number(warfareRows[0]?.levels_cleared || 0), arcade });
    } catch (error) { console.error('Vine games progress error:', error); return res.status(500).json({ message: 'Could not load game progress' }); }
  });

  router.get('/games/recent-plays', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      await ensureAdvancedSettingsSchema();
      const viewerId = Number(req.user.id);
      const before = req.query.before === undefined ? null : Number(req.query.before);
      if (before !== null && (!Number.isSafeInteger(before) || before <= 0)) return res.status(400).json({ message: 'Invalid page cursor' });
      const [rows] = await db.query(`
        SELECT plays.id, plays.game, plays.played_at, u.username, u.display_name, u.avatar_url, u.is_verified,
          (COALESCE(u.is_private, 0) <> 0 OR COALESCE(u.hide_from_search, 0) <> 0 OR COALESCE(u.show_last_active, 1) = 0) AS only_you,
          CONCAT_WS(' and ',
            CASE WHEN COALESCE(u.is_private, 0) <> 0 THEN 'your profile is private' END,
            CASE WHEN COALESCE(u.hide_from_search, 0) <> 0 THEN 'your profile is hidden from search' END,
            CASE WHEN COALESCE(u.show_last_active, 1) = 0 THEN 'your last active status is hidden' END
          ) AS visibility_reason
        FROM vine_game_plays plays JOIN vine_users u ON u.id = plays.user_id
        WHERE (? IS NULL OR plays.id < ?)
          AND (u.id = ? OR (COALESCE(u.is_private, 0) = 0 AND COALESCE(u.hide_from_search, 0) = 0 AND COALESCE(u.show_last_active, 1) = 1))
          AND u.deactivated_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))
        ORDER BY plays.id DESC LIMIT 21
      `, [before, before, viewerId, viewerId, viewerId]);
      const page = rows.slice(0, 20);
      return res.json({ entries: page, nextCursor: rows.length > 20 ? page.at(-1).id : null });
    } catch (error) { console.error('Vine recent game plays error:', error); return res.status(500).json({ message: 'Could not load recent players' }); }
  });

  router.post('/games/open', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      const [result] = await db.query(
        'INSERT IGNORE INTO vine_arcade_visits (user_id) VALUES (?)',
        [userId]
      );
      const firstOpen = Number(result?.affectedRows || 0) === 1;
      if (firstOpen) {
        void onArcadeOpened?.({ userId });
      }
      return res.status(firstOpen ? 201 : 200).json({ success: true, firstOpen });
    } catch (error) {
      console.error('Vine arcade open tracking error:', error);
      return res.status(500).json({ message: 'Could not open Vine Games' });
    }
  });

  router.post('/games/recent-plays', authenticate, async (req, res) => {
    try {
      const game = req.body?.game;
      if (!['word', 'memory', 'runner', 'merge', 'scramble', 'warfare', 'garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'].includes(game)) return res.status(400).json({ message: 'Invalid game' });
      await ensureGamesSchema();
      await db.query('INSERT INTO vine_game_plays (user_id, game) VALUES (?, ?)', [Number(req.user.id), game]);
      return res.status(201).json({ success: true });
    } catch (error) { console.error('Vine game play recording error:', error); return res.status(500).json({ message: 'Could not record game activity' }); }
  });

  router.post('/games/now-playing', authenticate, async (req, res) => {
    try {
      const allowedGames = ['word', 'memory', 'runner', 'merge', 'scramble', 'warfare', 'garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'];
      const game = req.body?.game;
      const level = req.body?.level == null ? null : Number(req.body.level);
      if (game !== null && game !== '' && !allowedGames.includes(game)) return res.status(400).json({ message: 'Invalid game' });
      if (level !== null && (!Number.isSafeInteger(level) || level < 1 || level > 10000)) return res.status(400).json({ message: 'Invalid level' });
      await ensureGamesSchema();
      if (!game) {
        if (typeof req.body?.previousGame === 'string' && allowedGames.includes(req.body.previousGame)) {
          await db.query('DELETE FROM vine_game_live_presence WHERE user_id = ? AND game = ?', [Number(req.user.id), req.body.previousGame]);
        }
        return res.json({ success: true, active: false });
      }
      await db.query(`
        INSERT INTO vine_game_live_presence (user_id, game, level, seen_at) VALUES (?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE game = VALUES(game), level = VALUES(level), seen_at = NOW()
      `, [Number(req.user.id), game, level]);
      return res.json({ success: true, active: true });
    } catch (error) { console.error('Vine now-playing update error:', error); return res.status(500).json({ message: 'Could not update live game status' }); }
  });

  router.get('/games/now-playing', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      await ensureAdvancedSettingsSchema();
      const viewerId = Number(req.user.id);
      const [rows] = await db.query(`
        SELECT live.user_id, live.game, live.level, live.seen_at, u.username, u.display_name, u.avatar_url, u.is_verified
        FROM vine_game_live_presence live JOIN vine_users u ON u.id = live.user_id
        WHERE live.seen_at >= DATE_SUB(NOW(), INTERVAL 75 SECOND)
          AND u.id <> ?
          AND COALESCE(u.is_private, 0) = 0 AND COALESCE(u.hide_from_search, 0) = 0 AND COALESCE(u.show_last_active, 1) = 1
          AND u.deactivated_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM vine_blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))
        ORDER BY live.seen_at DESC LIMIT 30
      `, [viewerId, viewerId, viewerId]);
      return res.json({ players: rows });
    } catch (error) { console.error('Vine now-playing load error:', error); return res.status(500).json({ message: 'Could not load live players' }); }
  });

  router.get('/games/leaderboard', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      await ensureAdvancedSettingsSchema();
      const viewerId = Number(req.user.id);
      const [rows] = await db.query(`
        ${ARCADE_SCORE_SELECT}
        WHERE ${ARCADE_TOTAL_SQL} > 0
          AND COALESCE(u.is_private, 0) = 0
          AND COALESCE(u.hide_from_search, 0) = 0
          AND u.deactivated_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM vine_blocks b
            WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
               OR (b.blocker_id = u.id AND b.blocked_id = ?)
          )
        ORDER BY score DESC, u.id ASC
        LIMIT 20
      `, [viewerId, viewerId]);
      return res.json({ entries: rows.map((row) => ({ username: row.username, display_name: row.display_name || row.username, avatar_url: row.avatar_url, is_verified: Number(row.is_verified) === 1, score: Number(row.score), game: row.game })) });
    } catch (error) { console.error('Vine games leaderboard error:', error); return res.status(500).json({ message: 'Could not load leaderboard' }); }
  });

  const walletFor = async (connection, userId) => {
    const [rows] = await connection.query(`${ARCADE_SCORE_SELECT} WHERE u.id = ?`, [userId]);
    const [items] = await connection.query('SELECT spent, super_knife_owned, super_knife_equipped FROM vine_game_shop WHERE user_id = ?', [userId]);
    // Legacy owners receive three rounds once. Empty inventory rows are retained,
    // so later wallet reads cannot refill a depleted knife.
    await connection.query(`INSERT IGNORE INTO vine_game_super_knives (user_id, remaining, equipped)
      SELECT user_id, 3, super_knife_equipped FROM vine_game_shop WHERE user_id = ? AND super_knife_owned = 1`, [userId]);
    const [cosmeticRows] = await connection.query('SELECT owned, equipped FROM vine_game_cosmetics WHERE user_id = ?', [userId]);
    const [openedCrates] = await connection.query('SELECT milestone_points FROM vine_game_reward_crates WHERE user_id = ?', [userId]);
    const [rewardCashRows] = await connection.query('SELECT cash_earned FROM vine_game_reward_wallet WHERE user_id = ?', [userId]);
    const [knives] = await connection.query('SELECT remaining, equipped FROM vine_game_super_knives WHERE user_id = ?', [userId]);
    const [potions] = await connection.query('SELECT remaining FROM vine_game_zombix WHERE user_id = ?', [userId]);
    const [powerupRows] = await connection.query('SELECT bomb_shield, combo_juice, fruit_magnet FROM vine_game_powerups WHERE user_id = ?', [userId]);
    const [specialItemRows] = await connection.query('SELECT yigas_dagger, onahs_dagger, gideons_rain FROM vine_game_special_items WHERE user_id = ?', [userId]);
    const [survivalItemRows] = await connection.query('SELECT kayabwexin, guardian_angel, spess_nuke FROM vine_game_survival_items WHERE user_id = ?', [userId]);
    const [survivalProgressRows] = await connection.query("SELECT game_state FROM vine_game_arcade_progress WHERE user_id = ? AND game = 'survival'", [userId]);
    const score = Number(rows[0]?.score || 0);
    const item = items[0] || {};
    const knife = knives[0] || {};
    let cosmetics = { owned: [], equipped: { frame: '', name: '', trail: '' } };
    try { if (cosmeticRows[0]) cosmetics = { owned: JSON.parse(cosmeticRows[0].owned || '[]'), equipped: JSON.parse(cosmeticRows[0].equipped || '{}') }; } catch { /* Treat malformed cosmetic state as empty. */ }
    const remaining = Number(knife.remaining || 0);
    const reachedMilestones = Math.floor(score / 10000);
    const opened = new Set(openedCrates.map((crate) => Number(crate.milestone_points)));
    const crateTiers = ['Bronze', 'Silver', 'Gold', 'Emerald', 'Diamond', 'Mythic', 'Legendary'];
    const rewards = Array.from({ length: reachedMilestones }, (_, index) => {
      const milestone = (index + 1) * 10000;
      const tier = crateTiers[Math.min(index, crateTiers.length - 1)];
      return opened.has(milestone) ? null : { milestone, tier };
    }).filter(Boolean);
    const rewardCash = Number(rewardCashRows[0]?.cash_earned || 0);
    const powerups = powerupRows[0] || {};
    const specialItems = specialItemRows[0] || {};
    const survivalItems = survivalItemRows[0] || {};
    let survivalLevel = 1;
    try { survivalLevel = Math.max(1, Math.min(5, Number(JSON.parse(survivalProgressRows[0]?.game_state || '{}')?.level || 1))); } catch { /* Treat malformed survival state as level one. */ }
    return { score, balance: Math.max(0, vineCashForScore(score) + rewardCash - Number(item.spent || 0)), rewardCash, symbol: 'VC$', newYearSale: { active: isNewYearSaleActive(), discountPercent: 50, endsAt: '2027-01-31T00:00:00.000Z' }, cosmetics, rewards: { crates: rewards, unopenedCount: rewards.length, openedCount: opened.size, nextMilestone: (reachedMilestones + 1) * 10000 }, zombix: { remaining: Number(potions[0]?.remaining || 0) },
      powerups: { bombShield: Number(powerups.bomb_shield || 0), comboJuice: Number(powerups.combo_juice || 0), fruitMagnet: Number(powerups.fruit_magnet || 0) },
      specialItems: { yigasDagger: Number(specialItems.yigas_dagger || 0), onahsDagger: Number(specialItems.onahs_dagger || 0), gideonsRain: Number(specialItems.gideons_rain || 0) },
      survival: { level: survivalLevel, unlocked: survivalLevel >= 5 },
      survivalItems: { kayabwexin: Number(survivalItems.kayabwexin || 0), guardianAngel: Number(survivalItems.guardian_angel || 0), spessNuke: Number(survivalItems.spess_nuke || 0) },
      superKnife: { owned: remaining > 0, remaining, equipped: remaining > 0 && Number(knife.equipped) === 1 } };
  };

  router.get('/games/wallet', authenticate, async (req, res) => {
    try {
      await ensureGamesSchema();
      return res.json(await walletFor(db, Number(req.user.id)));
    } catch (error) {
      console.error('Vine Cash balance error:', error);
      return res.status(500).json({ message: 'Could not load Vine Cash' });
    }
  });

  router.post('/games/rewards/open', authenticate, async (req, res) => {
    const milestone = Number(req.body?.milestone);
    if (!Number.isSafeInteger(milestone) || milestone < 10000 || milestone % 10000 !== 0) {
      return res.status(400).json({ message: 'Choose a valid Vine Rewards crate.' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      const wallet = await walletFor(connection, userId);
      if (wallet.score < milestone) {
        await connection.rollback();
        return res.status(409).json({ message: 'Keep playing to unlock this crate.' });
      }
      const [previous] = await connection.query('SELECT milestone_points FROM vine_game_reward_crates WHERE user_id = ? AND milestone_points = ? FOR UPDATE', [userId, milestone]);
      if (previous.length) {
        await connection.rollback();
        return res.status(409).json({ message: 'This crate has already been opened.' });
      }
      const tierIndex = milestone / 10000;
      const tiers = ['Bronze', 'Silver', 'Gold', 'Emerald', 'Diamond', 'Mythic', 'Legendary'];
      const tier = tiers[Math.min(tierIndex - 1, tiers.length - 1)];
      await connection.query('INSERT INTO vine_game_reward_wallet (user_id, cash_earned) VALUES (?, 10000) ON DUPLICATE KEY UPDATE cash_earned = cash_earned + 10000', [userId]);
      let rewardText = 'VC$ 10,000';
      if (tierIndex === 1) {
        await connection.query('INSERT INTO vine_game_zombix (user_id, remaining) VALUES (?, 2) ON DUPLICATE KEY UPDATE remaining = LEAST(255, remaining + 2)', [userId]);
        rewardText += ' + Zombix · 2 revives';
      } else if (tierIndex === 2) {
        await connection.query('INSERT INTO vine_game_super_knives (user_id, remaining, equipped) VALUES (?, 3, 1) ON DUPLICATE KEY UPDATE remaining = LEAST(255, remaining + 3), equipped = 1', [userId]);
        rewardText += ' + Super Knife · 3 boosted rounds';
      } else {
        await connection.query('INSERT INTO vine_game_zombix (user_id, remaining) VALUES (?, 2) ON DUPLICATE KEY UPDATE remaining = LEAST(255, remaining + 2)', [userId]);
        await connection.query('INSERT INTO vine_game_super_knives (user_id, remaining, equipped) VALUES (?, 3, 1) ON DUPLICATE KEY UPDATE remaining = LEAST(255, remaining + 3), equipped = 1', [userId]);
        rewardText += ' + Zombix · 2 revives + Super Knife · 3 boosted rounds';
      }
      await connection.query('INSERT INTO vine_game_reward_crates (user_id, milestone_points, crate_tier) VALUES (?, ?, ?)', [userId, milestone, tier]);
      const updated = await walletFor(connection, userId);
      await connection.commit();
      return res.json({ ...updated, openedCrate: { milestone, tier, reward: rewardText } });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine Rewards crate error:', error);
      return res.status(500).json({ message: 'Could not open this crate. Please try again.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/super-knife', authenticate, async (req, res) => {
    const { action, requestId } = req.body || {};
    const price = newYearSalePrice(3000);
    if (!['buy', 'equip', 'unequip', 'consume'].includes(action) || typeof requestId !== 'string' || !/^[a-z0-9:_-]{1,64}$/i.test(requestId)) {
      return res.status(400).json({ message: 'Invalid Super Knife request' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      const [previous] = await connection.query('SELECT action, boosted FROM vine_game_knife_requests WHERE user_id = ? AND request_id = ?', [userId, requestId]);
      if (previous.length && previous[0].action !== action) {
        await connection.rollback();
        return res.status(409).json({ message: 'This request was already used for another action.' });
      }
      let boosted = Number(previous[0]?.boosted) === 1;
      if (!previous.length) {
        const wallet = await walletFor(connection, userId);
        if (action === 'buy') {
          if (wallet.superKnife.remaining > 0 || wallet.balance < price) {
            await connection.rollback();
            return res.status(409).json({ message: wallet.superKnife.remaining > 0 ? 'Use your remaining Super Knife rounds before buying a refill.' : `You need VC$${price.toLocaleString()} to buy the Super Knife.` });
          }
          await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
          await connection.query('INSERT INTO vine_game_super_knives (user_id, remaining, equipped) VALUES (?, 3, 1) ON DUPLICATE KEY UPDATE remaining = 3, equipped = 1', [userId]);
        } else if (action === 'consume') {
          boosted = wallet.superKnife.equipped;
          if (boosted) {
            await connection.query('UPDATE vine_game_super_knives SET equipped = IF(remaining = 1, 0, equipped), remaining = remaining - 1 WHERE user_id = ? AND remaining > 0', [userId]);
          }
        } else {
          if (!wallet.superKnife.owned) {
            await connection.rollback();
            return res.status(403).json({ message: 'Purchase the Super Knife before equipping it.' });
          }
          await connection.query('UPDATE vine_game_super_knives SET equipped = ? WHERE user_id = ?', [action === 'equip' ? 1 : 0, userId]);
        }
        await connection.query('INSERT INTO vine_game_knife_requests (user_id, request_id, action, boosted) VALUES (?, ?, ?, ?)', [userId, requestId, action, boosted ? 1 : 0]);
      }
      const updated = await walletFor(connection, userId);
      await connection.commit();
      return res.json({ ...updated, ...(action === 'consume' ? { knifeRound: { id: requestId, active: boosted } } : {}) });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine Shop error:', error);
      return res.status(500).json({ message: 'Could not update your Super Knife. Please try again.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/zombix', authenticate, async (req, res) => {
    const { action, requestId } = req.body || {};
    const price = newYearSalePrice(1500);
    if (!['buy', 'revive'].includes(action) || typeof requestId !== 'string' || !/^[a-z0-9:_-]{1,64}$/i.test(requestId)) {
      return res.status(400).json({ message: 'Invalid Zombix request' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      const [previous] = await connection.query('SELECT action FROM vine_game_zombix_requests WHERE user_id = ? AND request_id = ?', [userId, requestId]);
      if (previous.length && previous[0].action !== action) {
        await connection.rollback();
        return res.status(409).json({ message: 'This request was already used for another action.' });
      }
      if (!previous.length) {
        const wallet = await walletFor(connection, userId);
        if (action === 'buy') {
          if (wallet.zombix.remaining > 0 || wallet.balance < price) {
            await connection.rollback();
            return res.status(409).json({ message: wallet.zombix.remaining > 0 ? 'Use your remaining Zombix revives before buying another potion.' : `You need VC$${price.toLocaleString()} to buy Zombix.` });
          }
          await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
          await connection.query('INSERT INTO vine_game_zombix (user_id, remaining) VALUES (?, 2) ON DUPLICATE KEY UPDATE remaining = 2', [userId]);
        } else {
          if (wallet.zombix.remaining < 1) {
            await connection.rollback();
            return res.status(409).json({ message: 'No Zombix revives left. Pick up another potion in Vine Shop.' });
          }
          await connection.query('UPDATE vine_game_zombix SET remaining = remaining - 1 WHERE user_id = ? AND remaining > 0', [userId]);
        }
        // Retries return the saved result without charging or consuming twice.
        await connection.query('INSERT INTO vine_game_zombix_requests (user_id, request_id, action) VALUES (?, ?, ?)', [userId, requestId, action]);
      }
      const wallet = await walletFor(connection, userId);
      await connection.commit();
      return res.json(wallet);
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine Zombix error:', error);
      return res.status(500).json({ message: 'Could not update Zombix. Please try again.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/powerup', authenticate, async (req, res) => {
    const { action = 'buy', item, requestId } = req.body || {};
    const catalog = {
      'bomb-shield': { column: 'bomb_shield', label: 'Bomb Shield', originalPrice: 500 },
      'combo-juice': { column: 'combo_juice', label: 'Combo Juice', originalPrice: 700 },
      'fruit-magnet': { column: 'fruit_magnet', label: 'Fruit Magnet', originalPrice: 900 },
    };
    const product = catalog[item];
    const price = product ? newYearSalePrice(product.originalPrice) : 0;
    if (!product || !['buy', 'use'].includes(action) || typeof requestId !== 'string' || !/^[a-z0-9:_-]{1,64}$/i.test(requestId)) {
      return res.status(400).json({ message: 'Invalid power-up request' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      await connection.query('INSERT IGNORE INTO vine_game_powerups (user_id) VALUES (?)', [userId]);
      const [previous] = await connection.query('SELECT item FROM vine_game_powerup_requests WHERE user_id = ? AND request_id = ?', [userId, requestId]);
      if (previous.length && previous[0].item !== item) {
        await connection.rollback();
        return res.status(409).json({ message: 'This request was already used for another power-up.' });
      }
      if (!previous.length) {
        if (action === 'buy') {
          const wallet = await walletFor(connection, userId);
          if (wallet.balance < price) {
            await connection.rollback();
            return res.status(409).json({ message: `You need VC$${price.toLocaleString()} to buy ${product.label}.` });
          }
          await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
          await connection.query(`UPDATE vine_game_powerups SET ${product.column} = ${product.column} + 1 WHERE user_id = ?`, [userId]);
        } else {
          const [consumed] = await connection.query(
            `UPDATE vine_game_powerups
             SET ${product.column} = ${product.column} - 1
             WHERE user_id = ? AND ${product.column} > 0`,
            [userId]
          );
          if (Number(consumed?.affectedRows || 0) !== 1) {
            await connection.rollback();
            return res.status(409).json({ message: `No ${product.label} uses are loaded. Buy one in Vine Shop first.` });
          }
        }
        await connection.query('INSERT INTO vine_game_powerup_requests (user_id, request_id, item) VALUES (?, ?, ?)', [userId, requestId, item]);
      }
      const updated = await walletFor(connection, userId);
      await connection.commit();
      return res.json({ ...updated, ...(action === 'use' ? { usedPowerup: item } : { purchasedPowerup: item }) });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error(`Vine power-up ${action} error:`, error);
      return res.status(500).json({ message: action === 'use' ? 'Could not activate this power-up. Please try again.' : 'Could not add this power-up to your inventory. Please try again.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/special-item', authenticate, async (req, res) => {
    const { action, item, requestId } = req.body || {};
    const catalog = {
      'yigas-dagger': { column: 'yigas_dagger', walletKey: 'yigasDagger', label: "Yiga's Dagger", originalPrice: 10000, grant: 1 },
      'onahs-dagger': { column: 'onahs_dagger', walletKey: 'onahsDagger', label: "Onah's Dagger", originalPrice: 15000, grant: 1 },
      'gideons-rain': { column: 'gideons_rain', walletKey: 'gideonsRain', label: "Gideon's Rain", originalPrice: 40000, grant: 2 },
    };
    const product = catalog[item];
    const price = product ? newYearSalePrice(product.originalPrice) : 0;
    if (!product || !['buy', 'use'].includes(action) || typeof requestId !== 'string' || !/^[a-z0-9:_-]{1,64}$/i.test(requestId)) {
      return res.status(400).json({ message: 'Invalid special item request' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      await connection.query('INSERT IGNORE INTO vine_game_special_items (user_id) VALUES (?)', [userId]);
      const [previous] = await connection.query('SELECT item, action FROM vine_game_special_item_requests WHERE user_id = ? AND request_id = ?', [userId, requestId]);
      if (previous.length && (previous[0].item !== item || previous[0].action !== action)) {
        await connection.rollback();
        return res.status(409).json({ message: 'This request was already used for another item action.' });
      }
      if (!previous.length) {
        const wallet = await walletFor(connection, userId);
        const count = Number(wallet.specialItems?.[product.walletKey] || 0);
        if (action === 'buy') {
          if (wallet.balance < price) {
            await connection.rollback();
            return res.status(409).json({ message: `You need VC$${price.toLocaleString()} to buy ${product.label}.` });
          }
          await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
          await connection.query(`UPDATE vine_game_special_items SET ${product.column} = ${product.column} + ? WHERE user_id = ?`, [product.grant, userId]);
        } else {
          if (count < 1) {
            await connection.rollback();
            return res.status(409).json({ message: `No ${product.label} uses left. Buy another one in Vine Shop.` });
          }
          await connection.query(`UPDATE vine_game_special_items SET ${product.column} = ${product.column} - 1 WHERE user_id = ? AND ${product.column} > 0`, [userId]);
        }
        await connection.query('INSERT INTO vine_game_special_item_requests (user_id, request_id, item, action) VALUES (?, ?, ?, ?)', [userId, requestId, item, action]);
      }
      const updated = await walletFor(connection, userId);
      await connection.commit();
      return res.json({ ...updated, ...(action === 'use' ? { usedSpecialItem: item } : { purchasedSpecialItem: item }) });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine special item error:', error);
      return res.status(500).json({ message: 'Could not update this item. Please try again.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/survival-item', authenticate, async (req, res) => {
    const { action, item, requestId } = req.body || {};
    const catalog = {
      kayabwexin: { column: 'kayabwexin', label: 'Kayabwexin', originalPrice: 50000 },
      guardianAngel: { column: 'guardian_angel', label: 'Guardian Angel', originalPrice: 60000 },
      spessNuke: { column: 'spess_nuke', label: 'Spess Nuke', originalPrice: 80000 },
    };
    const product = catalog[item];
    const price = product ? newYearSalePrice(product.originalPrice) : 0;
    if (!product || !['buy', 'use'].includes(action) || typeof requestId !== 'string' || !/^[a-z0-9:_-]{1,64}$/i.test(requestId)) {
      return res.status(400).json({ message: 'Invalid SPESS Survival item request' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      const [progressRows] = await connection.query("SELECT game_state FROM vine_game_arcade_progress WHERE user_id = ? AND game = 'survival' FOR UPDATE", [userId]);
      let survivalLevel = 1;
      try { survivalLevel = Math.max(1, Math.min(5, Number(JSON.parse(progressRows[0]?.game_state || '{}')?.level || 1))); } catch { /* Treat malformed survival state as locked. */ }
      if (survivalLevel < 5) {
        await connection.rollback();
        return res.status(403).json({ message: 'Reach SPESS Survival Level 5 to unlock this item.' });
      }
      await connection.query('INSERT IGNORE INTO vine_game_survival_items (user_id) VALUES (?)', [userId]);
      const [previous] = await connection.query('SELECT item, action FROM vine_game_survival_item_requests WHERE user_id = ? AND request_id = ?', [userId, requestId]);
      if (previous.length && (previous[0].item !== item || previous[0].action !== action)) {
        await connection.rollback();
        return res.status(409).json({ message: 'This request was already used for another Survival item action.' });
      }
      if (!previous.length) {
        const wallet = await walletFor(connection, userId);
        const count = Number(wallet.survivalItems?.[item] || 0);
        if (action === 'buy') {
          if (wallet.balance < price) {
            await connection.rollback();
            return res.status(409).json({ message: `You need VC$${price.toLocaleString()} to buy ${product.label}.` });
          }
          await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
          await connection.query(`UPDATE vine_game_survival_items SET ${product.column} = ${product.column} + 1 WHERE user_id = ?`, [userId]);
        } else {
          if (count < 1) {
            await connection.rollback();
            return res.status(409).json({ message: `No ${product.label} collectibles left. Buy another one in Vine Shop.` });
          }
          await connection.query(`UPDATE vine_game_survival_items SET ${product.column} = ${product.column} - 1 WHERE user_id = ? AND ${product.column} > 0`, [userId]);
        }
        await connection.query('INSERT INTO vine_game_survival_item_requests (user_id, request_id, item, action) VALUES (?, ?, ?, ?)', [userId, requestId, item, action]);
      }
      const updated = await walletFor(connection, userId);
      await connection.commit();
      return res.json({ ...updated, ...(action === 'use' ? { usedSurvivalItem: item } : { purchasedSurvivalItem: item }) });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine Survival item error:', error);
      return res.status(500).json({ message: 'Could not update this SPESS Survival item.' });
    } finally { connection?.release(); }
  });

  router.post('/games/shop/cosmetics', authenticate, async (req, res) => {
    const { action, id } = req.body || {};
    const catalog = {
      'frame-neon': { slot: 'frame', originalPrice: 1200 }, 'frame-chrome': { slot: 'frame', originalPrice: 1800 },
      'name-glow': { slot: 'name', originalPrice: 1000 }, 'name-prism': { slot: 'name', originalPrice: 1600 },
      'trail-leaf': { slot: 'trail', originalPrice: 900 }, 'trail-neon': { slot: 'trail', originalPrice: 1400 },
    };
    const product = catalog[id];
    const price = product ? newYearSalePrice(product.originalPrice) : 0;
    if (!product || !['buy', 'equip', 'unequip'].includes(action)) return res.status(400).json({ message: 'Invalid cosmetic request' });
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection(); await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_shop (user_id) VALUES (?)', [userId]);
      await connection.query('SELECT user_id FROM vine_game_shop WHERE user_id = ? FOR UPDATE', [userId]);
      await connection.query('INSERT IGNORE INTO vine_game_cosmetics (user_id, owned, equipped) VALUES (?, ?, ?)', [userId, '[]', '{}']);
      const [rows] = await connection.query('SELECT owned, equipped FROM vine_game_cosmetics WHERE user_id = ? FOR UPDATE', [userId]);
      const owned = JSON.parse(rows[0]?.owned || '[]');
      const equipped = JSON.parse(rows[0]?.equipped || '{}');
      if (action === 'buy' && !owned.includes(id)) {
        const wallet = await walletFor(connection, userId);
        if (wallet.balance < price) { await connection.rollback(); return res.status(409).json({ message: `You need VC$${price.toLocaleString()} for this cosmetic.` }); }
        owned.push(id);
        await connection.query('UPDATE vine_game_shop SET spent = spent + ? WHERE user_id = ?', [price, userId]);
        equipped[product.slot] = id;
      } else if (action === 'equip') {
        if (!owned.includes(id)) { await connection.rollback(); return res.status(403).json({ message: 'Buy this cosmetic before equipping it.' }); }
        equipped[product.slot] = id;
      } else if (action === 'unequip') {
        if (equipped[product.slot] === id) equipped[product.slot] = '';
      }
      await connection.query('UPDATE vine_game_cosmetics SET owned = ?, equipped = ? WHERE user_id = ?', [JSON.stringify(owned), JSON.stringify(equipped), userId]);
      const updated = await walletFor(connection, userId);
      await connection.commit(); return res.json(updated);
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine cosmetic shop error:', error);
      return res.status(500).json({ message: 'Could not update that cosmetic.' });
    } finally { connection?.release(); }
  });

  router.post('/games/points', authenticate, async (req, res) => {
    const sessions = req.body?.sessions;
    if (!Array.isArray(sessions) || sessions.length < 1 || sessions.length > 100 ||
      sessions.some((session) => !session || typeof session !== 'object' || !/^[a-z0-9:_-]{1,64}$/i.test(String(session.id)) ||
        !['word', 'memory', 'runner', 'merge', 'scramble', 'warfare', 'garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'].includes(session.game) ||
        !Number.isSafeInteger(session.points) || session.points < 0 || session.points > 100000000)) {
      return res.status(400).json({ message: 'Invalid arcade points' });
    }
    let connection;
    try {
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      connection = await db.getConnection();
      await connection.beginTransaction();
      await connection.query('INSERT IGNORE INTO vine_game_progress (user_id) VALUES (?)', [userId]);
      // Serialize batches per account before locking individual game totals.
      const [totals] = await connection.query('SELECT game, points FROM vine_arcade_totals WHERE user_id = ? ORDER BY game FOR UPDATE', [userId]);
      const initialized = new Set(totals.map((entry) => entry.game));
      if (sessions.some((session) => !initialized.has(session.game))) {
        await connection.rollback();
        return res.status(409).json({ message: 'Load your game progress before saving points' });
      }
      let earned = 0;
      for (const session of sessions) {
        await connection.query('INSERT IGNORE INTO vine_arcade_sessions (user_id, session_id, game) VALUES (?, ?, ?)', [userId, session.id, session.game]);
        const [previous] = await connection.query('SELECT points FROM vine_arcade_sessions WHERE user_id = ? AND session_id = ? AND game = ? FOR UPDATE', [userId, session.id, session.game]);
        const delta = Math.max(0, session.points - Number(previous[0].points));
        earned += delta;
        await connection.query('UPDATE vine_arcade_totals SET points = points + ? WHERE user_id = ? AND game = ?', [delta, userId, session.game]);
        await connection.query('UPDATE vine_arcade_sessions SET points = GREATEST(points, ?) WHERE user_id = ? AND session_id = ? AND game = ?', [session.points, userId, session.id, session.game]);
      }
      await connection.commit();
      for (const session of sessions) {
        void onArcadeProgress?.({
          userId,
          game: session.game,
          score: Number.isSafeInteger(session.points) ? session.points : null,
        });
      }
      return res.json({ total: totals.reduce((sum, entry) => sum + Number(entry.points), 0) + earned });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vine arcade points error:', error);
      return res.status(500).json({ message: 'Could not save arcade points' });
    } finally {
      connection?.release();
    }
  });

  router.post('/games/progress', authenticate, async (req, res) => {
    try {
      const { game, day, guesses, won, level, score, board, garden, garden_style, slice_level, slice_points, survival_level } = req.body || {};
      await ensureGamesSchema();
      const userId = Number(req.user.id);
      await db.query('INSERT IGNORE INTO vine_game_progress (user_id) VALUES (?)', [userId]);
      if (game === 'word') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || day !== new Date().toISOString().slice(0, 10) || !Array.isArray(guesses) || guesses.length > 6 || guesses.some((guess) => !/^[A-Z]{5}$/.test(guess))) return res.status(400).json({ message: 'Invalid word game progress' });
        await db.query('UPDATE vine_game_progress SET word_wins = word_wins + IF(? AND (word_day <> ? OR COALESCE(word_guesses, \'\') NOT LIKE ?), 1, 0), word_day = ?, word_guesses = ? WHERE user_id = ?', [won === true && guesses.length > 0, day, `%"${guesses.at(-1) || ''}"%`, day, JSON.stringify(guesses), userId]);
      } else if (game === 'memory' && Number.isInteger(level) && level >= 1 && level <= 1000) {
        await db.query('UPDATE vine_game_progress SET memory_level = GREATEST(memory_level, ?) WHERE user_id = ?', [level, userId]);
      } else if (game === 'runner' && Number.isInteger(score) && score >= 0 && score <= 1000000) {
        await db.query('UPDATE vine_game_progress SET runner_best = GREATEST(runner_best, ?) WHERE user_id = ?', [score, userId]);
      } else if (game === 'merge' && Number.isInteger(score) && score >= 0 && score <= 10000000 && Array.isArray(board) && board.length === 16 && board.every((value) => Number.isInteger(value) && value >= 0 && value <= 1048576 && (value === 0 || (value >= 2 && (value & (value - 1)) === 0)))) {
        await db.query('INSERT INTO vine_game_extra_progress (user_id, merge_best, merge_state) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE merge_best = GREATEST(merge_best, VALUES(merge_best)), merge_state = VALUES(merge_state)', [userId, score, JSON.stringify({ board, score })]);
      } else if (game === 'scramble' && Number.isInteger(level) && level >= 1 && level <= 1000) {
        await db.query('INSERT INTO vine_game_extra_progress (user_id, scramble_level) VALUES (?, ?) ON DUPLICATE KEY UPDATE scramble_level = GREATEST(scramble_level, VALUES(scramble_level))', [userId, level]);
      } else if (game === 'warfare' && Number.isInteger(level) && level >= 1 && level <= 50) {
        await db.query('INSERT INTO vine_game_warfare_progress (user_id, levels_cleared) VALUES (?, ?) ON DUPLICATE KEY UPDATE levels_cleared = GREATEST(levels_cleared, VALUES(levels_cleared))', [userId, level]);
      } else if (game === 'slice' && (slice_level !== undefined || slice_points !== undefined)) {
        if (!Number.isInteger(score) || score < 0 || score > 1000000 || !Number.isInteger(slice_level) || slice_level < 2 || slice_level > 1000 || !Number.isInteger(slice_points) || slice_points < 0 || slice_points > 100000000) return res.status(400).json({ message: 'Invalid Fruit Slice progress' });
        const sliceState = JSON.stringify({ level: slice_level, points: slice_points });
        await db.query(`INSERT INTO vine_game_arcade_progress (user_id, game, best_score, game_state) VALUES (?, 'slice', ?, ?)
          ON DUPLICATE KEY UPDATE best_score = GREATEST(best_score, VALUES(best_score)),
            game_state = IF(COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(game_state, '$.level')) AS UNSIGNED), 1) < ?, VALUES(game_state), game_state)`, [userId, score, sliceState, slice_level]);
      } else if (game === 'survival') {
        if (!Number.isInteger(score) || score < 0 || score > 1000000 || !Number.isInteger(survival_level) || survival_level < 1 || survival_level > 5) return res.status(400).json({ message: 'Invalid SPESS Survival progress' });
        const survivalState = JSON.stringify({ level: survival_level });
        await db.query(`INSERT INTO vine_game_arcade_progress (user_id, game, best_score, game_state) VALUES (?, 'survival', ?, ?)
          ON DUPLICATE KEY UPDATE best_score = GREATEST(best_score, VALUES(best_score)),
            game_state = IF(COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(game_state, '$.level')) AS UNSIGNED), 1) < ?, VALUES(game_state), game_state)`, [userId, score, survivalState, survival_level]);
      } else if (['garden', 'slice', 'stack', 'hoops', 'blocks'].includes(game) && Number.isInteger(score) && score >= 0 && score <= 1000000 && (game !== 'garden' || (Array.isArray(garden) && garden.length === 9 && garden.every((plot) => Number.isInteger(plot) && plot >= 0 && plot <= 3) && Number.isInteger(garden_style) && garden_style >= 0 && garden_style <= 3 && score >= [0, 30, 80, 150][garden_style]))) {
        await db.query("INSERT INTO vine_game_arcade_progress (user_id, game, best_score, game_state) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE best_score = GREATEST(best_score, VALUES(best_score)), game_state = IF(VALUES(game) = 'slice', game_state, VALUES(game_state))", [userId, game, score, game === 'garden' ? JSON.stringify({ plots: garden, points: score, style: garden_style }) : null]);
      } else return res.status(400).json({ message: 'Invalid game progress' });
      // Older clients still report snapshots through this endpoint.
      if (req.body.points_tracked !== true) {
        let historicalScore = score;
        if (game === 'word') {
          const [saved] = await db.query('SELECT word_wins FROM vine_game_progress WHERE user_id = ?', [userId]);
          historicalScore = Number(saved[0]?.word_wins || 0);
        } else if (game === 'memory' || game === 'scramble') historicalScore = Math.max(0, level - 1);
        else if (game === 'warfare') historicalScore = level;
        else if (game === 'slice' && slice_points !== undefined) historicalScore = slice_points;
        else if (game === 'survival') historicalScore = score;
        await db.query('INSERT INTO vine_arcade_totals (user_id, game, points) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE points = GREATEST(points, VALUES(points))', [userId, game, historicalScore]);
      }
      void onArcadeProgress?.({
        userId,
        game,
        score: Number.isSafeInteger(score) ? score : null,
        level: Number.isSafeInteger(level)
          ? level
          : game === 'slice' && Number.isSafeInteger(slice_level)
          ? slice_level
          : game === 'survival' && Number.isSafeInteger(survival_level)
          ? survival_level
          : null,
      });
      return res.json({ success: true });
    } catch (error) { console.error('Vine games save error:', error); return res.status(500).json({ message: 'Could not save game progress' }); }
  });
  let schemaReady = false;
  let schemaPromise = null;

  const ensureDelightSchema = async () => {
    if (schemaReady) return;
    if (schemaPromise) return schemaPromise;
    schemaPromise = (async () => {
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_profile_guestbook (
          id INT AUTO_INCREMENT PRIMARY KEY,
          profile_user_id INT NOT NULL,
          author_id INT NOT NULL,
          message VARCHAR(180) NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'pending',
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          approved_at DATETIME NULL,
          INDEX idx_vine_guestbook_profile_status_time (profile_user_id, status, created_at),
          INDEX idx_vine_guestbook_author_profile_time (author_id, profile_user_id, created_at)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_community_quests (
          id INT AUTO_INCREMENT PRIMARY KEY,
          community_id INT NOT NULL,
          created_by INT NOT NULL,
          title VARCHAR(120) NOT NULL,
          emoji VARCHAR(16) NOT NULL DEFAULT '🏆',
          target_count INT NOT NULL DEFAULT 10,
          ends_at DATETIME NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'active',
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_vine_quests_community_status_end (community_id, status, ends_at)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_community_quest_checkins (
          id INT AUTO_INCREMENT PRIMARY KEY,
          quest_id INT NOT NULL,
          user_id INT NOT NULL,
          checkin_date DATE NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_vine_quest_user_day (quest_id, user_id, checkin_date),
          INDEX idx_vine_quest_checkins_quest_time (quest_id, created_at)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_weekly_rewind_shares (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          week_key DATE NOT NULL,
          post_id INT NOT NULL,
          image_url TEXT NOT NULL,
          stats_json LONGTEXT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_vine_weekly_rewind_user_week (user_id, week_key),
          INDEX idx_vine_weekly_rewind_post (post_id)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_monthly_rewind_shares (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          period_key VARCHAR(16) NOT NULL,
          post_id INT NOT NULL,
          image_url TEXT NOT NULL,
          stats_json LONGTEXT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_vine_monthly_rewind_user_period (user_id, period_key),
          INDEX idx_vine_monthly_rewind_post (post_id)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_yearly_rewind_shares (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          period_key VARCHAR(16) NOT NULL,
          post_id INT NOT NULL,
          image_url TEXT NOT NULL,
          stats_json LONGTEXT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_vine_yearly_rewind_user_period (user_id, period_key),
          INDEX idx_vine_yearly_rewind_post (post_id)
        )
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS vine_anniversary_shares (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          anniversary_year VARCHAR(8) NOT NULL,
          post_id INT NOT NULL,
          image_url TEXT NOT NULL,
          stats_json LONGTEXT NULL,
          years_on_vine INT NOT NULL DEFAULT 1,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_vine_anniversary_user_year (user_id, anniversary_year),
          INDEX idx_vine_anniversary_post (post_id)
        )
      `);
      const [anniversaryStatsColumn] = await db.query(
        "SHOW COLUMNS FROM vine_anniversary_shares LIKE 'stats_json'"
      );
      if (!anniversaryStatsColumn.length) {
        await db.query("ALTER TABLE vine_anniversary_shares ADD COLUMN stats_json LONGTEXT NULL AFTER image_url");
      }
      schemaReady = true;
    })().finally(() => {
      schemaPromise = null;
    });
    return schemaPromise;
  };

  const findUser = async (username) => {
    const [[user]] = await db.query(
      "SELECT id, username, display_name, avatar_url, created_at, is_private FROM vine_users WHERE LOWER(username) = LOWER(?) LIMIT 1",
      [String(username || "").trim()]
    );
    return user || null;
  };

  const hasBlockConflict = async (firstId, secondId) =>
    (await isUserBlocked(firstId, secondId)) || (await isUserBlocked(secondId, firstId));

  const canViewPrivateProfile = async (viewerId, profileUser) => {
    const safeViewerId = Number(viewerId || 0);
    if (!Number(profileUser?.is_private) || safeViewerId === Number(profileUser?.id)) return true;
    if (!safeViewerId) return false;
    const [[following]] = await db.query(
      "SELECT 1 FROM vine_follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
      [safeViewerId, Number(profileUser.id)]
    );
    return Boolean(following);
  };

  const REWIND_CONFIGS = Object.freeze({
    weekly: {
      title: "Weekly Rewind",
      eyebrow: "YOUR WEEK IN BLOOM",
      periodLabel: "WEEKLY",
      emoji: "🎞️",
      topicTag: "weeklyrewind",
      notificationType: "weekly_rewind_shared",
      shareTable: "vine_weekly_rewind_shares",
      periodColumn: "week_key",
      folder: "weekly-rewinds",
    },
    monthly: {
      title: "Monthly Rewind",
      eyebrow: "YOUR MONTH IN BLOOM",
      periodLabel: "MONTHLY",
      emoji: "🌙",
      topicTag: "monthlyrewind",
      notificationType: "monthly_rewind_shared",
      shareTable: "vine_monthly_rewind_shares",
      periodColumn: "period_key",
      folder: "monthly-rewinds",
    },
    yearly: {
      title: "End-of-Year Rewind",
      eyebrow: "YOUR YEAR IN BLOOM",
      periodLabel: "YEARLY",
      emoji: "✨",
      topicTag: "yearlyrewind",
      notificationType: "yearly_rewind_shared",
      shareTable: "vine_yearly_rewind_shares",
      periodColumn: "period_key",
      folder: "yearly-rewinds",
    },
    anniversary: {
      title: "Anniversary",
      eyebrow: "ANOTHER YEAR IN BLOOM",
      periodLabel: "VINE ANNIVERSARY",
      emoji: "🎉",
      topicTag: "anniversary",
      notificationType: "anniversary_shared",
      shareTable: "vine_anniversary_shares",
      periodColumn: "anniversary_year",
      folder: "anniversaries",
    },
  });
  const REWIND_TYPES = Object.keys(REWIND_CONFIGS);
  const SYSTEM_REWIND_TAGS_SQL = "('weeklyrewind', 'monthlyrewind', 'yearlyrewind', 'anniversary')";

  const getRewindDefinition = (type, now = new Date(), joinedAt = null) => {
    const safeType = REWIND_CONFIGS[type] ? type : "weekly";
    const period = safeType === "weekly"
      ? getWeeklyRewindPeriod(now)
      : safeType === "monthly"
      ? getMonthlyRewindPeriod(now)
      : safeType === "yearly"
      ? getYearlyRewindPeriod(now)
      : getAnniversaryPeriod(joinedAt, now);
    const normalizedPeriod = safeType === "anniversary"
      ? {
        ...period,
        start: period.joinedDate,
        end: period.anniversaryDate,
      }
      : period;
    return { ...REWIND_CONFIGS[safeType], ...normalizedPeriod, type: safeType };
  };

  const buildRewind = async (user, type, now = new Date()) => {
    const definition = getRewindDefinition(type, now, user.created_at);
    const base = {
      username: user.username,
      display_name: user.display_name,
      rewind_type: definition.type,
      title: definition.title,
      emoji: definition.emoji,
      available: Boolean(definition.available),
      eyebrow: definition.eyebrow,
      period_label: definition.periodLabel,
      period_key: definition.periodKey,
      week_key: definition.type === "weekly" ? definition.periodKey : undefined,
      starts_at: definition.start?.toISOString() || null,
      ends_at: definition.end?.toISOString() || null,
      shared_post_id: null,
      shared_image_url: null,
    };
    if (!definition.available) return { ...base, stats: null };

    const userId = Number(user.id);
    if (definition.type === "anniversary") {
      const [posts, communities, followers, sharedRows] = await Promise.all([
        db.query(`
          SELECT COUNT(*) AS total
          FROM vine_posts
          WHERE user_id = ? AND COALESCE(topic_tag, '') NOT IN ${SYSTEM_REWIND_TAGS_SQL}
        `, [userId]),
        db.query("SELECT COUNT(*) AS total FROM vine_community_members WHERE user_id = ?", [userId]),
        db.query("SELECT COUNT(*) AS total FROM vine_follows WHERE following_id = ?", [userId]),
        db.query(`
          SELECT rewind.post_id, rewind.image_url
          FROM ${definition.shareTable} rewind
          JOIN vine_posts post ON post.id = rewind.post_id
          WHERE rewind.user_id = ? AND rewind.${definition.periodColumn} = ?
          LIMIT 1
        `, [userId, definition.periodKey]),
      ]);
      const joinedDate = definition.joinedDate;
      const shared = sharedRows[0]?.[0] || null;
      const daysOnVine = joinedDate
        ? Math.max(0, Math.floor((new Date(now).getTime() - joinedDate.getTime()) / 86400000))
        : 0;
      return {
        ...base,
        joined_at: joinedDate?.toISOString() || null,
        anniversary_date: definition.anniversaryDate?.toISOString() || null,
        shared_post_id: shared?.post_id ? Number(shared.post_id) : null,
        shared_image_url: shared?.image_url || null,
        range_label: joinedDate
          ? `Joined ${joinedDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · Celebrating year ${definition.years}`
          : "Celebrating another year on Vine",
        stats: {
          years_on_vine: Number(definition.years || 0),
          joined_year: joinedDate?.getFullYear() || 0,
          posts: Number(posts[0]?.[0]?.total || 0),
          communities: Number(communities[0]?.[0]?.total || 0),
          followers: Number(followers[0]?.[0]?.total || 0),
          days_on_vine: daysOnVine,
        },
        stat_rows: [
          [Number(definition.years || 0), "YEAR ON VINE", "01"],
          [joinedDate?.getFullYear() || 0, "JOINED", "02"],
          [Number(posts[0]?.[0]?.total || 0), "POSTS", "03"],
          [Number(communities[0]?.[0]?.total || 0), "COMMUNITIES", "04"],
          [Number(followers[0]?.[0]?.total || 0), "FOLLOWERS", "05"],
          [daysOnVine, "DAYS GROWING", "06"],
        ],
      };
    }

    const startAt = definition.start;
    const endAt = definition.end;
    const [posts, comments, likesReceived, messages, submissions, activeDays, sharedRows] = await Promise.all([
      db.query(`
        SELECT COUNT(*) AS total
        FROM vine_posts
        WHERE user_id = ? AND created_at >= ? AND created_at <= ?
          AND COALESCE(topic_tag, '') NOT IN ${SYSTEM_REWIND_TAGS_SQL}
      `, [userId, startAt, endAt]),
      db.query("SELECT COUNT(*) AS total FROM vine_comments WHERE user_id = ? AND created_at >= ? AND created_at <= ?", [userId, startAt, endAt]),
      db.query(`
        SELECT COUNT(*) AS total
        FROM vine_likes like_row
        JOIN vine_posts post ON post.id = like_row.post_id
        WHERE post.user_id = ?
          AND like_row.user_id != ?
          AND like_row.created_at >= ? AND like_row.created_at <= ?
          AND COALESCE(post.topic_tag, '') NOT IN ${SYSTEM_REWIND_TAGS_SQL}
      `, [userId, userId, startAt, endAt]),
      db.query(`
        SELECT COUNT(*) AS total
        FROM vine_messages
        WHERE sender_id = ?
          AND COALESCE(message_type, 'text') != 'system'
          AND created_at >= ? AND created_at <= ?
      `, [userId, startAt, endAt]),
      db.query("SELECT COUNT(*) AS total FROM vine_community_submissions WHERE user_id = ? AND submitted_at >= ? AND submitted_at <= ?", [userId, startAt, endAt]),
      db.query(`
        SELECT COUNT(DISTINCT activity_day) AS total
        FROM (
          SELECT DATE(created_at) AS activity_day
          FROM vine_posts
          WHERE user_id = ? AND created_at >= ? AND created_at <= ?
            AND COALESCE(topic_tag, '') NOT IN ${SYSTEM_REWIND_TAGS_SQL}
          UNION ALL
          SELECT DATE(created_at) FROM vine_comments WHERE user_id = ? AND created_at >= ? AND created_at <= ?
          UNION ALL
          SELECT DATE(created_at) FROM vine_messages
          WHERE sender_id = ? AND COALESCE(message_type, 'text') != 'system' AND created_at >= ? AND created_at <= ?
          UNION ALL
          SELECT DATE(submitted_at) FROM vine_community_submissions WHERE user_id = ? AND submitted_at >= ? AND submitted_at <= ?
        ) rewind_activity
      `, [userId, startAt, endAt, userId, startAt, endAt, userId, startAt, endAt, userId, startAt, endAt]),
      db.query(`
        SELECT rewind.post_id, rewind.image_url
        FROM ${definition.shareTable} rewind
        JOIN vine_posts post ON post.id = rewind.post_id
        WHERE rewind.user_id = ? AND rewind.${definition.periodColumn} = ?
        LIMIT 1
      `, [userId, definition.periodKey]),
    ]);

    const shared = sharedRows[0]?.[0] || null;
    return {
      ...base,
      shared_post_id: shared?.post_id ? Number(shared.post_id) : null,
      shared_image_url: shared?.image_url || null,
      stats: {
        posts: Number(posts[0]?.[0]?.total || 0),
        comments: Number(comments[0]?.[0]?.total || 0),
        likes_received: Number(likesReceived[0]?.[0]?.total || 0),
        messages: Number(messages[0]?.[0]?.total || 0),
        assignments: Number(submissions[0]?.[0]?.total || 0),
        active_days: Number(activeDays[0]?.[0]?.total || 0),
      },
    };
  };

  const loadAvatarDataUri = async (avatarUrl) => {
    const value = String(avatarUrl || "").trim();
    if (!value) return "";

    let avatarBuffer;
    if (/^https:\/\//i.test(value)) {
      const response = await fetch(value, { signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error(`Avatar download failed (${response.status})`);
      const declaredLength = Number(response.headers.get("content-length") || 0);
      if (declaredLength > 8 * 1024 * 1024) throw new Error("Avatar file is too large");
      avatarBuffer = Buffer.from(await response.arrayBuffer());
      if (avatarBuffer.length > 8 * 1024 * 1024) throw new Error("Avatar file is too large");
    } else if (value.startsWith("/uploads/")) {
      const relativePath = decodeURIComponent(value.slice("/uploads/".length));
      const resolvedPath = path.resolve(BACKEND_UPLOADS_DIR, relativePath);
      if (!resolvedPath.startsWith(`${BACKEND_UPLOADS_DIR}${path.sep}`)) {
        throw new Error("Invalid avatar path");
      }
      avatarBuffer = await readFile(resolvedPath);
    } else {
      return "";
    }

    const jpeg = await sharp(avatarBuffer)
      .resize(320, 320, { fit: "cover", position: "attention" })
      .jpeg({ quality: 88 })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  };

  const publishRewind = async (type, req, res) => {
    const config = REWIND_CONFIGS[type];
    let imageUrl = null;
    let connection = null;
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      const user = await findUser(req.params.username);
      if (!user) return res.status(404).json({ message: "User not found" });
      const userId = Number(user.id);
      if (userId !== Number(req.user.id)) {
        return res.status(403).json({ message: `You can only share your own ${config.title}` });
      }
      const definition = getRewindDefinition(type, new Date(), user.created_at);
      if (!definition.available) {
        return res.status(403).json({ message: `${config.title} sharing opens during its Vine sharing window` });
      }

      await db.query(`
        DELETE rewind
        FROM ${config.shareTable} rewind
        LEFT JOIN vine_posts post ON post.id = rewind.post_id
        WHERE rewind.user_id = ? AND rewind.${config.periodColumn} = ? AND post.id IS NULL
      `, [userId, definition.periodKey]);

      const rewind = await buildRewind(user, type);
      if (rewind.shared_post_id) {
        return res.json({
          success: true,
          rewind_type: type,
          already_shared: true,
          post_id: rewind.shared_post_id,
          image_url: rewind.shared_image_url,
        });
      }

      let avatarDataUri = "";
      try {
        avatarDataUri = await loadAvatarDataUri(user.avatar_url);
      } catch (avatarError) {
        console.warn(`${config.title} avatar fallback:`, avatarError?.message || avatarError);
      }

      const sharedAt = new Date();
      const svg = renderRewindCardSvg({
        rewindType: type,
        title: config.title,
        eyebrow: config.eyebrow,
        periodLabel: config.periodLabel,
        periodKey: definition.periodKey,
        rangeLabel: rewind.range_label,
        statRows: rewind.stat_rows,
        displayName: user.display_name,
        username: user.username,
        avatarDataUri,
        stats: rewind.stats,
        start: rewind.starts_at,
        end: rewind.ends_at,
        sharedAt,
      });
      const imageBuffer = await sharp(Buffer.from(svg))
        .png({ compressionLevel: 9, quality: 95 })
        .toBuffer();
      const uploaded = await uploadBufferToCloudinary(imageBuffer, {
        folder: `vine/${config.folder}`,
        resource_type: "image",
        format: "png",
        content_type: "image/png",
      });
      imageUrl = uploaded?.secure_url || uploaded?.url || null;
      if (!imageUrl) throw new Error(`${config.title} image upload did not return a URL`);

      connection = await db.getConnection();
      await connection.beginTransaction();
      const postCopy = `${user.display_name || user.username} shared a Vine ${config.title} ${config.emoji}`;
      const [createdPost] = await connection.query(`
        INSERT INTO vine_posts (user_id, content, image_url, topic_tag)
        VALUES (?, ?, ?, ?)
      `, [userId, postCopy, JSON.stringify([imageUrl]), config.topicTag]);
      const postId = Number(createdPost.insertId);
      await connection.query(`
        INSERT INTO ${config.shareTable} (user_id, ${config.periodColumn}, post_id, image_url, stats_json)
        VALUES (?, ?, ?, ?, ?)
      `, [userId, definition.periodKey, postId, imageUrl, JSON.stringify(rewind.stats)]);
      await connection.commit();
      connection.release();
      connection = null;
      const sharedImageUrl = imageUrl;
      imageUrl = null;

      const notifyFollowers = async () => {
        const [followers] = await db.query(`
          SELECT follow_row.follower_id
          FROM vine_follows follow_row
          WHERE follow_row.following_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM vine_mutes mute_row
              WHERE mute_row.muter_id = follow_row.follower_id AND mute_row.muted_id = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM vine_blocks block_row
              WHERE (block_row.blocker_id = follow_row.follower_id AND block_row.blocked_id = ?)
                 OR (block_row.blocker_id = ? AND block_row.blocked_id = follow_row.follower_id)
            )
        `, [userId, userId, userId, userId]);
        await notifyUsersBulk({
          userIds: followers.map((follower) => follower.follower_id),
          actorId: userId,
          type: config.notificationType,
          postId,
          meta: {
            post_id: postId,
            period_key: definition.periodKey,
            rewind_type: type,
            ...(type === "anniversary" ? { years_on_vine: rewind.stats?.years_on_vine || 1 } : {}),
          },
        });
      };
      void notifyFollowers().catch((notificationError) => {
        console.warn(`${config.title} follower notification error:`, notificationError?.message || notificationError);
      });
      clearVineReadCache();
      emitVineFeedUpdated({ type: "post_created", postId, communityId: null, authorId: userId });
      return res.status(201).json({ success: true, rewind_type: type, already_shared: false, post_id: postId, image_url: sharedImageUrl });
    } catch (err) {
      if (connection) {
        await connection.rollback().catch(() => {});
        connection.release();
      }
      if (imageUrl) await deleteCloudinaryByUrl(imageUrl).catch(() => {});

      if (err?.code === "ER_DUP_ENTRY") {
        try {
          const user = await findUser(req.params.username);
          const rewind = user ? await buildRewind(user, type) : null;
          if (rewind?.shared_post_id) {
            return res.json({
              success: true,
              rewind_type: type,
              already_shared: true,
              post_id: rewind.shared_post_id,
              image_url: rewind.shared_image_url,
            });
          }
        } catch {
          // Fall through to the standard error response.
        }
      }
      console.error(`${config.title} share error:`, err);
      return res.status(500).json({ message: `Failed to share your ${config.title}` });
    }
  };

  for (const rewindType of REWIND_TYPES) {
    const readAuth = rewindType === "anniversary" ? authOptional : authenticate;
    router.get(`/users/:username/${rewindType}-rewind`, readAuth, async (req, res) => {
      const config = REWIND_CONFIGS[rewindType];
      try {
        await ensureCommunitySchema();
        await ensureDelightSchema();
        const user = await findUser(req.params.username);
        if (!user) return res.status(404).json({ message: "User not found" });
        if (rewindType !== "anniversary" && Number(user.id) !== Number(req.user?.id)) {
          return res.status(403).json({ message: `Your ${config.title} is private to you` });
        }
        if (rewindType === "anniversary" && !(await canViewPrivateProfile(Number(req.user?.id || 0), user))) {
          return res.json({
            username: user.username,
            display_name: user.display_name,
            rewind_type: rewindType,
            title: config.title,
            emoji: config.emoji,
            available: false,
            stats: null,
          });
        }
        return res.json(await buildRewind(user, rewindType));
      } catch (err) {
        console.error(`${config.title} error:`, err);
        return res.status(500).json({ message: `Failed to build your ${config.title}` });
      }
    });
    router.post(`/users/:username/${rewindType}-rewind/share`, authenticate, (req, res) => publishRewind(rewindType, req, res));
  }

  router.get("/users/:username/friendship-charms", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      await ensurePokeSchema();
      const viewerId = Number(req.user.id);
      const target = await findUser(req.params.username);
      if (!target) return res.status(404).json({ message: "User not found" });
      const targetId = Number(target.id);
      if (viewerId === targetId) return res.json({ charms: [] });
      if (await hasBlockConflict(viewerId, targetId)) return res.status(403).json({ message: "Not available" });
      if (!(await canViewPrivateProfile(viewerId, target))) return res.status(403).json({ message: "This profile is private" });

      const [followRows, communityRows, pokeRows, messageRows] = await Promise.all([
        db.query(`
          SELECT COUNT(DISTINCT CONCAT(follower_id, ':', following_id)) AS total
          FROM vine_follows
          WHERE (follower_id = ? AND following_id = ?)
             OR (follower_id = ? AND following_id = ?)
        `, [viewerId, targetId, targetId, viewerId]),
        db.query(`
          SELECT COUNT(*) AS total
          FROM vine_community_members mine
          JOIN vine_community_members theirs ON theirs.community_id = mine.community_id
          WHERE mine.user_id = ? AND theirs.user_id = ?
        `, [viewerId, targetId]),
        db.query(`
          SELECT COUNT(*) AS total
          FROM vine_pokes
          WHERE user_low_id = LEAST(?, ?)
            AND user_high_id = GREATEST(?, ?)
        `, [viewerId, targetId, viewerId, targetId]),
        db.query(`
          SELECT COUNT(*) AS total
          FROM vine_messages message
          JOIN vine_conversations conversation ON conversation.id = message.conversation_id
          WHERE COALESCE(conversation.conversation_type, 'direct') = 'direct'
            AND ((conversation.user1_id = ? AND conversation.user2_id = ?)
              OR (conversation.user1_id = ? AND conversation.user2_id = ?))
            AND COALESCE(message.message_type, 'text') != 'system'
        `, [viewerId, targetId, targetId, viewerId]),
      ]);
      const charms = resolveFriendshipCharms({
        mutualFollow: Number(followRows[0]?.[0]?.total || 0) >= 2,
        sharedCommunityCount: communityRows[0]?.[0]?.total,
        pokeCount: pokeRows[0]?.[0]?.total,
        directMessageCount: messageRows[0]?.[0]?.total,
      });
      res.json({ charms });
    } catch (err) {
      console.error("Friendship charms error:", err);
      res.status(500).json({ message: "Failed to load friendship charms" });
    }
  });

  router.get("/users/:username/guestbook", authOptional, async (req, res) => {
    try {
      await ensureDelightSchema();
      const profileUser = await findUser(req.params.username);
      if (!profileUser) return res.status(404).json({ message: "User not found" });
      const viewerId = Number(req.user?.id || 0);
      const isOwner = viewerId === Number(profileUser.id);
      if (viewerId && await hasBlockConflict(viewerId, Number(profileUser.id))) {
        return res.json({ entries: [], can_sign: false, is_owner: isOwner });
      }
      if (!(await canViewPrivateProfile(viewerId, profileUser))) {
        return res.json({ entries: [], can_sign: false, is_owner: isOwner });
      }
      const [entries] = await db.query(`
        SELECT
          entry.id,
          entry.message,
          entry.status,
          entry.created_at,
          entry.author_id,
          author.username,
          author.display_name,
          author.avatar_url,
          author.is_verified
        FROM vine_profile_guestbook entry
        JOIN vine_users author ON author.id = entry.author_id
        WHERE entry.profile_user_id = ?
          AND ${isOwner ? "entry.status IN ('pending', 'approved')" : "entry.status = 'approved'"}
        ORDER BY (entry.status = 'pending') DESC, entry.created_at DESC
        LIMIT 40
      `, [profileUser.id]);
      let canSign = Boolean(viewerId && !isOwner);
      if (canSign) {
        const [[recentEntry]] = await db.query(`
          SELECT id
          FROM vine_profile_guestbook
          WHERE author_id = ? AND profile_user_id = ?
            AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
          LIMIT 1
        `, [viewerId, profileUser.id]);
        canSign = !recentEntry;
      }
      res.json({
        entries,
        can_sign: canSign,
        is_owner: isOwner,
      });
    } catch (err) {
      console.error("Guestbook load error:", err);
      res.status(500).json({ message: "Failed to load guestbook" });
    }
  });

  router.post("/users/:username/guestbook", authenticate, async (req, res) => {
    try {
      await ensureDelightSchema();
      const authorId = Number(req.user.id);
      const profileUser = await findUser(req.params.username);
      if (!profileUser) return res.status(404).json({ message: "User not found" });
      const profileUserId = Number(profileUser.id);
      if (authorId === profileUserId) return res.status(400).json({ message: "You cannot sign your own guestbook" });
      if (await hasBlockConflict(authorId, profileUserId)) return res.status(403).json({ message: "Not available" });
      if (!(await canViewPrivateProfile(authorId, profileUser))) return res.status(403).json({ message: "This profile is private" });
      const message = String(req.body?.message || "").trim().replace(/\s+/g, " ");
      if (!message) return res.status(400).json({ message: "Write a little note first" });
      if (message.length > GUESTBOOK_MESSAGE_LIMIT) return res.status(400).json({ message: `Keep your note under ${GUESTBOOK_MESSAGE_LIMIT} characters` });
      const [[recent]] = await db.query(`
        SELECT id
        FROM vine_profile_guestbook
        WHERE author_id = ? AND profile_user_id = ?
          AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
        LIMIT 1
      `, [authorId, profileUserId]);
      if (recent) return res.status(429).json({ message: "You can leave another note here next week" });
      const [created] = await db.query(`
        INSERT INTO vine_profile_guestbook (profile_user_id, author_id, message, status)
        VALUES (?, ?, ?, 'pending')
      `, [profileUserId, authorId, message]);
      await notifyUser({
        userId: profileUserId,
        actorId: authorId,
        type: "guestbook_entry",
        meta: { profile_username: profileUser.username },
      });
      res.status(201).json({ id: Number(created.insertId), status: "pending", message: "Your note is waiting for approval" });
    } catch (err) {
      console.error("Guestbook sign error:", err);
      res.status(500).json({ message: "Failed to leave your note" });
    }
  });

  router.patch("/guestbook/:entryId/approve", authenticate, async (req, res) => {
    try {
      await ensureDelightSchema();
      const entryId = Number(req.params.entryId);
      const [result] = await db.query(`
        UPDATE vine_profile_guestbook
        SET status = 'approved', approved_at = NOW()
        WHERE id = ? AND profile_user_id = ? AND status = 'pending'
      `, [entryId, Number(req.user.id)]);
      if (!result.affectedRows) return res.status(404).json({ message: "Pending note not found" });
      res.json({ success: true });
    } catch (err) {
      console.error("Guestbook approve error:", err);
      res.status(500).json({ message: "Failed to approve note" });
    }
  });

  router.delete("/guestbook/:entryId", authenticate, async (req, res) => {
    try {
      await ensureDelightSchema();
      const [result] = await db.query(`
        DELETE FROM vine_profile_guestbook
        WHERE id = ? AND (profile_user_id = ? OR author_id = ?)
        LIMIT 1
      `, [Number(req.params.entryId), Number(req.user.id), Number(req.user.id)]);
      if (!result.affectedRows) return res.status(404).json({ message: "Guestbook note not found" });
      res.json({ success: true });
    } catch (err) {
      console.error("Guestbook delete error:", err);
      res.status(500).json({ message: "Failed to remove note" });
    }
  });

  const loadQuestRows = async (communityId, userId) => {
    const [rows] = await db.query(`
      SELECT
        quest.id,
        quest.title,
        quest.emoji,
        quest.target_count,
        quest.ends_at,
        quest.status,
        quest.created_at,
        quest.created_by,
        creator.username AS creator_username,
        creator.display_name AS creator_display_name,
        COUNT(checkin.id) AS progress_count,
        MAX(CASE WHEN checkin.user_id = ? AND checkin.checkin_date = CURDATE() THEN 1 ELSE 0 END) AS viewer_checked_today
      FROM vine_community_quests quest
      JOIN vine_users creator ON creator.id = quest.created_by
      LEFT JOIN vine_community_quest_checkins checkin ON checkin.quest_id = quest.id
      WHERE quest.community_id = ?
      GROUP BY quest.id, quest.title, quest.emoji, quest.target_count, quest.ends_at, quest.status,
        quest.created_at, quest.created_by, creator.username, creator.display_name
      ORDER BY (quest.status = 'active' AND quest.ends_at >= NOW()) DESC, quest.created_at DESC
      LIMIT 30
    `, [userId, communityId]);
    return rows.map((row) => ({
      ...row,
      ...getQuestProgress(row.progress_count, row.target_count),
      viewer_checked_today: Number(row.viewer_checked_today || 0) === 1,
      expired: Boolean(parseDate(row.ends_at) && parseDate(row.ends_at) < new Date()),
    }));
  };

  router.get("/communities/:id/quests", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      const communityId = Number(req.params.id);
      const role = await getCommunityRole(communityId, Number(req.user.id));
      if (!role) return res.status(403).json({ message: "Join this community first" });
      res.json({ quests: await loadQuestRows(communityId, Number(req.user.id)), viewer_role: role });
    } catch (err) {
      console.error("Community quests load error:", err);
      res.status(500).json({ message: "Failed to load community quests" });
    }
  });

  router.get("/communities/:id/quests/leaderboard", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema(); await ensureDelightSchema();
      const communityId = Number(req.params.id);
      if (!(await getCommunityRole(communityId, Number(req.user.id)))) return res.status(403).json([]);
      const [rows] = await db.query(`
        SELECT u.id, u.username, u.display_name, u.avatar_url,
               COUNT(qc.id) AS contributions,
               COUNT(DISTINCT CASE WHEN q.status = 'completed' THEN qc.quest_id END) AS quests_won
        FROM vine_community_quest_checkins qc
        JOIN vine_community_quests q ON q.id = qc.quest_id AND q.community_id = ?
        JOIN vine_users u ON u.id = qc.user_id
        GROUP BY u.id, u.username, u.display_name, u.avatar_url
        ORDER BY quests_won DESC, contributions DESC, u.username ASC LIMIT 10`, [communityId]);
      res.json(rows.map((row, index) => {
        const contributions = Number(row.contributions || 0);
        const level = Math.max(1, Math.floor(contributions / 5) + 1);
        return {
          ...row,
          rank: index + 1,
          contributions,
          quests_won: Number(row.quests_won || 0),
          community_level: level,
          level_progress: contributions % 5,
          level_target: 5,
        };
      }));
    } catch (err) { console.error("Community quest leaderboard error:", err); res.status(500).json([]); }
  });

  router.post("/communities/:id/quests", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      const communityId = Number(req.params.id);
      const userId = Number(req.user.id);
      const role = await getCommunityRole(communityId, userId);
      if (!isCommunityModOrOwner(role)) return res.status(403).json({ message: "Only community admins can create quests" });
      const title = String(req.body?.title || "").trim().replace(/\s+/g, " ");
      const emoji = QUEST_EMOJIS.includes(String(req.body?.emoji || "")) ? String(req.body.emoji) : "🏆";
      const requestedTarget = Number(req.body?.target_count);
      const targetCount = Math.min(500, Math.max(2, Number.isFinite(requestedTarget) ? Math.round(requestedTarget) : 10));
      const endsAt = parseDate(req.body?.ends_at);
      if (!title || title.length > QUEST_TITLE_LIMIT) return res.status(400).json({ message: `Quest title must be 1-${QUEST_TITLE_LIMIT} characters` });
      if (!endsAt || endsAt <= new Date()) return res.status(400).json({ message: "Choose a future deadline" });
      const [created] = await db.query(`
        INSERT INTO vine_community_quests (community_id, created_by, title, emoji, target_count, ends_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [communityId, userId, title, emoji, targetCount, endsAt]);
      const [[community]] = await db.query("SELECT name, slug FROM vine_communities WHERE id = ? LIMIT 1", [communityId]);
      const [members] = await db.query("SELECT user_id FROM vine_community_members WHERE community_id = ? AND user_id != ?", [communityId, userId]);
      await notifyUsersBulk({
        userIds: members.map((member) => member.user_id),
        actorId: userId,
        type: "community_quest_created",
        meta: { community_id: communityId, community_slug: community?.slug, community_name: community?.name, quest_id: Number(created.insertId), quest_title: title },
      });
      res.status(201).json({ success: true, id: Number(created.insertId) });
    } catch (err) {
      console.error("Community quest create error:", err);
      res.status(500).json({ message: "Failed to create quest" });
    }
  });

  router.post("/communities/:id/quests/:questId/check-in", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      const communityId = Number(req.params.id);
      const questId = Number(req.params.questId);
      const userId = Number(req.user.id);
      const role = await getCommunityRole(communityId, userId);
      if (!role) return res.status(403).json({ message: "Join this community first" });
      const [[quest]] = await db.query(`
        SELECT id, target_count, status, ends_at
        FROM vine_community_quests
        WHERE id = ? AND community_id = ?
        LIMIT 1
      `, [questId, communityId]);
      if (!quest) return res.status(404).json({ message: "Quest not found" });
      if (quest.status !== "active" || parseDate(quest.ends_at) <= new Date()) return res.status(400).json({ message: "This quest has ended" });
      const [created] = await db.query(`
        INSERT IGNORE INTO vine_community_quest_checkins (quest_id, user_id, checkin_date)
        VALUES (?, ?, CURDATE())
      `, [questId, userId]);
      if (!created.affectedRows) return res.status(409).json({ message: "You already contributed today" });
      const [[countRow]] = await db.query("SELECT COUNT(*) AS total FROM vine_community_quest_checkins WHERE quest_id = ?", [questId]);
      const progress = getQuestProgress(countRow?.total, quest.target_count);
      if (progress.complete) {
        await db.query("UPDATE vine_community_quests SET status = 'completed' WHERE id = ?", [questId]);
      }
      res.json({ success: true, ...progress });
    } catch (err) {
      console.error("Community quest check-in error:", err);
      res.status(500).json({ message: "Failed to add your contribution" });
    }
  });

  router.delete("/communities/:id/quests/:questId", authenticate, async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureDelightSchema();
      const communityId = Number(req.params.id);
      const role = await getCommunityRole(communityId, Number(req.user.id));
      if (!isCommunityModOrOwner(role)) return res.status(403).json({ message: "Only community admins can remove quests" });
      const questId = Number(req.params.questId);
      const [result] = await db.query("DELETE FROM vine_community_quests WHERE id = ? AND community_id = ? LIMIT 1", [questId, communityId]);
      if (!result.affectedRows) return res.status(404).json({ message: "Quest not found" });
      await db.query("DELETE FROM vine_community_quest_checkins WHERE quest_id = ?", [questId]);
      res.json({ success: true });
    } catch (err) {
      console.error("Community quest delete error:", err);
      res.status(500).json({ message: "Failed to remove quest" });
    }
  });

  return router;
}
