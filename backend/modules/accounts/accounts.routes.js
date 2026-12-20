import express from "express";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import multer from "multer";
import { pool } from "../../server.js";
import authAccountsAdmin from "../../middleware/authAccountsAdmin.js";
import { createDatabaseRateLimit } from "../../middleware/databaseRateLimit.js";
import { getJwtSecret, requireSecret } from "../../config/security.js";
import { getSessionExpiry, resolveRequestedSessionMode } from "../../utils/deviceSession.js";
import { extractClientIp, logAuditEvent } from "../../utils/auditLogger.js";
import {
  sendAccountsAccountProvisionedEmail,
  sendAccountsResetCodeEmail,
} from "../../utils/email.js";
import {
  deleteAccountsAvatar,
  isAccountsAvatarStorageReady,
  uploadAccountsAvatar,
} from "../../services/accountsAvatarStorage.js";
import { readAccountsCalendarPeriod } from "../../services/accountsCalendarPeriodService.js";
import { findNearbyAccountsPlace } from "./accountsPlaces.js";
import {
  ACCOUNTS_CLASSES,
  ACCOUNTS_TERMS,
  buildAccountsArrearsAging,
  buildFeesUpdateTracker,
  buildPaymentTransaction,
  getLearnerLevelForClass,
  getAccountsOverpayment,
  isAccountsRowVersionStale,
  isValidAccountsEmail,
  isValidAccountsPassword,
  isValidAccountsReason,
  normalizeAccountsClass,
  normalizeAccountsEmail,
  normalizeAccountsLoginLocation,
  normalizeAccountsReason,
  normalizeAccountsTerm,
  normalizeResidenceType,
  parseMoneyAmount,
  safeCredentialEquals,
} from "./accounts.service.js";

const router = express.Router();
const limitAccountsLogin = createDatabaseRateLimit(() => pool, {
  namespace: "accounts-login",
  max: 5,
  account: (req) => req.body?.username,
});
const limitAccountsReset = createDatabaseRateLimit(() => pool, {
  namespace: "accounts-password-reset",
  max: 5,
  account: (req) => req.body?.email,
});
const limitAccountsPasswordChange = createDatabaseRateLimit(() => pool, {
  namespace: "accounts-password-change",
  max: 8,
  account: (req) => req.accountsAdmin?.id,
});
const receiveAccountsAvatar = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4, parts: 6 },
}).single("avatar");
const parseAccountsAvatar = (req, res, next) => {
  receiveAccountsAvatar(req, res, (error) => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ message: "Profile photo must be 5 MB or smaller." });
    }
    return res.status(400).json({ message: "Could not read that profile photo." });
  });
};
const INVALID_ACCOUNTS_PASSWORD_HASH = bcrypt.hashSync("spess-accounts-invalid-password", 12);
// Accounts staff use a dedicated audit ID range so their activity can never be
// confused with older Owner logs that used the main administrator ID.
const ACCOUNTS_AUDIT_STAFF_OFFSET = 1_000_000;

let accountsSchemaReadyPromise = null;

async function ensureAccountsSchemaReady() {
  if (!accountsSchemaReadyPromise) {
    accountsSchemaReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_fee_settings (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          class_level VARCHAR(10) NOT NULL,
          stream VARCHAR(100) NOT NULL,
          day_amount DECIMAL(12,2) NOT NULL,
          boarding_amount DECIMAL(12,2) NOT NULL,
          updated_by VARCHAR(100) DEFAULT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uq_accounts_fee_scope (academic_year, term, class_level, stream),
          KEY idx_accounts_fee_stream (class_level, stream, academic_year, term)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_learner_payments (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          learner_level ENUM('O_LEVEL','A_LEVEL') NOT NULL,
          learner_id INT NOT NULL,
          learner_name_snapshot VARCHAR(180) NOT NULL,
          class_level_snapshot VARCHAR(10) NOT NULL,
          stream_snapshot VARCHAR(100) NOT NULL,
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          residence_type ENUM('Day','Boarding') NOT NULL,
          expected_amount_snapshot DECIMAL(12,2) NOT NULL,
          opening_balance_snapshot DECIMAL(12,2) NOT NULL DEFAULT 0,
          amount_paid DECIMAL(12,2) DEFAULT NULL,
          last_payment_date DATE DEFAULT NULL,
          row_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
          updated_by VARCHAR(100) DEFAULT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uq_accounts_learner_term (learner_level, learner_id, academic_year, term),
          KEY idx_accounts_payment_scope (academic_year, term, class_level_snapshot, stream_snapshot),
          KEY idx_accounts_payment_learner (learner_level, learner_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_period_initializations (
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          initialized_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (academic_year, term)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_login_locations (
          audit_log_id BIGINT UNSIGNED NOT NULL,
          latitude DECIMAL(10,7) NOT NULL,
          longitude DECIMAL(10,7) NOT NULL,
          accuracy_meters DECIMAL(12,2) DEFAULT NULL,
          captured_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (audit_log_id),
          KEY idx_accounts_login_location_captured (captured_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      // Unlike accounts_learner_payments, this table is append-only. It keeps
      // each fee change available for the live transaction feed and audit.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_payment_transactions (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          learner_level ENUM('O_LEVEL','A_LEVEL') NOT NULL,
          learner_id INT NOT NULL,
          learner_name_snapshot VARCHAR(180) NOT NULL,
          class_level_snapshot VARCHAR(10) NOT NULL,
          stream_snapshot VARCHAR(100) NOT NULL,
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          residence_type ENUM('Day','Boarding') NOT NULL,
          previous_amount DECIMAL(12,2) DEFAULT NULL,
          new_amount DECIMAL(12,2) DEFAULT NULL,
          amount_change DECIMAL(12,2) NOT NULL DEFAULT 0,
          transaction_type VARCHAR(30) NOT NULL,
          recorded_by_user_id BIGINT UNSIGNED DEFAULT NULL,
          recorded_by_role VARCHAR(40) NOT NULL,
          recorded_by_name VARCHAR(160) NOT NULL,
          reason VARCHAR(500) DEFAULT NULL,
          payment_date DATE DEFAULT NULL,
          review_status ENUM('open','reviewed') NOT NULL DEFAULT 'open',
          reviewed_by VARCHAR(160) DEFAULT NULL,
          reviewed_at DATETIME DEFAULT NULL,
          review_note VARCHAR(500) DEFAULT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_accounts_transaction_recent (created_at, id),
          KEY idx_accounts_transaction_payment_date (academic_year, term, payment_date),
          KEY idx_accounts_transaction_learner (learner_level, learner_id, academic_year, term)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_users (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          name VARCHAR(160) NOT NULL,
          email VARCHAR(190) NOT NULL,
          avatar_url VARCHAR(1000) DEFAULT NULL,
          password_hash VARCHAR(255) NOT NULL,
          role ENUM('bursar') NOT NULL DEFAULT 'bursar',
          status ENUM('pending','active','suspended','rejected') NOT NULL DEFAULT 'pending',
          reset_token VARCHAR(255) DEFAULT NULL,
          reset_expires DATETIME DEFAULT NULL,
          approved_by VARCHAR(100) DEFAULT NULL,
          approved_at DATETIME DEFAULT NULL,
          last_login_at DATETIME DEFAULT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uq_accounts_user_email (email),
          KEY idx_accounts_user_status (status, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_fee_setting_history (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          class_level VARCHAR(10) NOT NULL,
          stream VARCHAR(100) NOT NULL,
          previous_day_amount DECIMAL(12,2) DEFAULT NULL,
          previous_boarding_amount DECIMAL(12,2) DEFAULT NULL,
          new_day_amount DECIMAL(12,2) NOT NULL,
          new_boarding_amount DECIMAL(12,2) NOT NULL,
          affected_learner_count INT NOT NULL DEFAULT 0,
          changed_by VARCHAR(160) NOT NULL,
          reason VARCHAR(500) NOT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_accounts_fee_history_scope (academic_year, term, class_level, stream, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS accounts_reconciliations (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          reconciliation_date DATE NOT NULL,
          academic_year INT NOT NULL,
          term VARCHAR(20) NOT NULL,
          system_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          actual_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          variance DECIMAL(12,2) NOT NULL DEFAULT 0,
          transaction_count INT NOT NULL DEFAULT 0,
          note VARCHAR(500) DEFAULT NULL,
          reconciled_by VARCHAR(160) NOT NULL,
          created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uq_accounts_reconciliation_day (reconciliation_date, academic_year, term),
          KEY idx_accounts_reconciliation_period (academic_year, term, reconciliation_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      await pool.query(`
        INSERT INTO accounts_fee_setting_history
          (academic_year, term, class_level, stream, previous_day_amount,
           previous_boarding_amount, new_day_amount, new_boarding_amount,
           affected_learner_count, changed_by, reason, created_at)
        SELECT
          settings.academic_year,
          settings.term,
          settings.class_level,
          settings.stream,
          NULL,
          NULL,
          settings.day_amount,
          settings.boarding_amount,
          0,
          COALESCE(NULLIF(settings.updated_by, ''), 'Accounts Owner'),
          'Baseline imported from existing fee setup',
          settings.updated_at
        FROM accounts_fee_settings settings
        WHERE NOT EXISTS (
          SELECT 1
          FROM accounts_fee_setting_history history
          WHERE history.academic_year = settings.academic_year
            AND history.term = settings.term
            AND history.class_level = settings.class_level
            AND history.stream = settings.stream
        )
      `);

      // Existing deployments already have accounts_users. Add profile support
      // in place without requiring a manual Railway migration.
      const [[avatarColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_users'
          AND COLUMN_NAME = 'avatar_url'
      `);
      if (!Number(avatarColumn?.count || 0)) {
        await pool.query("ALTER TABLE accounts_users ADD COLUMN avatar_url VARCHAR(1000) DEFAULT NULL AFTER email");
      }

      const [[openingBalanceColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_learner_payments'
          AND COLUMN_NAME = 'opening_balance_snapshot'
      `);
      if (!Number(openingBalanceColumn?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_learner_payments ADD COLUMN opening_balance_snapshot DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER expected_amount_snapshot"
        );
      }

      const [[rowVersionColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_learner_payments'
          AND COLUMN_NAME = 'row_version'
      `);
      if (!Number(rowVersionColumn?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_learner_payments ADD COLUMN row_version BIGINT UNSIGNED NOT NULL DEFAULT 1 AFTER amount_paid"
        );
      }

      const [[lastPaymentDateColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_learner_payments'
          AND COLUMN_NAME = 'last_payment_date'
      `);
      if (!Number(lastPaymentDateColumn?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_learner_payments ADD COLUMN last_payment_date DATE DEFAULT NULL AFTER amount_paid"
        );
        await pool.query(`
          UPDATE accounts_learner_payments
          SET last_payment_date = DATE(updated_at)
          WHERE amount_paid > 0 AND last_payment_date IS NULL
        `);
      }

      const [[transactionReasonColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_payment_transactions'
          AND COLUMN_NAME = 'reason'
      `);
      if (!Number(transactionReasonColumn?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_payment_transactions ADD COLUMN reason VARCHAR(500) DEFAULT NULL AFTER recorded_by_name"
        );
      }

      const [[transactionPaymentDateColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_payment_transactions'
          AND COLUMN_NAME = 'payment_date'
      `);
      if (!Number(transactionPaymentDateColumn?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_payment_transactions ADD COLUMN payment_date DATE DEFAULT NULL AFTER reason"
        );
        await pool.query(`
          UPDATE accounts_payment_transactions
          SET payment_date = DATE(created_at)
          WHERE payment_date IS NULL
        `);
      }

      const [[transactionPaymentDateIndex]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'accounts_payment_transactions'
          AND INDEX_NAME = 'idx_accounts_transaction_payment_date'
      `);
      if (!Number(transactionPaymentDateIndex?.count || 0)) {
        await pool.query(
          "ALTER TABLE accounts_payment_transactions ADD KEY idx_accounts_transaction_payment_date (academic_year, term, payment_date)"
        );
      }

      const correctionReviewColumns = [
        ["review_status", "ENUM('open','reviewed') NOT NULL DEFAULT 'open' AFTER reason"],
        ["reviewed_by", "VARCHAR(160) DEFAULT NULL AFTER review_status"],
        ["reviewed_at", "DATETIME DEFAULT NULL AFTER reviewed_by"],
        ["review_note", "VARCHAR(500) DEFAULT NULL AFTER reviewed_at"],
      ];
      for (const [columnName, definition] of correctionReviewColumns) {
        const [[column]] = await pool.query(`
          SELECT COUNT(*) AS count
          FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'accounts_payment_transactions'
            AND COLUMN_NAME = ?
        `, [columnName]);
        if (!Number(column?.count || 0)) {
          await pool.query(`ALTER TABLE accounts_payment_transactions ADD COLUMN ${columnName} ${definition}`);
        }
      }
    })().catch((error) => {
      accountsSchemaReadyPromise = null;
      throw error;
    });
  }
  return accountsSchemaReadyPromise;
}

// A single read model keeps the live feed and search screens consistent. Rows
// saved before the append-only ledger existed remain visible as legacy entries.
const PAYMENT_ACTIVITY_SOURCE_SQL = `
  SELECT
    apt.id,
    'ledger' AS source,
    apt.learner_level,
    apt.learner_id,
    apt.learner_name_snapshot AS learner_name,
    apt.class_level_snapshot AS class_level,
    apt.stream_snapshot AS stream,
    apt.academic_year,
    apt.term,
    apt.residence_type,
    apt.previous_amount,
    apt.new_amount,
    apt.amount_change,
    apt.transaction_type,
    apt.recorded_by_name,
    apt.reason,
    DATE_FORMAT(COALESCE(apt.payment_date, DATE(apt.created_at)), '%Y-%m-%d') AS payment_date,
    apt.created_at
  FROM accounts_payment_transactions apt

  UNION ALL

  SELECT
    alp.id,
    'legacy' AS source,
    alp.learner_level,
    alp.learner_id,
    alp.learner_name_snapshot AS learner_name,
    alp.class_level_snapshot AS class_level,
    alp.stream_snapshot AS stream,
    alp.academic_year,
    alp.term,
    alp.residence_type,
    NULL AS previous_amount,
    alp.amount_paid AS new_amount,
    COALESCE(alp.amount_paid, 0) AS amount_change,
    CASE WHEN alp.amount_paid = 0 THEN 'not_paid' ELSE 'initial_record' END AS transaction_type,
    COALESCE(staff.name, NULLIF(alp.updated_by, ''), 'Accounts Office') AS recorded_by_name,
    NULL AS reason,
    DATE_FORMAT(COALESCE(alp.last_payment_date, DATE(alp.updated_at)), '%Y-%m-%d') AS payment_date,
    alp.updated_at AS created_at
  FROM accounts_learner_payments alp
  LEFT JOIN accounts_users staff
    ON LOWER(staff.email) = LOWER(alp.updated_by)
  WHERE alp.amount_paid IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM accounts_payment_transactions existing_tx
      WHERE existing_tx.learner_level = alp.learner_level
        AND existing_tx.learner_id = alp.learner_id
        AND existing_tx.academic_year = alp.academic_year
        AND existing_tx.term = alp.term
    )
`;

async function logAccountsAudit(req, action, description, entityId = null, location = null) {
  const actorId = Number(req?.accountsAdmin?.id ?? 0);
  const auditUserId = req?.accountsAdmin?.role === "accounts_bursar"
    ? ACCOUNTS_AUDIT_STAFF_OFFSET + actorId
    : 0;
  const auditLogId = await logAuditEvent({
    userId: auditUserId,
    userRole: "admin",
    action: action.startsWith("ACCOUNTS_") ? action : `ACCOUNTS_${action}`,
    entityType: "system",
    entityId,
    description,
    ipAddress: extractClientIp(req),
    returnInsertId: true,
  });
  if (location && Number.isInteger(Number(auditLogId)) && Number(auditLogId) > 0) {
    try {
      await pool.query(
        `INSERT INTO accounts_login_locations
          (audit_log_id, latitude, longitude, accuracy_meters)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           latitude = VALUES(latitude),
           longitude = VALUES(longitude),
           accuracy_meters = VALUES(accuracy_meters)`,
        [auditLogId, location.latitude, location.longitude, location.accuracyMeters]
      );
    } catch (error) {
      // Location context is useful, but it must never prevent a valid login.
      console.error("Accounts login location write failed:", error?.code || error?.message || error);
    }
  }
  return auditLogId;
}

const hasAccountsOwnerRole = (req) => (
  ["accounts_admin", "accounts_owner"].includes(req.accountsAdmin?.role)
);

const requireAccountsOwner = (req, res, next) => {
  if (!hasAccountsOwnerRole(req)) {
    return res.status(403).json({ message: "Accounts Owner authorization required" });
  }
  return next();
};

const requireAccountsBursar = (req, res, next) => {
  if (req.accountsAdmin?.role !== "accounts_bursar") {
    return res.status(403).json({ message: "Bursar account authorization required" });
  }
  return next();
};

const requireActiveAccountsAccess = async (req, res, next) => {
  if (req.accountsAdmin?.role !== "accounts_bursar") return next();
  try {
    await ensureAccountsSchemaReady();
    const [[user]] = await pool.query(
      "SELECT name, email, avatar_url, status FROM accounts_users WHERE id = ? LIMIT 1",
      [req.accountsAdmin.id]
    );
    if (!user || user.status !== "active") {
      return res.status(403).json({ message: "This bursar account is not active" });
    }
    req.accountsAdmin.name = user.name;
    req.accountsAdmin.username = user.email;
    req.accountsAdmin.avatar_url = user.avatar_url || null;
    return next();
  } catch (error) {
    console.error("Accounts access verification error:", error);
    return res.status(500).json({ message: "Failed to verify Accounts access" });
  }
};

function parseScope(query = {}) {
  const classLevel = normalizeAccountsClass(query.class_level);
  const stream = String(query.stream || "").trim();
  const term = normalizeAccountsTerm(query.term);
  const year = Number(query.year);

  if (
    !ACCOUNTS_CLASSES.includes(classLevel) ||
    !stream ||
    !term ||
    !Number.isInteger(year) ||
    year < 2020 ||
    year > 2100
  ) {
    return null;
  }
  return { classLevel, stream, term, year };
}

const accountsPeriodMatches = (requested, current) =>
  requested?.term === current?.term && Number(requested?.year) === Number(current?.year);

async function loadCurrentAccountsPeriod(connection = pool) {
  const period = await readAccountsCalendarPeriod(connection);
  if (!period) {
    const error = new Error("The school calendar is not ready for SPESS Accounts");
    error.code = "ACCOUNTS_CALENDAR_NOT_READY";
    throw error;
  }
  return period;
}

const sendAccountsPeriodChanged = (res, currentPeriod) => res.status(409).json({
  code: "ACCOUNTS_PERIOD_CHANGED",
  message: `The school calendar is now on ${currentPeriod.term} ${currentPeriod.year}. Refreshing the Accounts workspace is required.`,
  current_period: currentPeriod,
});

const sendAccountsPeriodClosed = (res, currentPeriod) => res.status(423).json({
  code: "ACCOUNTS_PERIOD_CLOSED",
  message: `${currentPeriod.term} ${currentPeriod.year} is closed for editing because it is no longer in session.`,
  current_period: currentPeriod,
});

const createAccountsRouteError = (code, details = {}) => Object.assign(
  new Error(code),
  { code, details }
);

function getKampalaDayEpochRange(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Kampala",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value])
  );
  const startMs = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - 3 * 60 * 60 * 1000;
  return {
    startEpoch: Math.floor(startMs / 1000),
    endEpoch: Math.floor((startMs + 24 * 60 * 60 * 1000) / 1000),
  };
}

const getKampalaDateString = (now = new Date()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Kampala",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const isValidIsoDate = (value) => {
  const dateString = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return false;
  const parsed = new Date(`${dateString}T00:00:00+03:00`);
  return !Number.isNaN(parsed.getTime()) && getKampalaDateString(parsed) === dateString;
};

async function loadScopedLearners(connection, classLevel, stream) {
  // SPESS Accounts reads identity data from the academic registers. It never
  // creates or edits learner records, and it does not query boarding_students.
  if (getLearnerLevelForClass(classLevel) === "A_LEVEL") {
    const [rows] = await connection.query(
      `
      SELECT
        id,
        'A_LEVEL' AS learner_level,
        TRIM(CONCAT_WS(' ', first_name, NULLIF(last_name, ''))) AS learner_name,
        gender,
        ? AS class_level,
        ? AS stream
      FROM alevel_learners
      WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
        AND UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) = ?
        AND LOWER(TRIM(SUBSTRING(TRIM(stream), LENGTH(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) + 1))) = LOWER(?)
      ORDER BY first_name, last_name, id
      `,
      [classLevel, stream, classLevel, stream]
    );
    return rows || [];
  }

  const [rows] = await connection.query(
    `
    SELECT
      id,
      'O_LEVEL' AS learner_level,
      name AS learner_name,
      gender,
      class_level,
      stream
    FROM students
    WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
      AND UPPER(TRIM(class_level)) = ?
      AND LOWER(TRIM(stream)) = LOWER(?)
    ORDER BY name, id
    `,
    [classLevel, stream]
  );
  return rows || [];
}

async function loadAllActiveAccountsLearners(connection) {
  const [rows] = await connection.query(`
    SELECT
      'O_LEVEL' AS learner_level,
      id,
      name AS learner_name,
      UPPER(TRIM(class_level)) AS class_level,
      TRIM(stream) AS stream
    FROM students
    WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
      AND UPPER(TRIM(class_level)) IN ('S1','S2','S3','S4')

    UNION ALL

    SELECT
      'A_LEVEL' AS learner_level,
      id,
      TRIM(CONCAT_WS(' ', first_name, NULLIF(last_name, ''))) AS learner_name,
      UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) AS class_level,
      TRIM(SUBSTRING(TRIM(stream), LENGTH(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) + 1)) AS stream
    FROM alevel_learners
    WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
      AND UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) IN ('S5','S6')
  `);
  return (rows || []).filter((row) => String(row.stream || "").trim());
}

const getAccountsPeriodNumber = (term) => Number(String(term || "").match(/\d+/)?.[0] || 0);
const getLearnerLedgerKey = (learnerLevel, learnerId) => `${learnerLevel}:${Number(learnerId)}`;
const getFeeScopeKey = (classLevel, stream) => `${String(classLevel || "").trim().toUpperCase()}|${String(stream || "").trim().toLowerCase()}`;

async function loadPreviousAccountsBalances(connection, period) {
  const [rows] = await connection.query(
    `SELECT
       learner_level,
       learner_id,
       residence_type,
       CASE
         WHEN previous_period_initialized = 1 THEN closing_balance
         ELSE legacy_balance
       END AS opening_balance
     FROM (
       SELECT
         payments.learner_level,
         payments.learner_id,
         payments.residence_type,
         GREATEST(
           COALESCE(payments.opening_balance_snapshot, 0) + payments.expected_amount_snapshot - COALESCE(payments.amount_paid, 0),
           0
         ) AS closing_balance,
         SUM(GREATEST(
           payments.expected_amount_snapshot - COALESCE(payments.amount_paid, 0),
           0
         )) OVER (PARTITION BY payments.learner_level, payments.learner_id) AS legacy_balance,
         CASE WHEN initialized.academic_year IS NULL THEN 0 ELSE 1 END AS previous_period_initialized,
         ROW_NUMBER() OVER (
           PARTITION BY payments.learner_level, payments.learner_id
           ORDER BY payments.academic_year DESC,
             FIELD(payments.term, 'Term 1', 'Term 2', 'Term 3') DESC,
             payments.id DESC
         ) AS period_rank
       FROM accounts_learner_payments payments
       LEFT JOIN accounts_period_initializations initialized
         ON initialized.academic_year = payments.academic_year
        AND initialized.term = payments.term
       WHERE payments.academic_year < ?
          OR (payments.academic_year = ? AND FIELD(payments.term, 'Term 1', 'Term 2', 'Term 3') < ?)
     ) ranked
     WHERE period_rank = 1`,
    [period.year, period.year, getAccountsPeriodNumber(period.term)]
  );
  return new Map((rows || []).map((row) => [
    getLearnerLedgerKey(row.learner_level, row.learner_id),
    {
      openingBalance: Math.max(0, Number(row.opening_balance || 0)),
      residenceType: normalizeResidenceType(row.residence_type) || "Day",
    },
  ]));
}

async function loadAccountsFeeSettingsMap(connection, period) {
  const [rows] = await connection.query(
    `SELECT class_level, stream, day_amount, boarding_amount
     FROM accounts_fee_settings
     WHERE academic_year = ? AND term = ?`,
    [period.year, period.term]
  );
  return new Map((rows || []).map((row) => [getFeeScopeKey(row.class_level, row.stream), row]));
}

async function ensureAccountsLedgerRows(
  connection,
  period,
  learners,
  { refreshOpeningBalances = false } = {}
) {
  if (!learners.length) return;
  const [previousBalances, feeSettings] = await Promise.all([
    loadPreviousAccountsBalances(connection, period),
    loadAccountsFeeSettingsMap(connection, period),
  ]);

  const values = learners.map((learner) => {
    const previous = previousBalances.get(getLearnerLedgerKey(learner.learner_level, learner.id));
    const residenceType = previous?.residenceType || "Day";
    const fees = feeSettings.get(getFeeScopeKey(learner.class_level, learner.stream));
    const expectedAmount = Number(
      residenceType === "Boarding" ? fees?.boarding_amount : fees?.day_amount
    ) || 0;
    return [
      learner.learner_level,
      Number(learner.id),
      String(learner.learner_name || "Learner").trim().slice(0, 180),
      String(learner.class_level || "").trim().toUpperCase(),
      String(learner.stream || "").trim(),
      period.year,
      period.term,
      residenceType,
      expectedAmount,
      Number(previous?.openingBalance || 0),
    ];
  });
  const placeholders = values.map(() => "(?,?,?,?,?,?,?,?,?,?,NULL,NULL)").join(",");
  const duplicateUpdates = [
    "learner_name_snapshot = VALUES(learner_name_snapshot)",
    "class_level_snapshot = VALUES(class_level_snapshot)",
    "stream_snapshot = VALUES(stream_snapshot)",
  ];
  if (refreshOpeningBalances) {
    duplicateUpdates.push("opening_balance_snapshot = VALUES(opening_balance_snapshot)");
  }
  const duplicateClause = `ON DUPLICATE KEY UPDATE ${duplicateUpdates.join(", ")}`;
  await connection.query(
    `INSERT IGNORE INTO accounts_learner_payments
      (learner_level, learner_id, learner_name_snapshot, class_level_snapshot,
       stream_snapshot, academic_year, term, residence_type,
       expected_amount_snapshot, opening_balance_snapshot, amount_paid, updated_by)
     VALUES ${placeholders}
     ${duplicateClause}`,
    values.flat()
  );
}

async function ensureAccountsPeriodLedger(connection, period) {
  const [[initialized]] = await connection.query(
    `SELECT initialized_at
     FROM accounts_period_initializations
     WHERE academic_year = ? AND term = ?
     LIMIT 1`,
    [period.year, period.term]
  );
  const learners = await loadAllActiveAccountsLearners(connection);

  if (initialized) {
    const [existingRows] = await connection.query(
      `SELECT learner_level, learner_id
       FROM accounts_learner_payments
       WHERE academic_year = ? AND term = ?`,
      [period.year, period.term]
    );
    const existingKeys = new Set((existingRows || []).map((row) => (
      getLearnerLedgerKey(row.learner_level, row.learner_id)
    )));
    const missingLearners = learners.filter((learner) => !existingKeys.has(
      getLearnerLedgerKey(learner.learner_level, learner.id)
    ));
    if (missingLearners.length) {
      await ensureAccountsLedgerRows(connection, period, missingLearners);
    }
    return;
  }

  await ensureAccountsLedgerRows(connection, period, learners, { refreshOpeningBalances: true });
  await connection.query(
    `INSERT IGNORE INTO accounts_period_initializations (academic_year, term)
     VALUES (?, ?)`,
    [period.year, period.term]
  );
}

router.post("/login", limitAccountsLogin, async (req, res) => {
  let expectedUsername;
  let expectedPassword;
  try {
    expectedUsername = requireSecret("ACCOUNTS_ADMIN_USERNAME", { minLength: 3 });
    expectedPassword = requireSecret("ACCOUNTS_ADMIN_PASSWORD", { minLength: 12 });
  } catch (error) {
    console.error("Accounts configuration error:", error.message);
    return res.status(503).json({
      code: "ACCOUNTS_ADMIN_NOT_CONFIGURED",
      message: "SPESS Accounts is not configured. Add the Accounts credentials to the backend service and redeploy.",
    });
  }

  const username = String(req.body?.username || req.body?.email || "").trim();
  const password = String(req.body?.password || "");
  const loginLocation = normalizeAccountsLoginLocation(req.body?.location);

  try {
    await ensureAccountsSchemaReady();
    const sessionMode = resolveRequestedSessionMode(req, req.body?.session_mode);
    const ownerLogin =
      safeCredentialEquals(username, expectedUsername) &&
      safeCredentialEquals(password, expectedPassword);

    if (ownerLogin) {
      const token = jwt.sign(
        {
          id: 0,
          username: expectedUsername,
          name: "Accounts Owner",
          role: "accounts_owner",
          session_mode: sessionMode,
        },
        getJwtSecret(),
        { expiresIn: getSessionExpiry(sessionMode, "12h") }
      );

      req.accountsAdmin = { id: 0, username: expectedUsername, name: "Accounts Owner", role: "accounts_owner" };
      await logAccountsAudit(
        req,
        "LOGIN",
        `Accounts Owner login successful (${expectedUsername})`,
        null,
        loginLocation
      );
      return res.json({
        token,
        session_mode: sessionMode,
        user: { id: 0, username: expectedUsername, name: "Accounts Owner", role: "accounts_owner" },
      });
    }

    const email = normalizeAccountsEmail(username);
    const [rows] = await pool.query(
      `SELECT id, name, email, avatar_url, password_hash, status
       FROM accounts_users
       WHERE email = ?
       LIMIT 1`,
      [email]
    );
    const bursar = rows?.[0];
    const passwordMatches = await bcrypt.compare(
      password,
      bursar?.password_hash || INVALID_ACCOUNTS_PASSWORD_HASH
    );
    if (!bursar || !passwordMatches) {
      return res.status(401).json({ message: "Invalid Accounts credentials" });
    }
    if (bursar.status !== "active") {
      const messages = {
        pending: "Your Accounts registration is waiting for Owner approval.",
        suspended: "Your Accounts access has been suspended.",
        rejected: "Your Accounts registration was not approved.",
      };
      return res.status(403).json({
        code: `ACCOUNTS_${String(bursar.status || "pending").toUpperCase()}`,
        message: messages[bursar.status] || "Accounts access is unavailable.",
      });
    }

    const token = jwt.sign(
      {
        id: Number(bursar.id),
        username: bursar.email,
        name: bursar.name,
        role: "accounts_bursar",
        session_mode: sessionMode,
      },
      getJwtSecret(),
      { expiresIn: getSessionExpiry(sessionMode, "12h") }
    );

    await pool.query("UPDATE accounts_users SET last_login_at = NOW() WHERE id = ?", [bursar.id]);
    req.accountsAdmin = {
      id: Number(bursar.id),
      username: bursar.email,
      name: bursar.name,
      role: "accounts_bursar",
    };
    await logAccountsAudit(
      req,
      "LOGIN",
      `${bursar.name} signed in to SPESS Accounts`,
      bursar.id,
      loginLocation
    );
    return res.json({
      token,
      session_mode: sessionMode,
      user: {
        id: Number(bursar.id),
        username: bursar.email,
        email: bursar.email,
        avatar_url: bursar.avatar_url || null,
        name: bursar.name,
        role: "accounts_bursar",
      },
    });
  } catch (error) {
    console.error("Accounts login error:", error);
    return res.status(500).json({ message: "Accounts login failed" });
  }
});

router.post("/register", (_req, res) => {
  return res.status(403).json({
    message: "Bursar self-registration is disabled. Contact the Accounts Owner.",
  });
});

router.post("/forgot-password", limitAccountsReset, async (req, res) => {
  const email = normalizeAccountsEmail(req.body?.email);
  if (!isValidAccountsEmail(email)) {
    return res.status(400).json({ message: "Enter a valid email address." });
  }

  try {
    await ensureAccountsSchemaReady();
    const [[user]] = await pool.query(
      `SELECT id FROM accounts_users WHERE email = ? AND status = 'active' LIMIT 1`,
      [email]
    );
    if (!user) return res.json({ message: "If that active account exists, a reset code was sent." });

    const code = crypto.randomInt(100000, 1000000).toString();
    const tokenHash = crypto.createHash("sha256").update(`${email}:${code}`).digest("hex");
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    await pool.query(
      "UPDATE accounts_users SET reset_token = ?, reset_expires = ? WHERE id = ?",
      [tokenHash, expires, user.id]
    );
    try {
      await sendAccountsResetCodeEmail(email, code);
    } catch (error) {
      await pool.query(
        "UPDATE accounts_users SET reset_token = NULL, reset_expires = NULL WHERE id = ?",
        [user.id]
      );
      throw error;
    }
    return res.json({ message: "If that active account exists, a reset code was sent." });
  } catch (error) {
    console.error("Accounts forgot password error:", error);
    return res.status(500).json({ message: "Failed to send Accounts reset code" });
  }
});

router.post("/reset-password", limitAccountsReset, async (req, res) => {
  const email = normalizeAccountsEmail(req.body?.email);
  const code = String(req.body?.code || "").trim();
  const password = String(req.body?.password || "");
  if (!isValidAccountsEmail(email) || !/^\d{6}$/.test(code) || !isValidAccountsPassword(password)) {
    return res.status(400).json({ message: "Enter the email, six-digit code, and a password of at least 12 characters." });
  }

  try {
    await ensureAccountsSchemaReady();
    const [[user]] = await pool.query(
      `SELECT id, reset_token, reset_expires
       FROM accounts_users
       WHERE email = ? AND status = 'active'
       LIMIT 1`,
      [email]
    );
    const submittedHash = crypto.createHash("sha256").update(`${email}:${code}`).digest("hex");
    const storedHash = Buffer.from(String(user?.reset_token || ""));
    const candidateHash = Buffer.from(submittedHash);
    const expired = !user?.reset_expires || new Date(user.reset_expires).getTime() < Date.now();
    if (
      !user ||
      expired ||
      storedHash.length !== candidateHash.length ||
      !crypto.timingSafeEqual(storedHash, candidateHash)
    ) {
      return res.status(400).json({ message: "Invalid or expired reset code." });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await pool.query(
      `UPDATE accounts_users
       SET password_hash = ?, reset_token = NULL, reset_expires = NULL
       WHERE id = ?`,
      [passwordHash, user.id]
    );
    await logAuditEvent({
      userId: ACCOUNTS_AUDIT_STAFF_OFFSET + Number(user.id),
      userRole: "admin",
      action: "ACCOUNTS_PASSWORD_RESET",
      entityType: "system",
      entityId: Number(user.id),
      description: `Bursar password reset completed (${email})`,
      ipAddress: extractClientIp(req),
    });
    return res.json({ message: "Password updated. You can now sign in." });
  } catch (error) {
    console.error("Accounts reset password error:", error);
    return res.status(500).json({ message: "Failed to reset Accounts password" });
  }
});

// Every route below this line is private. Active-status verification makes an
// Owner suspension effective immediately, even for an already-open bursar tab.
router.use(authAccountsAdmin, requireActiveAccountsAccess);

router.get("/me", async (req, res) => {
  if (req.accountsAdmin?.role !== "accounts_bursar") {
    return res.json({
      id: 0,
      username: req.accountsAdmin?.username || "accounts",
      name: req.accountsAdmin?.name || "Accounts Owner",
      role: req.accountsAdmin?.role || "accounts_owner",
      avatar_url: null,
    });
  }

  try {
    await ensureAccountsSchemaReady();
    const [[user]] = await pool.query(
      `SELECT id, name, email, avatar_url, status
       FROM accounts_users
       WHERE id = ?
       LIMIT 1`,
      [req.accountsAdmin.id]
    );
    if (!user || user.status !== "active") {
      return res.status(403).json({ message: "This bursar account is not active" });
    }
    return res.json({
      id: Number(user.id),
      username: user.email,
      email: user.email,
      name: user.name,
      avatar_url: user.avatar_url || null,
      role: "accounts_bursar",
    });
  } catch (error) {
    console.error("Accounts profile fetch error:", error);
    return res.status(500).json({ message: "Failed to load Accounts profile" });
  }
});

router.put(
  "/profile/avatar",
  requireAccountsBursar,
  parseAccountsAvatar,
  async (req, res) => {
    const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!req.file || !allowedTypes.has(String(req.file.mimetype || "").toLowerCase())) {
      return res.status(400).json({ message: "Choose a JPG, PNG, or WebP profile photo." });
    }
    if (!isAccountsAvatarStorageReady()) {
      return res.status(503).json({ message: "Cloudflare R2 profile storage is not configured." });
    }

    let uploaded = null;
    try {
      await ensureAccountsSchemaReady();
      const [[user]] = await pool.query(
        "SELECT id, name, avatar_url FROM accounts_users WHERE id = ? AND status = 'active' LIMIT 1",
        [req.accountsAdmin.id]
      );
      if (!user) return res.status(403).json({ message: "This bursar account is not active" });

      uploaded = await uploadAccountsAvatar(req.file.buffer, { userId: user.id });
      await pool.query("UPDATE accounts_users SET avatar_url = ? WHERE id = ?", [uploaded.url, user.id]);
      await logAccountsAudit(req, "PROFILE_PHOTO", `${user.name} updated their profile photo`, user.id);
      if (user.avatar_url && user.avatar_url !== uploaded.url) {
        deleteAccountsAvatar(user.avatar_url).catch((error) => {
          console.error("Old Accounts avatar cleanup failed:", error?.message || error);
        });
      }
      return res.json({ avatar_url: uploaded.url });
    } catch (error) {
      if (uploaded?.url) await deleteAccountsAvatar(uploaded.url).catch(() => {});
      console.error("Accounts avatar update error:", error);
      return res.status(500).json({ message: "Failed to update profile photo" });
    }
  }
);

router.put(
  "/profile/password",
  requireAccountsBursar,
  limitAccountsPasswordChange,
  async (req, res) => {
    const currentPassword = String(req.body?.current_password || "");
    const newPassword = String(req.body?.new_password || "");
    if (!currentPassword || !isValidAccountsPassword(newPassword)) {
      return res.status(400).json({ message: "Enter the current password and a new password of at least 12 characters." });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ message: "Choose a new password that is different from the current one." });
    }

    try {
      await ensureAccountsSchemaReady();
      const [[user]] = await pool.query(
        `SELECT id, name, password_hash
         FROM accounts_users
         WHERE id = ? AND status = 'active'
         LIMIT 1`,
        [req.accountsAdmin.id]
      );
      const matches = await bcrypt.compare(
        currentPassword,
        user?.password_hash || INVALID_ACCOUNTS_PASSWORD_HASH
      );
      if (!user || !matches) {
        return res.status(400).json({ message: "The current password is incorrect." });
      }

      const passwordHash = await bcrypt.hash(newPassword, 12);
      await pool.query(
        `UPDATE accounts_users
         SET password_hash = ?, reset_token = NULL, reset_expires = NULL
         WHERE id = ?`,
        [passwordHash, user.id]
      );
      await logAccountsAudit(req, "PASSWORD_CHANGE", `${user.name} changed their Accounts password`, user.id);
      return res.json({ message: "Password changed successfully." });
    } catch (error) {
      console.error("Accounts password change error:", error);
      return res.status(500).json({ message: "Failed to change Accounts password" });
    }
  }
);

router.get("/staff", requireAccountsOwner, async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const [rows] = await pool.query(
      `SELECT id, name, email, avatar_url AS avatarUrl, status, approved_at AS approvedAt,
              last_login_at AS lastLoginAt, created_at AS createdAt
       FROM accounts_users
       ORDER BY FIELD(status, 'pending','active','suspended','rejected'), created_at DESC`
    );
    return res.json({
      staff: rows || [],
      summary: {
        pending: (rows || []).filter((row) => row.status === "pending").length,
        active: (rows || []).filter((row) => row.status === "active").length,
      },
    });
  } catch (error) {
    console.error("Accounts staff fetch error:", error);
    return res.status(500).json({ message: "Failed to load bursar access requests" });
  }
});

router.post("/staff", requireAccountsOwner, async (req, res) => {
  const name = String(req.body?.name || "").trim().slice(0, 160);
  const email = normalizeAccountsEmail(req.body?.email);
  if (name.length < 2 || !isValidAccountsEmail(email)) {
    return res.status(400).json({ message: "Enter a valid bursar name and email address." });
  }

  try {
    await ensureAccountsSchemaReady();
    const placeholderPasswordHash = await bcrypt.hash(
      crypto.randomBytes(48).toString("hex"),
      12
    );
    const [result] = await pool.query(
      `INSERT INTO accounts_users
        (name, email, password_hash, status, approved_by, approved_at)
       VALUES (?, ?, ?, 'active', ?, NOW())`,
      [
        name,
        email,
        placeholderPasswordHash,
        req.accountsAdmin?.username || "Accounts Owner",
      ]
    );
    const staffId = Number(result.insertId);
    await logAccountsAudit(
      req,
      "CREATE_BURSAR",
      `Created bursar account for ${name} (${email})`,
      staffId
    );

    Promise.resolve()
      .then(() => sendAccountsAccountProvisionedEmail(email, name))
      .catch((emailError) => {
        console.warn("Accounts setup email failed:", emailError?.message || emailError);
      });

    return res.status(201).json({
      staff: {
        id: staffId,
        name,
        email,
        status: "active",
      },
      message:
        "Bursar account created. They can use First Login / Reset to set their password.",
    });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ message: "A bursar account already exists for this email." });
    }
    console.error("Accounts staff creation error:", error);
    return res.status(500).json({ message: "Failed to create bursar account" });
  }
});

router.patch("/staff/:staffId/status", requireAccountsOwner, async (req, res) => {
  const staffId = Number(req.params.staffId);
  const status = String(req.body?.status || "").trim().toLowerCase();
  if (!Number.isInteger(staffId) || staffId <= 0 || !["pending", "active", "suspended", "rejected"].includes(status)) {
    return res.status(400).json({ message: "Choose a valid bursar account and status" });
  }

  try {
    await ensureAccountsSchemaReady();
    const [[staff]] = await pool.query(
      "SELECT id, name, email, status FROM accounts_users WHERE id = ? LIMIT 1",
      [staffId]
    );
    if (!staff) return res.status(404).json({ message: "Bursar account not found" });
    const [result] = await pool.query(
      `UPDATE accounts_users
       SET status = ?,
           approved_by = CASE WHEN ? = 'active' THEN ? ELSE approved_by END,
           approved_at = CASE WHEN ? = 'active' THEN NOW() ELSE approved_at END,
           reset_token = CASE WHEN ? = 'active' THEN reset_token ELSE NULL END,
           reset_expires = CASE WHEN ? = 'active' THEN reset_expires ELSE NULL END
       WHERE id = ?`,
      [
        status,
        status,
        req.accountsAdmin?.username || "owner",
        status,
        status,
        status,
        staffId,
      ]
    );
    if (!result.affectedRows) return res.status(500).json({ message: "Bursar access was not updated" });
    await logAccountsAudit(
      req,
      "STAFF_STATUS",
      `Changed ${staff.name} (${staff.email}) from ${staff.status} to ${status}`,
      staffId
    );
    return res.json({ success: true, status });
  } catch (error) {
    console.error("Accounts staff status error:", error);
    return res.status(500).json({ message: "Failed to update bursar access" });
  }
});

router.get("/audit", requireAccountsOwner, async (req, res) => {
  const requestedPage = Number(req.query?.page || 1);
  const requestedLimit = Number(req.query?.limit || 30);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const limit = Number.isInteger(requestedLimit)
    ? Math.max(1, Math.min(requestedLimit, 100))
    : 30;
  const offset = (page - 1) * limit;

  try {
    await ensureAccountsSchemaReady();
    const [[countRow], [rows]] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) AS total,
           MAX(CASE WHEN action = 'ACCOUNTS_LOGIN' THEN created_at END) AS lastLoginAt
         FROM audit_logs
         WHERE LEFT(action, 9) = 'ACCOUNTS_'`
      ),
      pool.query(
        `SELECT
           al.id,
           al.user_id AS userId,
           al.action,
           al.description,
           al.ip_address AS ipAddress,
           location.latitude,
           location.longitude,
           location.accuracy_meters AS accuracyMeters,
           al.created_at AS createdAt,
           au.name AS staffName
         FROM audit_logs al
         LEFT JOIN accounts_users au
           ON au.id = al.user_id - ${ACCOUNTS_AUDIT_STAFF_OFFSET}
         LEFT JOIN accounts_login_locations location
           ON location.audit_log_id = al.id
         WHERE LEFT(al.action, 9) = 'ACCOUNTS_'
         ORDER BY al.created_at DESC, al.id DESC
         LIMIT ? OFFSET ?`,
        [limit, offset]
      ),
    ]);

    const total = Number(countRow?.total || 0);
    return res.json({
      logs: (rows || []).map(({ staffName, latitude, longitude, accuracyMeters, ...row }) => ({
        ...row,
        latitude: latitude == null ? null : Number(latitude),
        longitude: longitude == null ? null : Number(longitude),
        accuracyMeters: accuracyMeters == null ? null : Number(accuracyMeters),
        nearbyPlace: findNearbyAccountsPlace(latitude, longitude, accuracyMeters),
        actor: Number(row.userId) < ACCOUNTS_AUDIT_STAFF_OFFSET
          ? req.accountsAdmin?.username || "Accounts Owner"
          : staffName || "Bursar",
      })),
      total,
      lastLoginAt: countRow?.lastLoginAt || null,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (error) {
    console.error("Accounts audit error:", error);
    return res.status(500).json({ message: "Failed to load Accounts activity" });
  }
});

router.get("/meta", async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    await ensureAccountsPeriodLedger(pool, currentPeriod);
    const [rows] = await pool.query(`
      SELECT class_level, stream
      FROM (
        SELECT UPPER(TRIM(class_level)) AS class_level, TRIM(stream) AS stream
        FROM students
        WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
        UNION
        SELECT
          UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) AS class_level,
          TRIM(SUBSTRING(TRIM(stream), LENGTH(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) + 1)) AS stream
        FROM alevel_learners
        WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
      ) register_streams
      WHERE class_level IN ('S1','S2','S3','S4','S5','S6') AND stream <> ''
      ORDER BY FIELD(class_level, 'S1','S2','S3','S4','S5','S6'), stream
    `);

    const classes = ACCOUNTS_CLASSES.map((classLevel) => ({
      class_level: classLevel,
      streams: (rows || [])
        .filter((row) => row.class_level === classLevel)
        .map((row) => row.stream),
    })).filter((item) => item.streams.length > 0);

    return res.json({ classes, terms: ACCOUNTS_TERMS, current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts metadata error:", error);
    return res.status(500).json({ message: "Failed to load the Accounts register" });
  }
});

router.get("/funds-summary", async (req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    await ensureAccountsPeriodLedger(pool, currentPeriod);
    const term = currentPeriod.term;
    const year = currentPeriod.year;
    const [[summary]] = await pool.query(
      `SELECT
         COALESCE(SUM(COALESCE(amount_paid, 0)), 0) AS totalCollected,
         COALESCE(SUM(CASE WHEN residence_type = 'Day' THEN COALESCE(amount_paid, 0) ELSE 0 END), 0) AS dayCollected,
         COALESCE(SUM(CASE WHEN residence_type = 'Boarding' THEN COALESCE(amount_paid, 0) ELSE 0 END), 0) AS hostelCollected,
         COALESCE(SUM(opening_balance_snapshot), 0) AS openingBalance,
         COALESCE(SUM(opening_balance_snapshot + expected_amount_snapshot), 0) AS totalDue,
         COALESCE(SUM(GREATEST(opening_balance_snapshot + expected_amount_snapshot - COALESCE(amount_paid, 0), 0)), 0) AS outstandingBalance,
         SUM(CASE WHEN amount_paid > 0 THEN 1 ELSE 0 END) AS recordedEntries,
         SUM(CASE WHEN amount_paid = 0 THEN 1 ELSE 0 END) AS notPaidEntries,
         MAX(updated_at) AS updatedAt
       FROM accounts_learner_payments
       WHERE academic_year = ? AND term = ?`,
      [year, term]
    );

    return res.json({
      term,
      year,
      total_collected: Number(summary?.totalCollected || 0),
      day_collected: Number(summary?.dayCollected || 0),
      hostel_collected: Number(summary?.hostelCollected || 0),
      opening_balance: Number(summary?.openingBalance || 0),
      total_due: Number(summary?.totalDue || 0),
      outstanding_balance: Number(summary?.outstandingBalance || 0),
      recorded_entries: Number(summary?.recordedEntries || 0),
      not_paid_entries: Number(summary?.notPaidEntries || 0),
      updated_at: summary?.updatedAt || null,
      current_period: currentPeriod,
    });
  } catch (error) {
    console.error("Accounts funds summary error:", error);
    return res.status(500).json({ message: "Failed to load the funds summary" });
  }
});

router.get("/term-closing-summary", requireAccountsOwner, async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    await ensureAccountsPeriodLedger(pool, currentPeriod);
    res.set("Cache-Control", "private, no-store");

    const [summaryResult, staffResult] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) AS total_learners,
           SUM(CASE WHEN amount_paid IS NULL THEN 1 ELSE 0 END) AS untouched_learners,
           SUM(CASE WHEN amount_paid IS NOT NULL THEN 1 ELSE 0 END) AS updated_learners,
           COALESCE(SUM(COALESCE(amount_paid, 0)), 0) AS collections,
           COALESCE(SUM(opening_balance_snapshot), 0) AS carried_in,
           COALESCE(SUM(GREATEST(
             opening_balance_snapshot + expected_amount_snapshot - COALESCE(amount_paid, 0),
             0
           )), 0) AS outstanding_balance
         FROM accounts_learner_payments
         WHERE academic_year = ? AND term = ?`,
        [currentPeriod.year, currentPeriod.term]
      ),
      pool.query(
        `SELECT
           recorded_by_name,
           COUNT(*) AS transaction_count,
           COALESCE(SUM(CASE WHEN amount_change > 0 THEN amount_change ELSE 0 END), 0) AS collected,
           SUM(CASE WHEN transaction_type IN ('payment_corrected','payment_cleared') THEN 1 ELSE 0 END) AS corrections,
           MAX(created_at) AS last_activity_at
         FROM (${PAYMENT_ACTIVITY_SOURCE_SQL}) activity
         WHERE academic_year = ? AND term = ?
         GROUP BY recorded_by_name
         ORDER BY collected DESC, transaction_count DESC, recorded_by_name ASC`,
        [currentPeriod.year, currentPeriod.term]
      ),
    ]);

    const summary = summaryResult?.[0]?.[0] || {};
    const staff = staffResult?.[0] || [];

    return res.json({
      current_period: currentPeriod,
      summary: {
        total_learners: Number(summary?.total_learners || 0),
        untouched_learners: Number(summary?.untouched_learners || 0),
        updated_learners: Number(summary?.updated_learners || 0),
        collections: Number(summary?.collections || 0),
        carried_in: Number(summary?.carried_in || 0),
        outstanding_balance: Number(summary?.outstanding_balance || 0),
      },
      bursar_activity: (staff || []).map((row) => ({
        ...row,
        transaction_count: Number(row.transaction_count || 0),
        collected: Number(row.collected || 0),
        corrections: Number(row.corrections || 0),
      })),
    });
  } catch (error) {
    console.error("Accounts term closing summary error:", error);
    return res.status(500).json({ message: "Failed to load the term closing summary" });
  }
});

router.get("/recent-transactions", async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    res.set("Cache-Control", "private, no-store");

    const [rows] = await pool.query(`
      SELECT *
      FROM (
        ${PAYMENT_ACTIVITY_SOURCE_SQL}
      ) recent
      WHERE academic_year = ? AND term = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 5
    `, [currentPeriod.year, currentPeriod.term]);

    return res.json({ transactions: rows || [], current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts recent transactions error:", error);
    return res.status(500).json({ message: "Failed to load recent transactions" });
  }
});

router.get("/receipts", async (req, res) => {
  const search = String(req.query?.search || "").trim().slice(0, 80);
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const conditions = ["academic_year = ?", "term = ?"];
    const params = [currentPeriod.year, currentPeriod.term];
    if (search) {
      conditions.push("(learner_name LIKE ? OR recorded_by_name LIKE ? OR CONCAT('SPA-', academic_year, '-', source_code, LPAD(id, 6, '0')) LIKE ?)");
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const [rows] = await pool.query(
      `SELECT
         id,
         source_code,
         learner_level,
         learner_id,
         learner_name,
         class_level,
         stream,
         academic_year,
         term,
         residence_type,
         previous_amount,
         new_amount,
         amount_received,
         recorded_by_name,
         payment_date,
         created_at
       FROM (
         SELECT
           transaction_row.id,
           'T' AS source_code,
           transaction_row.learner_level,
           transaction_row.learner_id,
           transaction_row.learner_name_snapshot AS learner_name,
           transaction_row.class_level_snapshot AS class_level,
           transaction_row.stream_snapshot AS stream,
           transaction_row.academic_year,
           transaction_row.term,
           transaction_row.residence_type,
           transaction_row.previous_amount,
           transaction_row.new_amount,
           transaction_row.amount_change AS amount_received,
           transaction_row.recorded_by_name,
           DATE_FORMAT(COALESCE(transaction_row.payment_date, DATE(transaction_row.created_at)), '%Y-%m-%d') AS payment_date,
           transaction_row.created_at
         FROM accounts_payment_transactions transaction_row
         WHERE transaction_row.transaction_type = 'payment_added'
           AND transaction_row.amount_change > 0

         UNION ALL

         SELECT
           payment.id,
           'L' AS source_code,
           payment.learner_level,
           payment.learner_id,
           payment.learner_name_snapshot AS learner_name,
           payment.class_level_snapshot AS class_level,
           payment.stream_snapshot AS stream,
           payment.academic_year,
           payment.term,
           payment.residence_type,
           NULL AS previous_amount,
           payment.amount_paid AS new_amount,
           payment.amount_paid AS amount_received,
           COALESCE(staff.name, NULLIF(payment.updated_by, ''), 'Accounts Office') AS recorded_by_name,
           DATE_FORMAT(COALESCE(payment.last_payment_date, DATE(payment.updated_at)), '%Y-%m-%d') AS payment_date,
           payment.updated_at AS created_at
         FROM accounts_learner_payments payment
         LEFT JOIN accounts_users staff ON LOWER(staff.email) = LOWER(payment.updated_by)
         WHERE payment.amount_paid > 0
           AND NOT EXISTS (
             SELECT 1 FROM accounts_payment_transactions transaction_row
             WHERE transaction_row.learner_level = payment.learner_level
               AND transaction_row.learner_id = payment.learner_id
               AND transaction_row.academic_year = payment.academic_year
               AND transaction_row.term = payment.term
           )
       ) receipt_rows
       WHERE ${conditions.join(" AND ")}
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      params
    );
    return res.json({
      receipts: (rows || []).map((row) => ({
        ...row,
        receipt_number: `SPA-${row.academic_year}-${row.source_code}${String(row.id).padStart(6, "0")}`,
      })),
      current_period: currentPeriod,
    });
  } catch (error) {
    console.error("Accounts receipts error:", error);
    return res.status(500).json({ message: "Failed to load Accounts receipts" });
  }
});

router.get("/reconciliation", requireAccountsOwner, async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const today = getKampalaDateString();
    const [systemResult, historyResult] = await Promise.all([
      pool.query(
        `SELECT
           COALESCE(SUM(amount_change), 0) AS amount,
           SUM(CASE WHEN transaction_type = 'payment_added' AND amount_change > 0 THEN 1 ELSE 0 END) AS transaction_count
         FROM accounts_payment_transactions
         WHERE academic_year = ? AND term = ?
           AND COALESCE(payment_date, DATE(created_at)) = ?`,
        [currentPeriod.year, currentPeriod.term, today]
      ),
      pool.query(
        `SELECT
           id,
           DATE_FORMAT(reconciliation_date, '%Y-%m-%d') AS reconciliation_date,
           academic_year,
           term,
           system_amount,
           actual_amount,
           variance,
           transaction_count,
           note,
           reconciled_by,
           created_at,
           updated_at
         FROM accounts_reconciliations
         WHERE academic_year = ? AND term = ?
         ORDER BY reconciliation_date DESC, id DESC
         LIMIT 30`,
        [currentPeriod.year, currentPeriod.term]
      ),
    ]);
    const system = systemResult?.[0]?.[0] || {};
    const history = historyResult?.[0] || [];
    const todayEntry = history.find((row) => String(row.reconciliation_date).slice(0, 10) === today) || null;
    return res.json({
      current_period: currentPeriod,
      today,
      system_amount: Number(system?.amount || 0),
      transaction_count: Number(system?.transaction_count || 0),
      today_entry: todayEntry,
      history: history || [],
    });
  } catch (error) {
    console.error("Accounts reconciliation load error:", error);
    return res.status(500).json({ message: "Failed to load reconciliation records" });
  }
});

router.post("/reconciliation", requireAccountsOwner, async (req, res) => {
  const reconciliationDate = String(req.body?.date || "").trim();
  const actualAmount = parseMoneyAmount(req.body?.actual_amount);
  const note = normalizeAccountsReason(req.body?.note);
  if (!isValidIsoDate(reconciliationDate) || actualAmount === null) {
    return res.status(400).json({ message: "Choose a valid date and enter the counted amount" });
  }
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    if (reconciliationDate > getKampalaDateString()) {
      return res.status(400).json({ message: "A future date cannot be reconciled" });
    }
    const [[system]] = await pool.query(
      `SELECT
         COALESCE(SUM(amount_change), 0) AS amount,
         SUM(CASE WHEN transaction_type = 'payment_added' AND amount_change > 0 THEN 1 ELSE 0 END) AS transaction_count
       FROM accounts_payment_transactions
       WHERE academic_year = ? AND term = ?
         AND COALESCE(payment_date, DATE(created_at)) = ?`,
      [currentPeriod.year, currentPeriod.term, reconciliationDate]
    );
    const systemAmount = Number(system?.amount || 0);
    const variance = Number((actualAmount - systemAmount).toFixed(2));
    const actor = String(req.accountsAdmin?.name || req.accountsAdmin?.username || "Accounts Owner").slice(0, 160);
    await pool.query(
      `INSERT INTO accounts_reconciliations
        (reconciliation_date, academic_year, term, system_amount, actual_amount,
         variance, transaction_count, note, reconciled_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         system_amount = VALUES(system_amount),
         actual_amount = VALUES(actual_amount),
         variance = VALUES(variance),
         transaction_count = VALUES(transaction_count),
         note = VALUES(note),
         reconciled_by = VALUES(reconciled_by)`,
      [reconciliationDate, currentPeriod.year, currentPeriod.term, systemAmount, actualAmount, variance, Number(system?.transaction_count || 0), note || null, actor]
    );
    try {
      await logAccountsAudit(req, "RECONCILIATION", `Reconciled ${reconciliationDate}; variance UGX ${variance}`);
    } catch (auditError) {
      console.error("Accounts reconciliation audit log error:", auditError);
    }
    return res.json({ success: true, system_amount: systemAmount, actual_amount: actualAmount, variance });
  } catch (error) {
    console.error("Accounts reconciliation save error:", error);
    return res.status(500).json({ message: "Failed to save reconciliation" });
  }
});

router.get("/correction-inbox", requireAccountsOwner, async (req, res) => {
  const status = String(req.query?.status || "open").toLowerCase();
  const selectedStatus = ["open", "reviewed", "all"].includes(status) ? status : "open";
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const params = [currentPeriod.year, currentPeriod.term];
    const statusSql = selectedStatus === "all" ? "" : "AND review_status = ?";
    if (selectedStatus !== "all") params.push(selectedStatus);
    const [rows] = await pool.query(
      `SELECT
         id,
         learner_level,
         learner_id,
         learner_name_snapshot AS learner_name,
         class_level_snapshot AS class_level,
         stream_snapshot AS stream,
         previous_amount,
         new_amount,
         amount_change,
         transaction_type,
         recorded_by_name,
         reason,
         review_status,
         reviewed_by,
         reviewed_at,
         review_note,
         created_at
       FROM accounts_payment_transactions
       WHERE academic_year = ? AND term = ?
         AND transaction_type IN ('payment_corrected','payment_cleared')
         ${statusSql}
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      params
    );
    return res.json({ corrections: rows || [], status: selectedStatus, current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts correction inbox error:", error);
    return res.status(500).json({ message: "Failed to load correction inbox" });
  }
});

router.patch("/correction-inbox/:id/review", requireAccountsOwner, async (req, res) => {
  const correctionId = Number(req.params.id);
  const reviewNote = normalizeAccountsReason(req.body?.note);
  if (!Number.isInteger(correctionId) || correctionId <= 0) {
    return res.status(400).json({ message: "Choose a valid correction" });
  }
  try {
    await ensureAccountsSchemaReady();
    const actor = String(req.accountsAdmin?.name || req.accountsAdmin?.username || "Accounts Owner").slice(0, 160);
    const [result] = await pool.query(
      `UPDATE accounts_payment_transactions
       SET review_status = 'reviewed', reviewed_by = ?, reviewed_at = NOW(), review_note = ?
       WHERE id = ? AND review_status = 'open'
         AND transaction_type IN ('payment_corrected','payment_cleared')`,
      [actor, reviewNote || null, correctionId]
    );
    if (!result.affectedRows) return res.status(404).json({ message: "Correction record not found" });
    try {
      await logAccountsAudit(req, "CORRECTION_REVIEW", `Reviewed payment correction ${correctionId}${reviewNote ? `; note: ${reviewNote}` : ""}`, correctionId);
    } catch (auditError) {
      console.error("Accounts correction review audit log error:", auditError);
    }
    return res.json({ success: true });
  } catch (error) {
    console.error("Accounts correction review error:", error);
    return res.status(500).json({ message: "Failed to review correction" });
  }
});

router.get("/arrears-aging", requireAccountsOwner, async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    await ensureAccountsPeriodLedger(pool, currentPeriod);
    const [rows] = await pool.query(
      `SELECT
         learner_level,
         learner_id,
         learner_name_snapshot,
         class_level_snapshot,
         stream_snapshot,
         residence_type,
         academic_year,
         term,
         expected_amount_snapshot,
         opening_balance_snapshot,
         amount_paid
       FROM accounts_learner_payments
       WHERE academic_year < ?
          OR (academic_year = ? AND FIELD(term, 'Term 1','Term 2','Term 3') <= FIELD(?, 'Term 1','Term 2','Term 3'))
       ORDER BY learner_level, learner_id, academic_year, FIELD(term, 'Term 1','Term 2','Term 3')`,
      [currentPeriod.year, currentPeriod.year, currentPeriod.term]
    );
    return res.json({ ...buildAccountsArrearsAging(rows || [], currentPeriod), current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts arrears aging error:", error);
    return res.status(500).json({ message: "Failed to calculate arrears aging" });
  }
});

router.get("/fee-change-history", requireAccountsOwner, async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const [rows] = await pool.query(
      `SELECT *
       FROM accounts_fee_setting_history
       ORDER BY created_at DESC, id DESC
       LIMIT 100`
    );
    return res.json({ changes: rows || [] });
  } catch (error) {
    console.error("Accounts fee history error:", error);
    return res.status(500).json({ message: "Failed to load fee-change history" });
  }
});

router.get("/insights/today", async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    res.set("Cache-Control", "private, no-store");
    const today = getKampalaDateString();
    const [[summary]] = await pool.query(
      `SELECT
         COUNT(*) AS transaction_count,
         COALESCE(SUM(CASE WHEN amount_change > 0 THEN amount_change ELSE 0 END), 0) AS collected,
         COALESCE(SUM(CASE WHEN residence_type = 'Day' AND amount_change > 0 THEN amount_change ELSE 0 END), 0) AS day_collected,
         COALESCE(SUM(CASE WHEN residence_type = 'Boarding' AND amount_change > 0 THEN amount_change ELSE 0 END), 0) AS hostel_collected,
         SUM(CASE WHEN transaction_type IN ('payment_corrected','payment_cleared') THEN 1 ELSE 0 END) AS corrections,
         MAX(created_at) AS latest_at
       FROM (${PAYMENT_ACTIVITY_SOURCE_SQL}) activity
       WHERE academic_year = ? AND term = ?
         AND payment_date = ?`,
      [currentPeriod.year, currentPeriod.term, today]
    );

    return res.json({
      transaction_count: Number(summary?.transaction_count || 0),
      collected: Number(summary?.collected || 0),
      day_collected: Number(summary?.day_collected || 0),
      hostel_collected: Number(summary?.hostel_collected || 0),
      corrections: Number(summary?.corrections || 0),
      latest_at: summary?.latest_at || null,
      current_period: currentPeriod,
    });
  } catch (error) {
    console.error("Accounts today collections error:", error);
    return res.status(500).json({ message: "Failed to load today's collections" });
  }
});

router.get("/insights/outstanding", async (req, res) => {
  const classLevel = normalizeAccountsClass(req.query?.class_level);
  const stream = String(req.query?.stream || "").trim();
  const search = String(req.query?.search || "").trim().slice(0, 80);

  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const conditions = [
      "academic_year = ?",
      "term = ?",
      "opening_balance_snapshot + expected_amount_snapshot > COALESCE(amount_paid, 0)",
    ];
    const params = [currentPeriod.year, currentPeriod.term];
    if (classLevel) {
      conditions.push("class_level_snapshot = ?");
      params.push(classLevel);
    }
    if (stream) {
      conditions.push("LOWER(stream_snapshot) = LOWER(?)");
      params.push(stream);
    }
    if (search) {
      conditions.push("learner_name_snapshot LIKE ?");
      params.push(`%${search}%`);
    }
    res.set("Cache-Control", "private, no-store");
    const [rows] = await pool.query(
      `SELECT
         learner_level,
         learner_id,
         learner_name_snapshot AS learner_name,
         class_level_snapshot AS class_level,
         stream_snapshot AS stream,
         residence_type,
         expected_amount_snapshot AS expected_amount,
         opening_balance_snapshot AS opening_balance,
         opening_balance_snapshot + expected_amount_snapshot AS total_due,
         COALESCE(amount_paid, 0) AS amount_paid,
         GREATEST(opening_balance_snapshot + expected_amount_snapshot - COALESCE(amount_paid, 0), 0) AS balance,
         updated_at,
         COUNT(*) OVER() AS total_learners,
         SUM(GREATEST(opening_balance_snapshot + expected_amount_snapshot - COALESCE(amount_paid, 0), 0)) OVER() AS total_balance
       FROM accounts_learner_payments
       WHERE ${conditions.join(" AND ")}
       ORDER BY balance DESC, learner_name_snapshot ASC
       LIMIT 50`,
      params
    );

    return res.json({
      learners: rows || [],
      summary: {
        learners: Number(rows?.[0]?.total_learners || 0),
        total_balance: Number(rows?.[0]?.total_balance || 0),
      },
      current_period: currentPeriod,
    });
  } catch (error) {
    console.error("Accounts outstanding balances error:", error);
    return res.status(500).json({ message: "Failed to load outstanding balances" });
  }
});

router.get("/transactions", async (req, res) => {
  const search = String(req.query?.search || "").trim().slice(0, 80);
  const classLevel = normalizeAccountsClass(req.query?.class_level);
  const stream = String(req.query?.stream || "").trim();

  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const conditions = ["academic_year = ?", "term = ?"];
    const params = [currentPeriod.year, currentPeriod.term];
    if (search) {
      conditions.push("(learner_name LIKE ? OR recorded_by_name LIKE ?)");
      params.push(`%${search}%`, `%${search}%`);
    }
    if (classLevel) {
      conditions.push("class_level = ?");
      params.push(classLevel);
    }
    if (stream) {
      conditions.push("LOWER(stream) = LOWER(?)");
      params.push(stream);
    }
    res.set("Cache-Control", "private, no-store");
    const [rows] = await pool.query(
      `SELECT *
       FROM (${PAYMENT_ACTIVITY_SOURCE_SQL}) activity
       WHERE ${conditions.join(" AND ")}
       ORDER BY created_at DESC, id DESC
       LIMIT 50`,
      params
    );
    return res.json({ transactions: rows || [], current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts transaction search error:", error);
    return res.status(500).json({ message: "Failed to search transactions" });
  }
});

router.get("/insights/corrections", async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    res.set("Cache-Control", "private, no-store");
    const [rows] = await pool.query(
      `SELECT
         id,
         learner_level,
         learner_id,
         learner_name_snapshot AS learner_name,
         class_level_snapshot AS class_level,
         stream_snapshot AS stream,
         academic_year,
         term,
         previous_amount,
         new_amount,
         amount_change,
         transaction_type,
         recorded_by_name,
         reason,
         review_status,
         reviewed_by,
         reviewed_at,
         review_note,
         created_at
       FROM accounts_payment_transactions
       WHERE transaction_type IN ('payment_corrected','payment_cleared')
         AND review_status = 'open'
         AND academic_year = ? AND term = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 10`,
      [currentPeriod.year, currentPeriod.term]
    );
    return res.json({ corrections: rows || [], current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts correction alerts error:", error);
    return res.status(500).json({ message: "Failed to load correction alerts" });
  }
});

router.get("/insights/bursar-activity", async (_req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    res.set("Cache-Control", "private, no-store");
    const { startEpoch, endEpoch } = getKampalaDayEpochRange();
    const [rows] = await pool.query(
      `SELECT
         recorded_by_name,
         COUNT(*) AS transaction_count,
         COALESCE(SUM(CASE WHEN amount_change > 0 THEN amount_change ELSE 0 END), 0) AS collected,
         SUM(CASE WHEN transaction_type IN ('payment_corrected','payment_cleared') THEN 1 ELSE 0 END) AS corrections,
         MAX(created_at) AS last_activity_at
       FROM (${PAYMENT_ACTIVITY_SOURCE_SQL}) activity
       WHERE academic_year = ? AND term = ?
         AND UNIX_TIMESTAMP(created_at) >= ? AND UNIX_TIMESTAMP(created_at) < ?
       GROUP BY recorded_by_name
       ORDER BY collected DESC, transaction_count DESC, recorded_by_name ASC`,
      [currentPeriod.year, currentPeriod.term, startEpoch, endEpoch]
    );
    return res.json({ staff: rows || [], current_period: currentPeriod });
  } catch (error) {
    console.error("Accounts bursar activity error:", error);
    return res.status(500).json({ message: "Failed to load bursar activity" });
  }
});

router.get("/insights/fees-update-tracker", requireAccountsOwner, async (req, res) => {
  try {
    await ensureAccountsSchemaReady();
    const period = await loadCurrentAccountsPeriod();
    res.set("Cache-Control", "private, no-store");
    const [rows] = await pool.query(
      `SELECT
         active_register.learner_level,
         active_register.learner_id,
         active_register.learner_name,
         active_register.class_level,
         active_register.stream,
         CASE WHEN payments.amount_paid IS NULL THEN 0 ELSE 1 END AS is_updated,
         payments.amount_paid,
         COALESCE(staff.name, NULLIF(payments.updated_by, '')) AS updated_by,
         payments.updated_at
       FROM (
         SELECT
           'O_LEVEL' AS learner_level,
           id AS learner_id,
           name AS learner_name,
           UPPER(TRIM(class_level)) AS class_level,
           TRIM(stream) AS stream
         FROM students
         WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
           AND UPPER(TRIM(class_level)) IN ('S1','S2','S3','S4')

         UNION ALL

         SELECT
           'A_LEVEL' AS learner_level,
           id AS learner_id,
           TRIM(CONCAT_WS(' ', first_name, NULLIF(last_name, ''))) AS learner_name,
           UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) AS class_level,
           TRIM(SUBSTRING(TRIM(stream), LENGTH(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) + 1)) AS stream
         FROM alevel_learners
         WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
           AND UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) IN ('S5','S6')
       ) active_register
       LEFT JOIN accounts_learner_payments payments
         ON payments.learner_level = active_register.learner_level
        AND payments.learner_id = active_register.learner_id
        AND payments.academic_year = ?
        AND payments.term = ?
       LEFT JOIN accounts_users staff
         ON LOWER(staff.email) = LOWER(payments.updated_by)
       WHERE active_register.stream <> ''
       ORDER BY FIELD(active_register.class_level, 'S1','S2','S3','S4','S5','S6'),
         active_register.stream, active_register.learner_name, active_register.learner_id`,
      [period.year, period.term]
    );

    return res.json({
      term: period.term,
      year: period.year,
      current_period: period,
      ...buildFeesUpdateTracker(rows || []),
    });
  } catch (error) {
    console.error("Accounts fees update tracker error:", error);
    return res.status(500).json({ message: "Failed to load the fees update tracker" });
  }
});

router.get("/learners", async (req, res) => {
  const requestedScope = parseScope(req.query);
  if (!requestedScope) {
    return res.status(400).json({ message: "Class, stream, term and year are required" });
  }

  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod();
    const scope = {
      ...requestedScope,
      term: currentPeriod.term,
      year: currentPeriod.year,
    };
    const learners = await loadScopedLearners(pool, scope.classLevel, scope.stream);
    await ensureAccountsLedgerRows(pool, currentPeriod, learners);
    const learnerLevel = getLearnerLevelForClass(scope.classLevel);

    const [[feeSetting]] = await pool.query(
      `SELECT day_amount, boarding_amount, updated_at
       FROM accounts_fee_settings
       WHERE academic_year = ? AND term = ? AND class_level = ? AND stream = ?
       LIMIT 1`,
      [scope.year, scope.term, scope.classLevel, scope.stream]
    );

    const [paymentRows] = await pool.query(
      `SELECT
         alp.learner_id,
         alp.residence_type,
         alp.expected_amount_snapshot,
         alp.opening_balance_snapshot,
         alp.amount_paid,
         DATE_FORMAT(alp.last_payment_date, '%Y-%m-%d') AS last_payment_date,
         alp.row_version,
         COALESCE(staff.name, alp.updated_by) AS updated_by,
         alp.updated_at
       FROM accounts_learner_payments alp
       LEFT JOIN accounts_users staff
         ON LOWER(staff.email) = LOWER(alp.updated_by)
       WHERE alp.learner_level = ? AND alp.academic_year = ? AND alp.term = ?
         AND alp.class_level_snapshot = ? AND alp.stream_snapshot = ?`,
      [learnerLevel, scope.year, scope.term, scope.classLevel, scope.stream]
    );
    const paymentsByLearner = new Map(
      (paymentRows || []).map((row) => [Number(row.learner_id), row])
    );

    const result = learners.map((learner) => {
      const payment = paymentsByLearner.get(Number(learner.id));
      return {
        ...learner,
        residence_type: payment?.residence_type || "Day",
        expected_amount: payment?.expected_amount_snapshot ?? null,
        opening_balance: Number(payment?.opening_balance_snapshot || 0),
        total_due: Number(payment?.opening_balance_snapshot || 0) + Number(payment?.expected_amount_snapshot || 0),
        amount_paid: payment?.amount_paid ?? null,
        last_payment_date: payment?.last_payment_date || null,
        row_version: Number(payment?.row_version || 1),
        payment_updated_by: payment?.updated_by || null,
        payment_updated_at: payment?.updated_at || null,
      };
    });

    const totalPaid = result.reduce((sum, row) => sum + Number(row.amount_paid || 0), 0);
    return res.json({
      ...scope,
      current_period: currentPeriod,
      learners: result,
      fee_setting: feeSetting || null,
      summary: {
        learners: result.length,
        recorded: result.filter((row) => row.amount_paid !== null).length,
        total_paid: Number(totalPaid.toFixed(2)),
      },
    });
  } catch (error) {
    console.error("Accounts learners error:", error);
    return res.status(500).json({ message: "Failed to load learner accounts" });
  }
});

router.get("/learners/:learnerLevel/:learnerId/payment-history", async (req, res) => {
  const learnerLevel = String(req.params?.learnerLevel || "").trim().toUpperCase();
  const learnerId = Number(req.params?.learnerId);
  if (!["O_LEVEL", "A_LEVEL"].includes(learnerLevel) || !Number.isInteger(learnerId) || learnerId < 1) {
    return res.status(400).json({ message: "Choose a valid learner" });
  }

  try {
    await ensureAccountsSchemaReady();

    let learner;
    if (learnerLevel === "A_LEVEL") {
      // Some older A-Level registers predate registration timestamps. Detect
      // the column so payment history remains available on those deployments.
      const [[createdAtColumn]] = await pool.query(`
        SELECT COUNT(*) AS count
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'alevel_learners'
          AND COLUMN_NAME = 'created_at'
      `);
      const addedAtExpression = Number(createdAtColumn?.count || 0) > 0
        ? "created_at"
        : "NULL";
      const [[row]] = await pool.query(
        `SELECT
           id,
           TRIM(CONCAT_WS(' ', first_name, NULLIF(last_name, ''))) AS learner_name,
           gender,
           UPPER(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) AS class_level,
           TRIM(SUBSTRING(TRIM(stream), LENGTH(SUBSTRING_INDEX(TRIM(stream), ' ', 1)) + 1)) AS stream,
           ${addedAtExpression} AS added_at
         FROM alevel_learners
         WHERE id = ?
         LIMIT 1`,
        [learnerId]
      );
      learner = row;
    } else {
      const [[row]] = await pool.query(
        `SELECT
           id,
           name AS learner_name,
           gender,
           class_level,
           stream,
           created_at AS added_at
         FROM students
         WHERE id = ?
         LIMIT 1`,
        [learnerId]
      );
      learner = row;
    }

    if (!learner) {
      return res.status(404).json({ message: "Learner not found" });
    }

    const [history] = await pool.query(
      `SELECT
         alp.id,
         alp.academic_year AS academic_year,
         alp.term,
         alp.class_level_snapshot AS class_level,
         alp.stream_snapshot AS stream,
         alp.residence_type AS section,
         alp.expected_amount_snapshot AS expected_amount,
         alp.opening_balance_snapshot AS opening_balance,
         alp.opening_balance_snapshot + alp.expected_amount_snapshot AS total_due,
         alp.amount_paid,
         DATE_FORMAT(alp.last_payment_date, '%Y-%m-%d') AS last_payment_date,
         COALESCE(staff.name, alp.updated_by) AS saved_by,
         alp.created_at AS added_at,
         alp.updated_at AS updated_at
       FROM accounts_learner_payments alp
       LEFT JOIN accounts_users staff
         ON LOWER(staff.email) = LOWER(alp.updated_by)
       WHERE alp.learner_level = ? AND alp.learner_id = ?
       ORDER BY alp.academic_year DESC,
         FIELD(alp.term, 'Term 3', 'Term 2', 'Term 1') DESC,
         alp.updated_at DESC`,
      [learnerLevel, learnerId]
    );

    const totalPaid = (history || []).reduce(
      (sum, row) => sum + Number(row.amount_paid || 0),
      0
    );

    return res.json({
      learner: {
        ...learner,
        learner_level: learnerLevel,
      },
      history: history || [],
      summary: {
        records: history?.length || 0,
        total_paid: Number(totalPaid.toFixed(2)),
      },
    });
  } catch (error) {
    console.error("Accounts learner payment history error:", error);
    return res.status(500).json({ message: "Failed to load learner payment history" });
  }
});

router.put("/fee-settings", requireAccountsOwner, async (req, res) => {
  const scope = parseScope(req.body);
  const dayAmount = parseMoneyAmount(req.body?.day_amount);
  const boardingAmount = parseMoneyAmount(req.body?.boarding_amount);
  const changeReason = normalizeAccountsReason(req.body?.change_reason);
  const confirmedChange = req.body?.confirm_fee_change === true;
  if (!scope || dayAmount === null || boardingAmount === null) {
    return res.status(400).json({ message: "Enter valid Day and Boarding term amounts" });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod(connection);
    if (!accountsPeriodMatches(scope, currentPeriod)) {
      return sendAccountsPeriodChanged(res, currentPeriod);
    }
    if (currentPeriod.is_read_only && !hasAccountsOwnerRole(req)) {
      return sendAccountsPeriodClosed(res, currentPeriod);
    }
    const closedPeriodOverride = currentPeriod.is_read_only && hasAccountsOwnerRole(req);

    const [[existingFeeSetting]] = await connection.query(
      `SELECT day_amount, boarding_amount
       FROM accounts_fee_settings
       WHERE academic_year = ? AND term = ? AND class_level = ? AND stream = ?
       LIMIT 1`,
      [scope.year, scope.term, scope.classLevel, scope.stream]
    );
    const [[paymentActivity]] = await connection.query(
      `SELECT
         COUNT(*) AS learner_count,
         SUM(CASE WHEN amount_paid IS NOT NULL THEN 1 ELSE 0 END) AS recorded_count
       FROM accounts_learner_payments
       WHERE academic_year = ? AND term = ?
         AND class_level_snapshot = ? AND stream_snapshot = ?`,
      [scope.year, scope.term, scope.classLevel, scope.stream]
    );
    const feeChanged = Boolean(existingFeeSetting) && (
      Number(existingFeeSetting.day_amount) !== Number(dayAmount) ||
      Number(existingFeeSetting.boarding_amount) !== Number(boardingAmount)
    );
    const recordedCount = Number(paymentActivity?.recorded_count || 0);

    if (feeChanged && (!confirmedChange || !isValidAccountsReason(changeReason))) {
      return res.status(409).json({
        code: "ACCOUNTS_FEE_CHANGE_CONFIRMATION_REQUIRED",
        message: "Confirm the new fee rates and explain why the existing setup is changing.",
        details: {
          previous_day_amount: Number(existingFeeSetting.day_amount || 0),
          previous_boarding_amount: Number(existingFeeSetting.boarding_amount || 0),
          new_day_amount: dayAmount,
          new_boarding_amount: boardingAmount,
          affected_learners: Number(paymentActivity?.learner_count || 0),
          recorded_learners: recordedCount,
        },
      });
    }

    await connection.beginTransaction();
    transactionStarted = true;
    await connection.query(
      `INSERT INTO accounts_fee_settings
        (academic_year, term, class_level, stream, day_amount, boarding_amount, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         day_amount = VALUES(day_amount),
         boarding_amount = VALUES(boarding_amount),
         updated_by = VALUES(updated_by)`,
      [
        scope.year,
        scope.term,
        scope.classLevel,
        scope.stream,
        dayAmount,
        boardingAmount,
        req.accountsAdmin?.username || "accounts",
      ]
    );

    const learners = await loadScopedLearners(connection, scope.classLevel, scope.stream);
    await ensureAccountsLedgerRows(connection, currentPeriod, learners);
    if (!existingFeeSetting || feeChanged) {
      await connection.query(
        `UPDATE accounts_learner_payments
         SET expected_amount_snapshot = CASE
           WHEN residence_type = 'Boarding' THEN ?
           ELSE ?
         END,
         row_version = row_version + 1
         WHERE academic_year = ? AND term = ?
           AND class_level_snapshot = ? AND stream_snapshot = ?`,
        [boardingAmount, dayAmount, scope.year, scope.term, scope.classLevel, scope.stream]
      );
    }

    if (!existingFeeSetting || feeChanged) {
      await connection.query(
        `INSERT INTO accounts_fee_setting_history
          (academic_year, term, class_level, stream, previous_day_amount,
           previous_boarding_amount, new_day_amount, new_boarding_amount,
           affected_learner_count, changed_by, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          scope.year,
          scope.term,
          scope.classLevel,
          scope.stream,
          existingFeeSetting?.day_amount ?? null,
          existingFeeSetting?.boarding_amount ?? null,
          dayAmount,
          boardingAmount,
          Number(paymentActivity?.learner_count || learners.length || 0),
          String(req.accountsAdmin?.name || req.accountsAdmin?.username || "Accounts Owner").slice(0, 160),
          existingFeeSetting ? changeReason : "Initial fee setup",
        ]
      );
    }

    await connection.commit();
    transactionStarted = false;

    try {
      await logAccountsAudit(
        req,
        "UPDATE_FEE_SETTING",
        `${existingFeeSetting ? "Updated" : "Configured"} ${scope.classLevel} ${scope.stream} fees for ${scope.term} ${scope.year}` +
          (feeChanged ? `; reason: ${changeReason}` : "") +
          (closedPeriodOverride ? "; Accounts Owner closed-period override" : "")
      );
    } catch (auditError) {
      console.error("Accounts fee setting audit log error:", auditError);
    }
    return res.json({ success: true, day_amount: dayAmount, boarding_amount: boardingAmount });
  } catch (error) {
    if (transactionStarted) await connection.rollback().catch(() => {});
    console.error("Accounts fee setting error:", error);
    return res.status(500).json({ message: "Failed to save fee settings" });
  } finally {
    connection.release();
  }
});

router.put("/payments/batch", async (req, res) => {
  const scope = parseScope(req.body);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const correctionReason = normalizeAccountsReason(req.body?.correction_reason);
  if (!scope || rows.length === 0 || rows.length > 500) {
    return res.status(400).json({ message: "Choose a valid register and at least one learner" });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await ensureAccountsSchemaReady();
    const currentPeriod = await loadCurrentAccountsPeriod(connection);
    if (!accountsPeriodMatches(scope, currentPeriod)) {
      return sendAccountsPeriodChanged(res, currentPeriod);
    }
    if (currentPeriod.is_read_only && !hasAccountsOwnerRole(req)) {
      return sendAccountsPeriodClosed(res, currentPeriod);
    }
    const closedPeriodOverride = currentPeriod.is_read_only && hasAccountsOwnerRole(req);
    const [[feeSetting]] = await connection.query(
      `SELECT day_amount, boarding_amount
       FROM accounts_fee_settings
       WHERE academic_year = ? AND term = ? AND class_level = ? AND stream = ?
       LIMIT 1`,
      [scope.year, scope.term, scope.classLevel, scope.stream]
    );
    if (!feeSetting) {
      return res.status(409).json({ message: "Save the Day and Boarding fee setup for this stream first" });
    }

    const scopedLearners = await loadScopedLearners(connection, scope.classLevel, scope.stream);
    await ensureAccountsLedgerRows(connection, currentPeriod, scopedLearners);
    const learnersById = new Map(scopedLearners.map((row) => [Number(row.id), row]));
    const learnerLevel = getLearnerLevelForClass(scope.classLevel);
    const actorName = String(
      req.accountsAdmin?.name || req.accountsAdmin?.username || "Accounts User"
    ).trim().slice(0, 100);
    const actorId = Number(req.accountsAdmin?.id);
    const actorRole = String(req.accountsAdmin?.role || "accounts_user").slice(0, 40);
    const postingDate = getKampalaDateString();
    const normalizedRows = rows.map((row) => {
      const learnerId = Number(row?.learner_id);
      const learner = learnersById.get(learnerId);
      const residenceType = normalizeResidenceType(row?.residence_type);
      const amountPaid = parseMoneyAmount(row?.amount_paid, { nullable: true });
      const rowVersion = Number(row?.row_version);
      const requestedPaymentDate = String(row?.payment_date || "").trim();
      const paymentDate = requestedPaymentDate || postingDate;
      if (
        !learner ||
        !residenceType ||
        !Number.isInteger(rowVersion) ||
        rowVersion < 1 ||
        (row?.amount_paid !== "" && row?.amount_paid != null && amountPaid === null)
      ) {
        throw new Error("INVALID_PAYMENT_ROW");
      }
      if (!isValidIsoDate(paymentDate) || paymentDate > postingDate) {
        throw createAccountsRouteError("ACCOUNTS_PAYMENT_DATE_INVALID", {
          learner_id: learnerId,
          learner_name: learner?.learner_name || "Learner",
          payment_date: requestedPaymentDate,
        });
      }
      return {
        learner,
        residenceType,
        amountPaid,
        paymentDate,
        rowVersion,
        expectedAmount: Number(
          residenceType === "Boarding" ? feeSetting.boarding_amount : feeSetting.day_amount
        ),
      };
    });
    if (new Set(normalizedRows.map((row) => Number(row.learner.id))).size !== normalizedRows.length) {
      throw new Error("INVALID_PAYMENT_ROW");
    }

    await connection.beginTransaction();
    transactionStarted = true;
    const learnerIds = normalizedRows.map((row) => Number(row.learner.id));
    const [existingPaymentRows] = await connection.query(
      `SELECT learner_id, learner_name_snapshot, residence_type, amount_paid,
         opening_balance_snapshot, expected_amount_snapshot, last_payment_date, row_version
       FROM accounts_learner_payments
       WHERE learner_level = ?
         AND academic_year = ?
         AND term = ?
         AND learner_id IN (?)
       FOR UPDATE`,
      [learnerLevel, scope.year, scope.term, learnerIds]
    );
    const previousPayments = new Map((existingPaymentRows || []).map((row) => [
      Number(row.learner_id),
      {
        amountPaid: row.amount_paid === null ? null : Number(row.amount_paid),
        openingBalance: Number(row.opening_balance_snapshot || 0),
        expectedAmount: Number(row.expected_amount_snapshot || 0),
        rowVersion: Number(row.row_version || 1),
        residenceType: row.residence_type,
        learnerName: row.learner_name_snapshot,
      },
    ]));

    const conflicts = normalizedRows.filter((row) => {
      const current = previousPayments.get(Number(row.learner.id));
      return !current || isAccountsRowVersionStale(row.rowVersion, current.rowVersion);
    });
    if (conflicts.length) {
      throw createAccountsRouteError("ACCOUNTS_ROW_CONFLICT", {
        learners: conflicts.map((row) => ({
          learner_id: Number(row.learner.id),
          learner_name: row.learner.learner_name,
          amount_paid: previousPayments.get(Number(row.learner.id))?.amountPaid ?? null,
          residence_type: previousPayments.get(Number(row.learner.id))?.residenceType || "Day",
          row_version: previousPayments.get(Number(row.learner.id))?.rowVersion || 1,
        })),
      });
    }

    for (const row of normalizedRows) {
      const current = previousPayments.get(Number(row.learner.id));
      const totalDue = Math.max(0, current.openingBalance + row.expectedAmount);
      const overpayment = row.amountPaid == null
        ? 0
        : getAccountsOverpayment(row.amountPaid, totalDue);
      if (overpayment > 0) {
        throw createAccountsRouteError("ACCOUNTS_OVERPAYMENT", {
          learner_id: Number(row.learner.id),
          learner_name: row.learner.learner_name,
          amount_paid: row.amountPaid,
          total_due: totalDue,
          overpayment,
        });
      }

      const transaction = buildPaymentTransaction(current.amountPaid, row.amountPaid);
      const isCorrection = ["payment_corrected", "payment_cleared"].includes(transaction?.type);
      if (isCorrection && !hasAccountsOwnerRole(req)) {
        throw createAccountsRouteError("ACCOUNTS_CORRECTION_OWNER_REQUIRED", {
          learner_id: Number(row.learner.id),
          learner_name: row.learner.learner_name,
        });
      }
      if (isCorrection && !isValidAccountsReason(correctionReason)) {
        throw createAccountsRouteError("ACCOUNTS_CORRECTION_REASON_REQUIRED", {
          learner_id: Number(row.learner.id),
          learner_name: row.learner.learner_name,
        });
      }
    }

    for (const row of normalizedRows) {
      const current = previousPayments.get(Number(row.learner.id));
      const previousAmount = current.amountPaid;
      const transaction = buildPaymentTransaction(previousAmount, row.amountPaid);
      const isPaymentAdded = transaction?.type === "payment_added";
      const transactionPaymentDate = isPaymentAdded ? row.paymentDate : postingDate;

      await connection.query(
        `INSERT INTO accounts_learner_payments
          (learner_level, learner_id, learner_name_snapshot, class_level_snapshot,
           stream_snapshot, academic_year, term, residence_type,
           expected_amount_snapshot, amount_paid, last_payment_date, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           learner_name_snapshot = VALUES(learner_name_snapshot),
           class_level_snapshot = VALUES(class_level_snapshot),
           stream_snapshot = VALUES(stream_snapshot),
           residence_type = VALUES(residence_type),
           expected_amount_snapshot = VALUES(expected_amount_snapshot),
           amount_paid = VALUES(amount_paid),
           last_payment_date = COALESCE(VALUES(last_payment_date), last_payment_date),
           row_version = row_version + 1,
           updated_by = VALUES(updated_by)`,
        [
          learnerLevel,
          row.learner.id,
          row.learner.learner_name,
          scope.classLevel,
          scope.stream,
          scope.year,
          scope.term,
          row.residenceType,
          row.expectedAmount,
          row.amountPaid,
          isPaymentAdded ? row.paymentDate : null,
          actorName,
        ]
      );

      if (transaction) {
        await connection.query(
          `INSERT INTO accounts_payment_transactions
            (learner_level, learner_id, learner_name_snapshot, class_level_snapshot,
             stream_snapshot, academic_year, term, residence_type, previous_amount,
             new_amount, amount_change, transaction_type, recorded_by_user_id,
             recorded_by_role, recorded_by_name, reason, payment_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            learnerLevel,
            row.learner.id,
            row.learner.learner_name,
            scope.classLevel,
            scope.stream,
            scope.year,
            scope.term,
            row.residenceType,
            previousAmount,
            row.amountPaid,
            transaction.amountChange,
            transaction.type,
            Number.isInteger(actorId) && actorId > 0 ? actorId : null,
            actorRole,
            actorName,
            ["payment_corrected", "payment_cleared"].includes(transaction.type)
              ? correctionReason
              : null,
            transactionPaymentDate,
          ]
        );
      }
    }
    await connection.commit();
    transactionStarted = false;

    try {
      const paymentDates = [...new Set(normalizedRows
        .filter((row) => buildPaymentTransaction(
          previousPayments.get(Number(row.learner.id))?.amountPaid,
          row.amountPaid
        )?.type === "payment_added")
        .map((row) => row.paymentDate))];
      await logAccountsAudit(
        req,
        "SAVE_PAYMENTS",
        `${actorName} saved ${normalizedRows.length} learner account row(s) for ${scope.classLevel} ${scope.stream}, ${scope.term} ${scope.year}` +
          (paymentDates.length ? `; payment date${paymentDates.length === 1 ? "" : "s"}: ${paymentDates.join(", ")}` : "") +
          (correctionReason ? `; correction reason: ${correctionReason}` : "") +
          (closedPeriodOverride ? "; Accounts Owner closed-period override" : "")
      );
    } catch (auditError) {
      console.error("Accounts payment audit log error:", auditError);
    }
    return res.json({ success: true, saved: normalizedRows.length, saved_by: actorName });
  } catch (error) {
    if (transactionStarted) await connection.rollback().catch(() => {});
    if (error?.message === "INVALID_PAYMENT_ROW") {
      return res.status(400).json({ message: "One or more learner payment rows are invalid" });
    }
    if (error?.code === "ACCOUNTS_PAYMENT_DATE_INVALID") {
      return res.status(400).json({
        code: error.code,
        message: `Choose a valid payment date for ${error.details.learner_name}. Future dates are not allowed.`,
        details: error.details,
      });
    }
    if (error?.code === "ACCOUNTS_ROW_CONFLICT") {
      return res.status(409).json({
        code: error.code,
        message: "One or more learner accounts changed after this register was opened. The latest values must be loaded before saving.",
        details: error.details,
      });
    }
    if (error?.code === "ACCOUNTS_OVERPAYMENT") {
      return res.status(422).json({
        code: error.code,
        message: `${error.details.learner_name} cannot be saved above the total amount due.`,
        details: error.details,
      });
    }
    if (error?.code === "ACCOUNTS_CORRECTION_OWNER_REQUIRED") {
      return res.status(403).json({
        code: error.code,
        message: `Only the Accounts Owner can reduce or clear ${error.details.learner_name}'s recorded payment.`,
        details: error.details,
      });
    }
    if (error?.code === "ACCOUNTS_CORRECTION_REASON_REQUIRED") {
      return res.status(400).json({
        code: error.code,
        message: "Enter a correction reason of at least five characters.",
        details: error.details,
      });
    }
    console.error("Accounts payment save error:", error);
    return res.status(500).json({ message: "Failed to save learner payments" });
  } finally {
    connection.release();
  }
});

export default router;
