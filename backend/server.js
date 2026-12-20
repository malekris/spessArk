// backend/server.js
import "./config/env.js";   // 👈 must be first, before everything
import { getJwtSecret, requireSecret, validateSecurityConfiguration } from "./config/security.js";
import { createDatabaseRateLimit } from "./middleware/databaseRateLimit.js";
import http from "http";
import fs from "fs";
import os from "os";
import { spawn } from "child_process";
import { Server } from "socket.io";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import teacherRoutes from "./routes/teachers.js";
import adminReportsRoutes from "./routes/adminReports.js";
import adminAuditLogsRoutes from "./routes/adminAuditLogs.js";
import adminPromotionRoutes from "./routes/adminPromotionRoutes.js";
import adminEmisRegistrationRoutes from "./routes/adminEmisRegistrationRoutes.js";
import adminOptionalSubjectPredictorRoutes from "./routes/adminOptionalSubjectPredictorRoutes.js";
import adminOperationsRoutes from "./routes/adminOperationsRoutes.js";
import createAdminReportArchiveRoutes from "./routes/adminReportArchiveRoutes.js";
import authAdmin, {
  requireAdminReauth,
  signAdminReauthToken,
  signAdminSessionToken,
} from "./middleware/authAdmin.js";
import studentRoutes from "./routes/students.js";
import classesRoutes from "./routes/classes.js";
import streamReadinessRoutes from "./routes/streamReadiness.js";
import createParentPortalRoutes from "./routes/parentPortal.js";
import alevelRoutes from "./modules/alevel/alevel.routes.js";
import boardingRoutes from "./modules/boarding/boarding.routes.js";
import accountsRoutes from "./modules/accounts/accounts.routes.js";
import newSignupRoutes from "./routes/newSignup.js";
import alevelReports from "./modules/alevel/alevelReports.js";
import vineRoutes from "./modules/vine/vineRoutes.js";
import vineAuth from "./modules/vine/vineAuth.js";
import dmRoutes, { ensureDmSchema, recordDmCallMessage } from "./modules/vine/dms.js";
import { getActiveVineSuspension } from "./modules/vine/vineSuspensions.js";
import {
  registerVineEClassSocketHandlers,
  startVineEClassHostReaper,
} from "./modules/vine/vineEClassSocket.js";
import path from "path";
import { fileURLToPath } from "url";
import { extractClientIp, logAuditEvent } from "./utils/auditLogger.js";
import { getSessionExpiry, resolveRequestedSessionMode } from "./utils/deviceSession.js";
import {
  sendTeacherAccountProvisionedEmail,
  sendTeacherPasswordChangedEmail,
} from "./utils/email.js";
import { sendDatabaseDumpFile } from "./utils/databaseDumpDelivery.js";
import { ensureMarksArchiveTablesReady, archiveOLevelMarks } from "./utils/marksArchive.js";
import { captureAdminYearSnapshot, queueAdminYearSnapshotRefresh } from "./services/adminYearSnapshotService.js";
import createTimetableRoutes from "./modules/timetable/timetable.routes.js";
import { ensureTimetableSchemaReady } from "./modules/timetable/timetable.schema.js";
import {
  publicMaintenancePayload,
  readMaintenanceSettings,
  updateMaintenanceSettings,
} from "./services/maintenanceModeService.js";
import {
  getDatabaseBackupPolicy,
  getDatabaseBackupStatus,
} from "./services/databaseBackupService.js";
import {
  ensureStudentLifecycleColumns,
  normalizeStudentLifecycleStatus,
  STUDENT_LIFECYCLE,
} from "./services/studentLifecycleService.js";
import { ensureAlevelPromotionSchemaReady } from "./services/alevelPromotionService.js";
import { ensureParentPortalSchemaReady } from "./services/parentPortalService.js";
import { ensureSiteVisitSchemaReady } from "./services/siteVisitService.js";
import { getOLevelMarkEntryComponents } from "./services/oLevelYearAssessmentPolicy.js";
import { normalizeAdminMarkOverride } from "./services/adminMarkOverrideService.js";
import { validateCombinedOLevelOptionalAssignments } from "./services/combinedOLevelOptionalAssignments.js";
import {
  acknowledgeTeacherLoginNotice,
  readPendingTeacherLoginNotice,
  readTeacherLoginNoticeSettings,
  updateTeacherLoginNoticeSettings,
} from "./services/teacherLoginNoticeService.js";
import { ensureTeacherResetSchemaReady } from "./services/teacherResetSchemaService.js";
import {
  buildNoticeboardSubjectGroups,
  collectNoticeboardAssignmentIds,
} from "./services/noticeboardScoreSheetService.js";
import createPublicSiteVisitRoutes from "./routes/publicSiteVisits.js";
import { buildPublicSystemStatus } from "./services/publicSystemStatusService.js";


const app = express();
const PORT = process.env.PORT || 5001;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getVineFrontendBase(req) {
  const explicitBase = String(process.env.VINE_PUBLIC_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (explicitBase) return explicitBase;

  const requestProto =
    String(req.get("x-forwarded-proto") || req.protocol || "https")
      .split(",")[0]
      .trim() || "https";
  const requestHost = String(req.get("x-forwarded-host") || req.get("host") || "")
    .split(",")[0]
    .trim();
  const hostName = String(requestHost || "")
    .split(":")[0]
    .trim()
    .toLowerCase();

  if (hostName === "localhost" || hostName === "127.0.0.1") {
    return "http://localhost:5173";
  }

  if (hostName === "api.stphillipsequatorial.com") {
    return "https://www.stphillipsequatorial.com";
  }

  if (hostName.startsWith("api.")) {
    return `https://www.${hostName.slice(4)}`;
  }

  if (
    hostName === "stphillipsequatorial.com" ||
    hostName === "www.stphillipsequatorial.com"
  ) {
    return "https://www.stphillipsequatorial.com";
  }

  // Never reflect an unrecognised Host/X-Forwarded-Host into a redirect.
  return "https://www.stphillipsequatorial.com";
}

function fireAndForgetEmail(job, label) {
  Promise.resolve()
    .then(job)
    .catch((err) => {
      console.warn(`⚠️ ${label} email failed:`, err.message);
    });
}
/* =======================
   MIDDLEWARE
======================= */
app.use(cors({
  origin: [
    "https://stphillipsequatorial.com",
    "https://www.stphillipsequatorial.com",
    "http://localhost:5173",
    "http://localhost:5001"
  ],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-admin-key",
    "x-admin-reauth",
    "X-SPESS-Session-Mode",
  ],
  exposedHeaders: ["Content-Disposition", "Content-Length"],
}));
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(self), microphone=(self)");
  if (process.env.NODE_ENV === "production" && req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// Explicitly handle preflight requests
app.use("/public", express.static("public"));
app.use(express.json());
app.use("/api/teachers", teacherRoutes);
app.use("/api/students", authAdmin, studentRoutes);
app.use("/api/admin/reports", adminReportsRoutes);
app.use("/api/admin/audit-logs", adminAuditLogsRoutes);
app.use("/api/admin", adminPromotionRoutes);
app.use("/api/admin", adminEmisRegistrationRoutes);
app.use("/api/admin", adminOptionalSubjectPredictorRoutes);
app.use("/api/admin", adminOperationsRoutes);
app.use("/api/classes", classesRoutes);
app.use("/api/admin/stream-readiness", streamReadinessRoutes);
app.use("/api/alevel", alevelRoutes);
app.use("/api/boarding", boardingRoutes);
app.use("/api/accounts", accountsRoutes);
app.use("/api/new-signup", newSignupRoutes);
app.use("/api/alevel/reports", authAdmin, alevelReports);
app.use("/api/vine", vineRoutes);
app.use("/api/vine/auth", vineAuth);
app.use("/uploads", express.static(path.join(__dirname, "uploads"), {
  maxAge: "1y",
  immutable: true,
  setHeaders(res) {
    const cacheControl = "public, max-age=31536000, immutable";
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("CDN-Cache-Control", cacheControl);
    res.setHeader("Cloudflare-CDN-Cache-Control", cacheControl);
  },
}));
app.use("/api/dms", dmRoutes);

app.get(/^\/vine(?:\/.*)?$/, (req, res) => {
  const frontendBase = getVineFrontendBase(req);
  return res.redirect(302, `${frontendBase}${req.originalUrl}`);
});

/* =======================
   ROUTES
======================= */

/* =======================
   PUBLIC LOOKUPS
======================= */
app.get("/api/teachers", authAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, name
       FROM teachers
       ORDER BY name`
    );
    res.json(rows);
  } catch (err) {
    console.error("Error loading teachers:", err);
    res.status(500).json({ message: "Failed to load teachers" });
  }
});

/* =======================
   AUTH HELPERS
======================= */
function generateVerifyToken() {
  return crypto.randomBytes(32).toString("hex");
}
function signTeacherToken(teacher, sessionMode = "browser_session") {
  return jwt.sign(
    {
      id: teacher.id,
      email: teacher.email,
      name: teacher.name,
      role: "teacher",
      session_mode: sessionMode,
    },
    getJwtSecret(),
    { expiresIn: getSessionExpiry(sessionMode, "7d") }
  );
}

async function authTeacher(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : null;

  if (!token) {
    return res.status(401).json({ message: "No token provided" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch (err) {
    console.warn("Teacher token verification failed:", err?.message || err);
    return res.status(401).json({ message: "Invalid or expired token" });
  }

  if (decoded?.resetOnly || decoded?.purpose === "password_reset" || decoded?.role !== "teacher") {
    return res.status(401).json({ message: "Invalid or expired token" });
  }

  try {
    await ensureTeacherAccountLifecycleColumns(pool);
    const [[teacherAccount]] = await pool.query(
      `SELECT id
       FROM teachers
       WHERE id = ?
         AND COALESCE(NULLIF(account_status, ''), 'active') = 'active'
         AND retired_at IS NULL
       LIMIT 1`,
      [decoded.id]
    );
    if (!teacherAccount) {
      return res.status(403).json({
        code: "TEACHER_ACCOUNT_RETIRED",
        message: "This teacher account is no longer active.",
      });
    }
    req.teacher = decoded;
    return next();
  } catch (err) {
    console.error("Teacher account status check failed:", err);
    return res.status(503).json({
      code: "TEACHER_AUTH_CHECK_UNAVAILABLE",
      message: "Teacher session check is temporarily unavailable. Please retry.",
    });
  }
}
//AdminAuth route//
const limitAdminLogin = createDatabaseRateLimit(() => pool, { namespace: "admin-login", max: 5, account: (req) => req.body?.username });
app.post("/api/admin/login", limitAdminLogin, async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    if (!username || !password) {
      return res.status(400).json({ message: "Username and password are required" });
    }

    const admin = await readAdminCredentials();
    if (!admin) {
      return res.status(500).json({ message: "Admin account is not ready" });
    }

    const usernameMatches = username.toLowerCase() === String(admin.username || "").trim().toLowerCase();
    const passwordMatches = usernameMatches
      ? await bcrypt.compare(password, admin.password_hash)
      : false;

    if (!usernameMatches || !passwordMatches) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const sessionMode = resolveRequestedSessionMode(req, req.body?.session_mode);
    const token = signAdminSessionToken(admin, sessionMode);

    await logAuditEvent({
      userId: Number(admin.id) || 1,
      userRole: "admin",
      action: "LOGIN",
      entityType: "login",
      entityId: Number(admin.id) || 1,
      description: `Admin login successful (${admin.username})`,
      ipAddress: extractClientIp(req),
    });

    return res.json({
      token,
      username: admin.username,
      idleTimeoutMinutes: 15,
      session_mode: sessionMode,
    });
  } catch (err) {
    console.error("Admin login error:", err);
    return res.status(500).json({ message: "Admin login failed" });
  }
});
app.get("/api/admin/me", authAdmin, (req, res) => {
  try {
    res.json({
      id: Number(req.admin?.id) || null,
      username: req.admin?.username || null,
    });
  } catch (err) {
    console.error("admin/me error:", err);
    res.status(500).json({ message: "Failed to verify admin" });
  }
});

app.post("/api/admin/reauth", authAdmin, async (req, res) => {
  try {
    const password = String(req.body?.password || "");
    if (!password) {
      return res.status(400).json({ message: "Admin password is required" });
    }

    const admin = await readAdminCredentials();
    if (!admin) {
      return res.status(500).json({ message: "Admin account is not ready" });
    }

    const usernameMatches =
      String(admin.username || "").trim().toLowerCase() ===
      String(req.admin?.username || "").trim().toLowerCase();
    const passwordMatches = usernameMatches
      ? await bcrypt.compare(password, admin.password_hash)
      : false;

    if (!usernameMatches || !passwordMatches) {
      return res.status(401).json({ message: "Incorrect admin password" });
    }

    const token = signAdminReauthToken(admin);
    return res.json({
      token,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
  } catch (err) {
    console.error("Admin reauth error:", err);
    return res.status(500).json({ message: "Admin confirmation failed" });
  }
});

app.post("/api/admin/change-password", authAdmin, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "Current and new passwords are required" });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ message: "New password must be at least 8 characters" });
    }

    const admin = await readAdminCredentials();
    if (!admin) {
      return res.status(500).json({ message: "Admin account is not ready" });
    }

    const currentMatches = await bcrypt.compare(currentPassword, admin.password_hash);
    if (!currentMatches) {
      return res.status(401).json({ message: "Incorrect current password" });
    }

    const isSamePassword = await bcrypt.compare(newPassword, admin.password_hash);
    if (isSamePassword) {
      return res.status(400).json({ message: "New password must be different from the current password" });
    }

    const nextHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      `UPDATE admin_credentials
       SET password_hash = ?
       WHERE id = 1`,
      [nextHash]
    );

    await logAuditEvent({
      userId: Number(admin.id) || 1,
      userRole: "admin",
      action: "CHANGE_PASSWORD",
      entityType: "system",
      entityId: Number(admin.id) || 1,
      description: `Admin password changed for ${admin.username}`,
      ipAddress: extractClientIp(req),
    });

    return res.json({ message: "Admin password updated successfully" });
  } catch (err) {
    console.error("Admin change password error:", err);
    return res.status(500).json({ message: "Failed to update admin password" });
  }
});

const writeStreamChunk = (stream, chunk) =>
  new Promise((resolve, reject) => {
    stream.write(chunk, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });

async function createNodeDatabaseDumpFile(tmpFilePath, { dbName }) {
  const output = fs.createWriteStream(tmpFilePath, { encoding: "utf8" });

  const write = (chunk) => writeStreamChunk(output, chunk);

  try {
    await write(`-- SPESS ARK database backup\n`);
    await write(`-- Generated: ${new Date().toISOString()}\n`);
    await write(`-- Database: ${dbName}\n`);
    await write(`-- Mode: Node fallback dump\n\n`);
    await write(`SET NAMES utf8mb4;\n`);
    await write(`SET FOREIGN_KEY_CHECKS=0;\n\n`);

    const [tableRows] = await pool.query(
      `
      SELECT TABLE_NAME
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
        AND TABLE_TYPE = 'BASE TABLE'
      ORDER BY TABLE_NAME
      `,
      [dbName]
    );

    for (const tableRow of tableRows) {
      const tableName = tableRow.TABLE_NAME;
      const tableId = mysql.escapeId(tableName);

      await write(`\n-- --------------------------------------------------------\n`);
      await write(`-- Table structure for ${tableId}\n`);
      await write(`-- --------------------------------------------------------\n\n`);
      await write(`DROP TABLE IF EXISTS ${tableId};\n`);

      const [createRows] = await pool.query(`SHOW CREATE TABLE ${tableId}`);
      const createSql = createRows?.[0]?.["Create Table"];
      if (createSql) {
        await write(`${createSql};\n\n`);
      }

      const [rows, fields] = await pool.query(`SELECT * FROM ${tableId}`);
      if (!rows.length) {
        await write(`-- No data for ${tableId}\n`);
        continue;
      }

      const columns = fields.map((field) => mysql.escapeId(field.name));
      const columnSql = columns.join(", ");
      const batchSize = 100;

      await write(`-- Data for ${tableId}\n`);
      for (let i = 0; i < rows.length; i += batchSize) {
        const batch = rows.slice(i, i + batchSize);
        const valuesSql = batch
          .map((row) => {
            const values = fields.map((field) => mysql.escape(row[field.name]));
            return `(${values.join(", ")})`;
          })
          .join(",\n");

        await write(`INSERT INTO ${tableId} (${columnSql}) VALUES\n${valuesSql};\n`);
      }
    }

    const [viewRows] = await pool.query(
      `
      SELECT TABLE_NAME
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
        AND TABLE_TYPE = 'VIEW'
      ORDER BY TABLE_NAME
      `,
      [dbName]
    );

    for (const viewRow of viewRows) {
      const viewName = viewRow.TABLE_NAME;
      const viewId = mysql.escapeId(viewName);
      await write(`\n-- --------------------------------------------------------\n`);
      await write(`-- View structure for ${viewId}\n`);
      await write(`-- --------------------------------------------------------\n\n`);
      await write(`DROP VIEW IF EXISTS ${viewId};\n`);

      const [createViewRows] = await pool.query(`SHOW CREATE VIEW ${viewId}`);
      const createViewSql = createViewRows?.[0]?.["Create View"];
      if (createViewSql) {
        await write(`${createViewSql};\n`);
      }
    }

    await write(`\nSET FOREIGN_KEY_CHECKS=1;\n`);

    await new Promise((resolve, reject) => {
      output.end((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  } catch (err) {
    output.destroy();
    throw err;
  }
}

app.get("/api/admin/database-backup/status", authAdmin, async (_req, res) => {
  const status = await getDatabaseBackupStatus();
  res.json(status);
});

const requireLegacyDatabaseDumpEnabled = (_req, res, next) => {
  const policy = getDatabaseBackupPolicy();
  if (!policy.dashboardDownloadEnabled) {
    return res.status(503).json({
      code: "DATABASE_DUMP_DISABLED",
      message:
        "Browser database dumps are disabled to protect production memory. Use the resilient backup worker.",
    });
  }
  next();
};

app.get(
  "/api/admin/database-dump",
  authAdmin,
  requireLegacyDatabaseDumpEnabled,
  requireAdminReauth,
  async (req, res) => {
  const dbHost = String(poolConfig.host || "").trim();
  const dbUser = String(poolConfig.user || "").trim();
  const dbName = String(poolConfig.database || "").trim();
  const dbPassword = String(poolConfig.password || "");
  const dbPort = Number(poolConfig.port || 3306);

  if (!dbHost || !dbUser || !dbName || !Number.isFinite(dbPort) || dbPort <= 0) {
    return res.status(500).json({
      message: "Database connection settings are incomplete. Backup export is not ready on this server.",
    });
  }

  const timestamp = new Date()
    .toISOString()
    .replace(/[:]/g, "-")
    .replace(/\.\d{3}Z$/, "")
    .replace("T", "_");
  const filenameDbName = dbName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `spess_ark_backup_${filenameDbName}_${timestamp}.sql`;
  const tmpFilePath = path.join(os.tmpdir(), `${crypto.randomUUID()}-${filename}`);

  try {
    await new Promise((resolve, reject) => {
      const args = [
        "--protocol=TCP",
        "--host",
        dbHost,
        "--port",
        String(dbPort),
        "--user",
        dbUser,
        "--single-transaction",
        "--quick",
        "--routines",
        "--triggers",
        "--events",
        "--default-character-set=utf8mb4",
        dbName,
      ];

      const dumpProcess = spawn("mysqldump", args, {
        env: {
          ...process.env,
          MYSQL_PWD: dbPassword,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      const output = fs.createWriteStream(tmpFilePath, { encoding: "utf8" });
      let stderr = "";
      let settled = false;
      let processClosed = false;
      let outputFinished = false;
      let exitCode = null;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      const finishWhenComplete = async () => {
        if (!processClosed || !outputFinished || settled) return;
        if (exitCode === 0) {
          finish();
          return;
        }

        await fs.promises.unlink(tmpFilePath).catch(() => {});
        finish(new Error(stderr.trim() || "Database dump failed."));
      };

      dumpProcess.stdout.pipe(output);
      dumpProcess.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      dumpProcess.on("error", (err) => {
        if (err?.code === "ENOENT") {
          err.useNodeDumpFallback = true;
        }
        const message = err?.message || "Failed to start database dump.";
        output.destroy();
        const nextError = new Error(message);
        nextError.useNodeDumpFallback = Boolean(err?.useNodeDumpFallback);
        finish(nextError);
      });

      output.on("error", (err) => {
        try {
          dumpProcess.kill("SIGTERM");
        } catch {
          // ignore kill errors
        }
        finish(err);
      });

      output.on("finish", () => {
        outputFinished = true;
        void finishWhenComplete();
      });

      dumpProcess.on("close", (code) => {
        processClosed = true;
        exitCode = code;
        void finishWhenComplete();
      });
    }).catch(async (err) => {
      if (!err?.useNodeDumpFallback) throw err;
      await fs.promises.unlink(tmpFilePath).catch(() => {});
      await createNodeDatabaseDumpFile(tmpFilePath, { dbName });
    });

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "DATABASE_DUMP_EXPORT",
      entityType: "database",
      entityId: null,
      description: `Admin exported database dump ${filename}`,
      ipAddress: extractClientIp(req),
    });

    await sendDatabaseDumpFile(res, tmpFilePath, filename);
  } catch (err) {
    await fs.promises.unlink(tmpFilePath).catch(() => {});
    console.error("database dump export error:", err);
    if (!res.headersSent) {
      return res.status(500).json({
        message: err?.message || "Failed to export database dump.",
      });
    }
    res.destroy(err);
  }
  }
);


/* =======================
   DATABASE
======================= */

const dbUrl =
  process.env.MYSQL_URL ||
  process.env.DATABASE_URL ||
  process.env.MYSQL_PUBLIC_URL ||
  process.env.DATABASE_PUBLIC_URL ||
  "";

let poolConfig = {
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: Number(process.env.DB_PORT || 3306),
  waitForConnections: true,
  connectionLimit: 10,
};

if (dbUrl) {
  try {
    const parsed = new URL(dbUrl);
    poolConfig = {
      host: parsed.hostname,
      user: decodeURIComponent(parsed.username || ""),
      password: decodeURIComponent(parsed.password || ""),
      database: (parsed.pathname || "").replace(/^\//, ""),
      port: Number(parsed.port || 3306),
      waitForConnections: true,
      connectionLimit: 10,
    };
  } catch (err) {
    console.error("Invalid database URL, falling back to DB_* env vars:", err);
  }
}

export const pool = mysql.createPool(poolConfig);
export const db = pool;//alias, no behavior change

app.use("/api/admin", createAdminReportArchiveRoutes(pool));
app.use("/api/admin/timetable", createTimetableRoutes(pool));
app.use("/api", createParentPortalRoutes(pool));
app.use("/api/public", createPublicSiteVisitRoutes(pool));

app.get("/api/system/maintenance", async (_req, res) => {
  try {
    const settings = await readMaintenanceSettings(pool);
    res.json(publicMaintenancePayload(settings));
  } catch (err) {
    console.error("Read maintenance settings error:", err);
    res.status(500).json({
      enabled: false,
      title: "SPESS ARK is available",
      message: "",
      eta: "",
      updatedAt: null,
    });
  }
});

const hasConfiguredPortalCredential = (name, minLength) => {
  try {
    requireSecret(name, { minLength });
    return true;
  } catch {
    return false;
  }
};

app.get("/api/status", async (_req, res) => {
  const startedAt = Date.now();
  let databaseOk = false;
  let maintenanceCheckOk = false;
  let maintenance = { enabled: false };

  try {
    await pool.query("SELECT 1");
    databaseOk = true;
  } catch (error) {
    console.warn("Public status database check failed:", error?.message || error);
  }

  if (databaseOk) {
    try {
      maintenance = await readMaintenanceSettings(pool);
      maintenanceCheckOk = true;
    } catch (error) {
      console.warn("Public status maintenance check failed:", error?.message || error);
    }
  }

  const boardingConfigured =
    hasConfiguredPortalCredential("BOARDING_ADMIN_USERNAME", 3) &&
    hasConfiguredPortalCredential("BOARDING_ADMIN_PASSWORD", 12);
  const accountsConfigured =
    hasConfiguredPortalCredential("ACCOUNTS_ADMIN_USERNAME", 3) &&
    hasConfiguredPortalCredential("ACCOUNTS_ADMIN_PASSWORD", 12);

  res.set({
    "Cache-Control": "no-store, max-age=0",
    Pragma: "no-cache",
  });
  res.status(200).json(
    buildPublicSystemStatus({
      checkedAt: new Date().toISOString(),
      responseTimeMs: Date.now() - startedAt,
      databaseOk,
      maintenanceCheckOk,
      maintenance,
      boardingConfigured,
      accountsConfigured,
    })
  );
});

app.get("/api/admin/maintenance", authAdmin, async (_req, res) => {
  try {
    const settings = await readMaintenanceSettings(pool);
    res.json(settings);
  } catch (err) {
    console.error("Admin read maintenance settings error:", err);
    res.status(500).json({ message: "Failed to load maintenance settings" });
  }
});

app.put("/api/admin/maintenance", authAdmin, async (req, res) => {
  try {
    const previous = await readMaintenanceSettings(pool);
    const settings = await updateMaintenanceSettings(pool, req.body || {});

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: settings.enabled ? "ENABLE_MAINTENANCE" : "DISABLE_MAINTENANCE",
      entityType: "system",
      entityId: 1,
      description: `ARK maintenance mode ${settings.enabled ? "enabled" : "disabled"}${
        previous.enabled !== settings.enabled ? "" : " / updated"
      }`,
      ipAddress: extractClientIp(req),
    });

    res.json(settings);
  } catch (err) {
    console.error("Update maintenance settings error:", err);
    res.status(500).json({ message: "Failed to update maintenance settings" });
  }
});

app.get("/api/admin/teacher-login-notice", authAdmin, async (_req, res) => {
  try {
    res.json(await readTeacherLoginNoticeSettings(pool));
  } catch (err) {
    console.error("Admin read teacher login notice error:", err);
    res.status(500).json({ message: "Failed to load teacher login notice" });
  }
});

app.put("/api/admin/teacher-login-notice", authAdmin, async (req, res) => {
  try {
    const settings = await updateTeacherLoginNoticeSettings(
      pool,
      req.body || {},
      Number(req.admin?.id) || 1
    );

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: settings.enabled ? "PUBLISH_TEACHER_LOGIN_NOTICE" : "DISABLE_TEACHER_LOGIN_NOTICE",
      entityType: "system",
      entityId: 1,
      description: settings.enabled
        ? `Teacher login notice published: ${settings.title}`
        : "Teacher login notice disabled",
      ipAddress: extractClientIp(req),
    });

    res.json(settings);
  } catch (err) {
    console.error("Update teacher login notice error:", err);
    res.status(Number(err?.statusCode || 500)).json({
      message: err?.message || "Failed to update teacher login notice",
    });
  }
});

app.get("/api/teachers/login-notice", authTeacher, async (req, res) => {
  try {
    const notice = await readPendingTeacherLoginNotice(pool, req.teacher.id);
    res.setHeader("Cache-Control", "no-store");
    res.json({ notice });
  } catch (err) {
    console.error("Read pending teacher login notice error:", err);
    res.status(500).json({ message: "Failed to load teacher login notice" });
  }
});

app.post("/api/teachers/login-notice/ack", authTeacher, async (req, res) => {
  try {
    const result = await acknowledgeTeacherLoginNotice(
      pool,
      req.teacher.id,
      req.body?.version
    );
    res.json(result);
  } catch (err) {
    console.error("Acknowledge teacher login notice error:", err);
    res.status(Number(err?.statusCode || 500)).json({
      message: err?.message || "Failed to acknowledge teacher login notice",
    });
  }
});

async function resolveActiveSchemaName(connection = pool) {
  const explicitSchema = process.env.DB_NAME || poolConfig.database;
  if (explicitSchema) return explicitSchema;

  const [[dbRow]] = await connection.query("SELECT DATABASE() AS db_name");
  return String(dbRow?.db_name || "").trim();
}

async function tableExists(connection, tableName) {
  const schemaName = await resolveActiveSchemaName(connection);
  if (!schemaName) return false;

  const [[row]] = await connection.query(
    `
    SELECT COUNT(*) AS total
    FROM information_schema.tables
    WHERE table_schema = ?
      AND table_name = ?
    `,
    [schemaName, tableName]
  );

  return Number(row?.total || 0) > 0;
}

async function columnExists(connection, tableName, columnName) {
  const schemaName = await resolveActiveSchemaName(connection);
  if (!schemaName) return false;

  const [[row]] = await connection.query(
    `
    SELECT COUNT(*) AS total
    FROM information_schema.columns
    WHERE table_schema = ?
      AND table_name = ?
      AND column_name = ?
    `,
    [schemaName, tableName, columnName]
  );

  return Number(row?.total || 0) > 0;
}

export async function ensureTeacherAssignmentLifecycleColumns(connection = pool) {
  if (!(await columnExists(connection, "teacher_assignments", "created_at"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP`
    );
  }

  if (!(await columnExists(connection, "teacher_assignments", "assignment_status"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN assignment_status VARCHAR(20) NOT NULL DEFAULT 'active'`
    );
  }

  if (!(await columnExists(connection, "teacher_assignments", "ended_at"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN ended_at TIMESTAMP NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "teacher_assignments", "ended_reason"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN ended_reason VARCHAR(255) NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "teacher_assignments", "ended_by_admin_id"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN ended_by_admin_id INT NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "teacher_assignments", "replaced_by_assignment_id"))) {
    await connection.query(
      `ALTER TABLE teacher_assignments
       ADD COLUMN replaced_by_assignment_id INT NULL DEFAULT NULL`
    );
  }

  await connection.query(
    `
    UPDATE teacher_assignments ta
    LEFT JOIN (
      SELECT assignment_id, MIN(created_at) AS first_mark_at
      FROM marks
      GROUP BY assignment_id
    ) m ON m.assignment_id = ta.id
    SET
      ta.created_at = COALESCE(ta.created_at, m.first_mark_at, NOW()),
      ta.assignment_status = COALESCE(NULLIF(ta.assignment_status, ''), 'active')
    WHERE ta.created_at IS NULL
       OR ta.assignment_status IS NULL
       OR ta.assignment_status = ''
    `
  );
}

let teacherAccountLifecycleReadyPromise = null;

async function prepareTeacherAccountLifecycleColumns(connection) {
  await ensureTeacherResetSchemaReady(connection);

  if (!(await columnExists(connection, "teachers", "account_status"))) {
    await connection.query(
      `ALTER TABLE teachers
       ADD COLUMN account_status VARCHAR(20) NOT NULL DEFAULT 'active'`
    );
  }

  if (!(await columnExists(connection, "teachers", "retired_at"))) {
    await connection.query(
      `ALTER TABLE teachers
       ADD COLUMN retired_at TIMESTAMP NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "teachers", "retired_reason"))) {
    await connection.query(
      `ALTER TABLE teachers
       ADD COLUMN retired_reason VARCHAR(255) NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "teachers", "retired_by_admin_id"))) {
    await connection.query(
      `ALTER TABLE teachers
       ADD COLUMN retired_by_admin_id INT NULL DEFAULT NULL`
    );
  }

  await connection.query(
    `UPDATE teachers
     SET account_status = COALESCE(NULLIF(account_status, ''), 'active')
     WHERE account_status IS NULL OR account_status = ''`
  );
}

export async function ensureTeacherAccountLifecycleColumns(connection = pool) {
  if (!teacherAccountLifecycleReadyPromise) {
    teacherAccountLifecycleReadyPromise = prepareTeacherAccountLifecycleColumns(connection).catch((err) => {
      teacherAccountLifecycleReadyPromise = null;
      throw err;
    });
  }
  return teacherAccountLifecycleReadyPromise;
}

async function ensureALevelTeacherSubjectLifecycleColumns(connection = pool) {
  if (!(await tableExists(connection, "alevel_teacher_subjects"))) {
    return false;
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "created_at"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP`
    );
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "assignment_status"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN assignment_status VARCHAR(20) NOT NULL DEFAULT 'active'`
    );
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "ended_at"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN ended_at TIMESTAMP NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "ended_reason"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN ended_reason VARCHAR(255) NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "ended_by_admin_id"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN ended_by_admin_id INT NULL DEFAULT NULL`
    );
  }

  if (!(await columnExists(connection, "alevel_teacher_subjects", "replaced_by_assignment_id"))) {
    await connection.query(
      `ALTER TABLE alevel_teacher_subjects
       ADD COLUMN replaced_by_assignment_id INT NULL DEFAULT NULL`
    );
  }

  await connection.query(
    `UPDATE alevel_teacher_subjects
     SET created_at = COALESCE(created_at, NOW()),
         assignment_status = COALESCE(NULLIF(assignment_status, ''), 'active')
     WHERE created_at IS NULL
        OR assignment_status IS NULL
        OR assignment_status = ''`
  );

  return true;
}

async function getRegisteredStudentIdsForSubject(connection, studentIds, subject, year = null) {
  await ensureStudentLifecycleColumns(connection);
  const normalizedIds = Array.from(
    new Set((studentIds || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  );
  const registeredIdsSet = new Set();

  if (normalizedIds.length === 0 || !String(subject || "").trim()) {
    return registeredIdsSet;
  }

  const placeholders = normalizedIds.map(() => "?").join(",");

  if (await tableExists(connection, "subject_registrations")) {
    const hasYearColumn = await columnExists(connection, "subject_registrations", "year");
    const params = [...normalizedIds, subject];
    let sql = `
      SELECT student_id
      FROM subject_registrations
      WHERE student_id IN (${placeholders})
        AND LOWER(TRIM(subject)) = LOWER(TRIM(?))
    `;

    if (hasYearColumn && Number.isInteger(Number(year)) && Number(year) > 0) {
      sql += " AND year = ?";
      params.push(Number(year));
    }

    const [registrationRows] = await connection.query(sql, params);
    registrationRows.forEach((row) => registeredIdsSet.add(Number(row.student_id)));
  }

  const [jsonRows] = await connection.query(
    `
    SELECT id AS student_id
    FROM students
    WHERE id IN (${placeholders})
      AND COALESCE(NULLIF(status, ''), 'active') = 'active'
      AND subjects IS NOT NULL
      AND JSON_CONTAINS(subjects, JSON_QUOTE(?))
    `,
    [...normalizedIds, subject]
  );
  jsonRows.forEach((row) => registeredIdsSet.add(Number(row.student_id)));

  return registeredIdsSet;
}

const parseCombinedOLevelAssignmentIds = (value) => {
  const rawValues = Array.isArray(value) ? value : String(value || "").split(",");
  return Array.from(
    new Set(
      rawValues
        .map((entry) => Number(String(entry).trim()))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  );
};

async function getCombinedOLevelOptionalContext(
  executor,
  teacherId,
  assignmentIdsInput,
  { lock = false } = {}
) {
  const assignmentIds = parseCombinedOLevelAssignmentIds(assignmentIdsInput);
  if (assignmentIds.length !== 2) {
    return { valid: false, message: "Select both stream assignments for this optional subject." };
  }

  const placeholders = assignmentIds.map(() => "?").join(", ");
  const [rows] = await executor.query(
    `SELECT id, teacher_id, class_level, stream, subject
     FROM teacher_assignments
     WHERE id IN (${placeholders})
       AND teacher_id = ?
       AND COALESCE(assignment_status, 'active') = 'active'
       AND ended_at IS NULL
     ${lock ? "FOR UPDATE" : ""}`,
    [...assignmentIds, Number(teacherId)]
  );

  return validateCombinedOLevelOptionalAssignments(rows || []);
}

let adminCredentialsReadyPromise = null;

async function ensureAdminCredentialsTable() {
  if (!adminCredentialsReadyPromise) {
    adminCredentialsReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS admin_credentials (
          id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
          username VARCHAR(120) NOT NULL,
          password_hash VARCHAR(255) NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      const [rows] = await pool.query(
        `SELECT id FROM admin_credentials WHERE id = 1 LIMIT 1`
      );

      if (!rows.length) {
        const seedUsername = String(process.env.ADMIN_USERNAME || "").trim();
        const seedPassword = String(process.env.ADMIN_PASSWORD || "").trim();
        if (!seedUsername || !seedPassword) {
          throw new Error("Initial admin provisioning requires ADMIN_USERNAME and ADMIN_PASSWORD");
        }
        const passwordHash = await bcrypt.hash(seedPassword, 10);

        await pool.query(
          `INSERT INTO admin_credentials (id, username, password_hash)
           VALUES (1, ?, ?)`,
          [seedUsername, passwordHash]
        );
      }
    })().catch((err) => {
      adminCredentialsReadyPromise = null;
      throw err;
    });
  }

  return adminCredentialsReadyPromise;
}

async function readAdminCredentials() {
  await ensureAdminCredentialsTable();
  const [[row]] = await pool.query(
    `SELECT id, username, password_hash, updated_at
     FROM admin_credentials
     WHERE id = 1
     LIMIT 1`
  );
  return row || null;
}

const SCHOOL_CALENDAR_ENTRY_DEFINITIONS = [
  { key: "term1", label: "Term I", status: "In Session" },
  { key: "holiday1", label: "Holiday After Term I", status: "Holiday Break" },
  { key: "term2", label: "Term II", status: "In Session" },
  { key: "holiday2", label: "Holiday After Term II", status: "Holiday Break" },
  { key: "term3", label: "Term III", status: "In Session" },
  { key: "holiday3", label: "Holiday After Term III", status: "Holiday Break" },
];

const DEFAULT_SCHOOL_CALENDAR = {
  academicYear: "2026",
  entries: [
    { key: "term1", from: "2026-02-10", to: "2026-05-01" },
    { key: "holiday1", from: "2026-05-02", to: "2026-05-24" },
    { key: "term2", from: "2026-05-25", to: "2026-08-21" },
    { key: "holiday2", from: "2026-08-22", to: "2026-09-13" },
    { key: "term3", from: "2026-09-14", to: "2026-12-04" },
    { key: "holiday3", from: "2026-12-05", to: "2027-01-31" },
  ],
};

const normalizeCalendarDate = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";

  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const normalizeSchoolCalendarPayload = (raw = {}) => {
  const academicYear =
    String(raw?.academicYear ?? raw?.academic_year ?? DEFAULT_SCHOOL_CALENDAR.academicYear).trim() ||
    DEFAULT_SCHOOL_CALENDAR.academicYear;

  const rawEntries = Array.isArray(raw?.entries)
    ? raw.entries
    : Array.isArray(raw?.terms)
    ? raw.terms
    : [];

  const entries = SCHOOL_CALENDAR_ENTRY_DEFINITIONS.map((definition, index) => {
    const matched =
      rawEntries.find((entry) => String(entry?.key || "").trim().toLowerCase() === definition.key) ||
      rawEntries.find(
        (entry) =>
          String(entry?.label || "").trim().toLowerCase() === definition.label.toLowerCase()
      ) ||
      rawEntries[index] ||
      {};

    return {
      key: definition.key,
      label: definition.label,
      status: definition.status,
      from: normalizeCalendarDate(matched.from ?? matched.starts_on ?? matched.startDate),
      to: normalizeCalendarDate(matched.to ?? matched.ends_on ?? matched.endDate),
    };
  });

  return {
    academicYear,
    entries,
  };
};

let schoolCalendarReadyPromise = null;

async function ensureSchoolCalendarSettingsTable() {
  if (!schoolCalendarReadyPromise) {
    schoolCalendarReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS school_calendar_settings (
          id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
          academic_year VARCHAR(20) NOT NULL,
          calendar_json LONGTEXT NOT NULL,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);

      const [rows] = await pool.query(
        `SELECT id FROM school_calendar_settings WHERE id = 1 LIMIT 1`
      );

      if (!rows.length) {
        const seeded = normalizeSchoolCalendarPayload(DEFAULT_SCHOOL_CALENDAR);
        await pool.query(
          `INSERT INTO school_calendar_settings (id, academic_year, calendar_json)
           VALUES (1, ?, ?)`,
          [seeded.academicYear, JSON.stringify(seeded.entries)]
        );
      }
    })().catch((err) => {
      schoolCalendarReadyPromise = null;
      throw err;
    });
  }

  return schoolCalendarReadyPromise;
}

async function readSchoolCalendarSettings() {
  await ensureSchoolCalendarSettingsTable();

  const [[row]] = await pool.query(
    `SELECT academic_year, calendar_json, updated_at
     FROM school_calendar_settings
     WHERE id = 1
     LIMIT 1`
  );

  const fallback = normalizeSchoolCalendarPayload(DEFAULT_SCHOOL_CALENDAR);
  if (!row) {
    return {
      ...fallback,
      updatedAt: null,
    };
  }

  let parsedEntries = [];
  try {
    parsedEntries = JSON.parse(row.calendar_json || "[]");
  } catch {
    parsedEntries = [];
  }

  return {
    ...normalizeSchoolCalendarPayload({
      academicYear: row.academic_year,
      entries: parsedEntries,
    }),
    updatedAt: row.updated_at ?? null,
  };
}

// ===============================
// ADMIN → LIST TEACHERS
// ===============================
app.get("/api/admin/teachers", authAdmin, async (req, res) => {
  try {
    await ensureTeacherAccountLifecycleColumns(pool);
    const includeRetired = ["1", "true", "yes", "all"].includes(
      String(req.query.includeRetired || "").trim().toLowerCase()
    );
    const [rows] = await pool.query(
      `SELECT id, name, email, subject1, subject2, created_at,
              COALESCE(NULLIF(account_status, ''), 'active') AS account_status,
              retired_at, retired_reason
       FROM teachers
       ${includeRetired ? "" : "WHERE COALESCE(NULLIF(account_status, ''), 'active') = 'active' AND retired_at IS NULL"}
       ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Error loading teachers:", err);
    res.status(500).json({ message: "Failed to load teachers" });
  }
});

/* =======================
   HEALTH CHECK
======================= */
app.get("/", (req, res) => {
  res.json({ status: "ok", message: "Spess Ark backend running" });
});

/* =======================
   TEACHER AUTH
======================= */
app.post("/api/teachers/login", async (req, res) => {
  const maintenance = await readMaintenanceSettings(pool);
  if (maintenance.enabled) {
    return res.status(503).json({
      code: "ARK_MAINTENANCE",
      message: maintenance.message,
      maintenance,
    });
  }

  const { email, password } = req.body;
  const normalizedEmail = String(email || "").trim().toLowerCase();
  await ensureTeacherAccountLifecycleColumns(pool);

  const [rows] = await pool.query(
    `SELECT * FROM teachers
     WHERE LOWER(TRIM(email)) = ?
       AND COALESCE(NULLIF(account_status, ''), 'active') = 'active'
       AND retired_at IS NULL
     LIMIT 1`,
    [normalizedEmail]
  );

  if (!rows.length) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const teacher = rows[0];

  const match = await bcrypt.compare(password, teacher.password_hash);
  if (!match) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const sessionMode = resolveRequestedSessionMode(req, req.body?.session_mode);
  const token = signTeacherToken(teacher, sessionMode);

  res.json({
    token,
    session_mode: sessionMode,
    teacher: {
      id: teacher.id,
      name: teacher.name,
      email: teacher.email,
    },
  });
});

/* ===============================
   LOAD STUDENTS (subject-aware)
   ================================ */
   app.get( "/api/teachers/assignments/:assignmentId/students",
    authTeacher,
    async (req, res) => {
      try {
        const assignmentId = Number(req.params.assignmentId);
        if (!assignmentId) return res.status(400).json({ message: "Invalid assignment id" });
        await ensureTeacherAssignmentLifecycleColumns(pool);
        await ensureStudentLifecycleColumns(pool);
  
        // 1) Load assignment including subject
        const [[assignment]] = await pool.query(
          `SELECT class_level, stream, subject
           FROM teacher_assignments
           WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
          [assignmentId, req.teacher.id]
        );
  
        if (!assignment) {
          return res.status(404).json({ message: "Assignment not found" });
        }
  
        const assignmentSubject = (assignment.subject || "").trim();
  
        const hasRegistrationsTable = await tableExists(pool, "subject_registrations");
        const studentsQuery = hasRegistrationsTable
          ? `
              SELECT DISTINCT s.id, s.name, s.gender
              FROM students s
              LEFT JOIN subject_registrations sr
                ON sr.student_id = s.id
               AND LOWER(TRIM(sr.subject)) = LOWER(TRIM(?))
              WHERE s.class_level = ?
                AND s.stream = ?
                AND COALESCE(NULLIF(s.status, ''), 'active') = 'active'
                AND (
                  (s.subjects IS NOT NULL AND JSON_CONTAINS(s.subjects, JSON_QUOTE(?)))
                  OR sr.student_id IS NOT NULL
                )
              ORDER BY s.name
            `
          : `
              SELECT id, name, gender
              FROM students
              WHERE class_level = ?
                AND stream = ?
                AND COALESCE(NULLIF(status, ''), 'active') = 'active'
                AND subjects IS NOT NULL
                AND JSON_CONTAINS(subjects, JSON_QUOTE(?))
              ORDER BY name
            `;
        const params = hasRegistrationsTable
          ? [assignmentSubject, assignment.class_level, assignment.stream, assignmentSubject]
          : [assignment.class_level, assignment.stream, assignmentSubject];

        const [students] = await pool.query(studentsQuery, params);
  
        // Ensure we always return an array
        res.json({ students: Array.isArray(students) ? students : [] });
      } catch (err) {
        console.error("Load students error:", err);
        res.status(500).json({ message: "Failed to load learners" });
      }
    }
  );
  
/* ===============================
   LOAD STUDENTS
=============================== */
app.get(
  "/api/teachers/assignments/:assignmentId/students",
  authTeacher,
  async (req, res) => {
    const assignmentId = Number(req.params.assignmentId);
    await ensureTeacherAssignmentLifecycleColumns(pool);
    await ensureStudentLifecycleColumns(pool);

    const [[assignment]] = await pool.query(
      `SELECT class_level, stream
       FROM teacher_assignments
       WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [assignmentId, req.teacher.id]
    );

    if (!assignment) {
      return res.status(404).json({ message: "Assignment not found" });
    }

    const [students] = await pool.query(
      `SELECT id, name, gender
       FROM students
       WHERE class_level = ? AND stream = ?
         AND COALESCE(NULLIF(status, ''), 'active') = 'active'
       ORDER BY name`,
      [assignment.class_level, assignment.stream]
    );

    res.json({ students });
  }
);



app.get("/api/admin/assignments", authAdmin, async (req, res) => {
  try {
    await ensureTeacherAssignmentLifecycleColumns(pool);

    const includeInactive = ["1", "true", "yes", "all"].includes(
      String(req.query.includeInactive || "").trim().toLowerCase()
    );
    const statusClause = includeInactive
      ? ""
      : "WHERE COALESCE(ta.assignment_status, 'active') = 'active' AND ta.ended_at IS NULL";

    const [rows] = await pool.query(`
      SELECT ta.id, ta.teacher_id, ta.class_level, ta.stream, ta.subject,
             COALESCE(t.name, CONCAT('Former teacher #', ta.teacher_id)) AS teacher_name,
             ta.created_at,
             COALESCE(ta.assignment_status, 'active') AS assignment_status,
             ta.ended_at,
             ta.ended_reason,
             ta.ended_by_admin_id,
             ta.replaced_by_assignment_id,
             replacement_ta.teacher_id AS replacement_teacher_id,
             replacement_t.name AS replacement_teacher_name,
             replacement_ta.created_at AS replacement_created_at,
             COALESCE(mm.marks_count, 0) AS marks_count
      FROM teacher_assignments ta
      LEFT JOIN teachers t ON ta.teacher_id = t.id
      LEFT JOIN teacher_assignments replacement_ta ON replacement_ta.id = ta.replaced_by_assignment_id
      LEFT JOIN teachers replacement_t ON replacement_t.id = replacement_ta.teacher_id
      LEFT JOIN (
        SELECT assignment_id, COUNT(*) AS marks_count
        FROM marks
        GROUP BY assignment_id
      ) mm ON mm.assignment_id = ta.id
      ${statusClause}
      ORDER BY
        CASE WHEN COALESCE(ta.assignment_status, 'active') = 'active' AND ta.ended_at IS NULL THEN 0 ELSE 1 END,
        ta.class_level,
        ta.stream,
        ta.subject,
        ta.ended_at DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error("Admin assignments error:", err);
    res.status(500).json({ message: "Failed to load assignments" });
  }
});
app.get("/api/admin/marks-sets", authAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        m.assignment_id,
        ta.class_level,
        ta.stream,
        ta.subject,
        COALESCE(t.name, CONCAT('Former teacher #', m.teacher_id)) AS teacher_name,
        m.term,
        m.year,
        m.aoi_label,
        COUNT(m.id) AS marks_count,
        MAX(m.updated_at) AS submitted_at
      FROM marks m
      JOIN teacher_assignments ta ON m.assignment_id = ta.id
      LEFT JOIN teachers t ON m.teacher_id = t.id
      GROUP BY
        m.assignment_id,
        ta.class_level,
        ta.stream,
        ta.subject,
        t.name,
        m.teacher_id,
        m.term,
        m.year,
        m.aoi_label
      ORDER BY
        m.year DESC,
        m.term DESC
    `);

    res.json(rows);
  } catch (err) {
    if (
      err?.code === "ER_BAD_FIELD_ERROR" &&
      String(err?.message || "").includes("updated_at")
    ) {
      try {
        const [rows] = await pool.query(`
          SELECT
            m.assignment_id,
            ta.class_level,
            ta.stream,
            ta.subject,
            COALESCE(t.name, CONCAT('Former teacher #', m.teacher_id)) AS teacher_name,
            m.term,
            m.year,
            m.aoi_label,
            COUNT(m.id) AS marks_count,
            NULL AS submitted_at
          FROM marks m
          JOIN teacher_assignments ta ON m.assignment_id = ta.id
          LEFT JOIN teachers t ON m.teacher_id = t.id
          GROUP BY
            m.assignment_id,
            ta.class_level,
            ta.stream,
            ta.subject,
            t.name,
            m.teacher_id,
            m.term,
            m.year,
            m.aoi_label
          ORDER BY
            m.year DESC,
            m.term DESC
        `);
        return res.json(rows);
      } catch (fallbackErr) {
        console.error("Admin marks sets fallback error:", fallbackErr);
      }
    }
    console.error("Admin marks sets error:", err);
    res.status(500).json({ message: "Failed to load marks sets" });
  }
});

app.get("/api/students", authAdmin, async (req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);
    const [rows] = await pool.query(
      `SELECT *
       FROM students
       WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
       ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Students error:", err);
    res.status(500).json({ message: "Failed to load students" });
  }
});

app.get("/api/admin/students", authAdmin, async (_req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);
    const [rows] = await pool.query(
      `SELECT *
       FROM students
       WHERE COALESCE(NULLIF(status, ''), 'active') IN ('active', 'inactive')
       ORDER BY
         CASE WHEN COALESCE(NULLIF(status, ''), 'active') = 'active' THEN 0 ELSE 1 END,
         name ASC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Admin students error:", err);
    res.status(500).json({ message: "Failed to load learner register" });
  }
});

app.patch("/api/admin/students/:id/status", authAdmin, async (req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);

    const studentId = Number(req.params.id);
    const nextStatus = normalizeStudentLifecycleStatus(req.body?.status);
    if (!Number.isInteger(studentId) || studentId <= 0) {
      return res.status(400).json({ message: "Invalid learner id" });
    }
    if (!nextStatus) {
      return res.status(400).json({ message: "Learner status must be active or paused" });
    }

    const [[student]] = await pool.query(
      `SELECT id, name, class_level, stream,
              COALESCE(NULLIF(status, ''), 'active') AS status
       FROM students
       WHERE id = ?
       LIMIT 1`,
      [studentId]
    );
    if (!student) {
      return res.status(404).json({ message: "Learner not found" });
    }
    if (![STUDENT_LIFECYCLE.ACTIVE, STUDENT_LIFECYCLE.PAUSED].includes(student.status)) {
      return res.status(409).json({
        message: "This learner is managed by the promotion archive and cannot be paused here",
      });
    }

    if (student.status !== nextStatus) {
      await pool.query("UPDATE students SET status = ? WHERE id = ?", [nextStatus, studentId]);
    }

    const [[updatedStudent]] = await pool.query("SELECT * FROM students WHERE id = ?", [studentId]);
    try {
      updatedStudent.subjects = Array.isArray(updatedStudent.subjects)
        ? updatedStudent.subjects
        : updatedStudent.subjects
          ? JSON.parse(updatedStudent.subjects)
          : [];
    } catch {
      updatedStudent.subjects = [];
    }
    const paused = nextStatus === STUDENT_LIFECYCLE.PAUSED;

    queueAdminYearSnapshotRefresh(pool, paused ? "student-pause" : "student-restore");
    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: paused ? "PAUSE_LEARNER" : "RESTORE_LEARNER",
      entityType: "student",
      entityId: studentId,
      description: `${paused ? "Paused" : "Restored"} ${student.name} (${student.class_level} ${student.stream}); academic records retained`,
      ipAddress: extractClientIp(req),
    });

    return res.json({
      ...updatedStudent,
      message: paused
        ? "Learner paused. Academic records were retained."
        : "Learner restored to active school lists.",
    });
  } catch (err) {
    console.error("Update learner status error:", err);
    return res.status(500).json({ message: "Failed to update learner status" });
  }
});

      // DELETE /api/students/:id  (admin only)
      app.delete("/api/admin/students/:id", authAdmin, requireAdminReauth, async (req, res) => {
        try {
          const { id } = req.params;
      
          const [result] = await pool.query(
            "DELETE FROM students WHERE id = ?",
            [id]
          );
      
          if (result.affectedRows === 0) {
            return res.status(404).json({ message: "Student not found" });
          }

          queueAdminYearSnapshotRefresh(pool, "student-delete");
          res.json({
            message: "Student deleted successfully",
            deletedId: id,
            affectedRows: result.affectedRows,
          });
        } catch (err) {
          console.error("Error deleting student:", err);
          res.status(500).json({ message: "Server error while deleting student" });
        }
      });
      
// ===============================
// ADMIN → TEACHERS
// ===============================
app.get("/api/admin/teachers", authAdmin, async (req, res) => {
  try {
    await ensureTeacherAccountLifecycleColumns(pool);
    const includeRetired = ["1", "true", "yes", "all"].includes(
      String(req.query.includeRetired || "").trim().toLowerCase()
    );
    const [rows] = await pool.query(
      `SELECT id, name, email, subject1, subject2, created_at,
              COALESCE(NULLIF(account_status, ''), 'active') AS account_status,
              retired_at, retired_reason
       FROM teachers
       ${includeRetired ? "" : "WHERE COALESCE(NULLIF(account_status, ''), 'active') = 'active' AND retired_at IS NULL"}
       ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Error loading teachers:", err);
    res.status(500).json({ message: "Failed to load teachers" });
  }
});

app.post("/api/admin/teachers", authAdmin, async (req, res) => {
  try {
    const { name, email, subject1, subject2 } = req.body;

    if (!name || !email) {
      return res.status(400).json({ message: "Name and email required" });
    }

    const [result] = await pool.query(
      `INSERT INTO teachers (name, email, subject1, subject2)
       VALUES (?, ?, ?, ?)`,
      [name, email, subject1 || null, subject2 || null]
    );

    const [rows] = await pool.query(
      "SELECT * FROM teachers WHERE id = ?",
      [result.insertId]
    );

    res.status(201).json(rows[0]);
  } catch (err) {
    console.error("Error adding teacher:", err);
    res.status(500).json({ message: "Failed to add teacher" });
  }
});


// ===============================
// ADMIN → ADD TEACHER
// ===============================
app.post("/api/teachers", authAdmin, async (req, res) => {
  try {
    const { name, email, subject1, subject2 } = req.body;
    const normalizedName = String(name || "").trim();
    const normalizedEmail = String(email || "").trim().toLowerCase();

    if (!normalizedName || !normalizedEmail) {
      return res.status(400).json({
        message: "Name and email are required",
      });
    }

    const [existing] = await pool.query(
      "SELECT id FROM teachers WHERE LOWER(TRIM(email)) = ? LIMIT 1",
      [normalizedEmail]
    );

    if (existing.length > 0) {
      return res.status(400).json({
        message: "Teacher with this email already exists",
      });
    }

    // The random placeholder cannot be used to log in and is replaced only
    // after the teacher completes the verified email-code password flow.
    const placeholderPasswordHash = await bcrypt.hash(
      crypto.randomBytes(48).toString("hex"),
      12
    );
    const [result] = await pool.query(
      `INSERT INTO teachers
        (name, email, subject1, subject2, password_hash, is_verified)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [
        normalizedName,
        normalizedEmail,
        subject1 || null,
        subject2 || null,
        placeholderPasswordHash,
      ]
    );

    const [rows] = await pool.query(
      `SELECT id, name, email, subject1, subject2, created_at
       FROM teachers WHERE id = ?`,
      [result.insertId]
    );

    const teacher = rows[0];
    queueAdminYearSnapshotRefresh(pool, "teacher-create");
    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "CREATE_TEACHER_ACCOUNT",
      entityType: "teacher",
      entityId: teacher.id,
      description: `Created teacher account for ${normalizedName} (${normalizedEmail})`,
      ipAddress: extractClientIp(req),
    });

    Promise.resolve()
      .then(() => sendTeacherAccountProvisionedEmail(normalizedEmail, normalizedName))
      .catch((emailError) => {
        console.warn("Teacher account setup email failed:", emailError.message);
      });

    res.status(201).json({
      ...teacher,
      setup_required: true,
      message:
        "Teacher account created. They can use First login / Set password on the teacher login screen.",
    });
  } catch (err) {
    console.error("Error adding teacher:", err);
    res.status(500).json({ message: "Failed to add teacher" });
  }
});
// ADMIN → RETIRE TEACHER ACCOUNT
app.delete("/api/admin/teachers/:id", authAdmin, requireAdminReauth, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const teacherId = Number(req.params.id);
    const adminId = Number(req.admin?.id) || 1;
    const retiredReason = String(req.body?.reason || "").trim() || "Teacher left school";
    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({ message: "Invalid teacher id" });
    }

    await ensureTeacherAccountLifecycleColumns(pool);
    await ensureTeacherAssignmentLifecycleColumns(pool);
    const hasAlevelAssignmentsTable = await ensureALevelTeacherSubjectLifecycleColumns(pool);
    await conn.beginTransaction();

    const [[teacher]] = await conn.query(
      `SELECT id, name, email, COALESCE(NULLIF(account_status, ''), 'active') AS account_status
       FROM teachers WHERE id = ? FOR UPDATE`,
      [teacherId]
    );

    if (!teacher) {
      await conn.rollback();
      return res.status(404).json({ message: "Teacher not found" });
    }
    if (teacher.account_status === "retired") {
      await conn.rollback();
      return res.status(409).json({ message: "This teacher account is already retired." });
    }

    const [[oLevelMarksMeta]] = await conn.query(
      `SELECT COUNT(*) AS count
       FROM marks m
       WHERE m.teacher_id = ?
          OR m.assignment_id IN (
            SELECT ta.id FROM teacher_assignments ta WHERE ta.teacher_id = ?
          )`,
      [teacherId, teacherId]
    );

    let aLevelMarksCount = 0;
    if (hasAlevelAssignmentsTable) {
      const [[aLevelMarksMeta]] = await conn.query(
        `SELECT COUNT(*) AS count
         FROM alevel_marks am
         WHERE am.teacher_id = ?
            OR am.assignment_id IN (
              SELECT ats.id FROM alevel_teacher_subjects ats WHERE ats.teacher_id = ?
            )`,
        [teacherId, teacherId]
      );
      aLevelMarksCount = Number(aLevelMarksMeta?.count || 0);
    }

    const [oLevelCleanup] = await conn.query(
      `UPDATE teacher_assignments
       SET assignment_status = 'inactive',
           ended_at = COALESCE(ended_at, NOW()),
           ended_reason = COALESCE(ended_reason, 'Teacher account retired; marks retained'),
           ended_by_admin_id = COALESCE(ended_by_admin_id, ?)
       WHERE teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [adminId, teacherId]
    );

    let aLevelCleanupCount = 0;
    if (hasAlevelAssignmentsTable) {
      const [aLevelCleanup] = await conn.query(
        `UPDATE alevel_teacher_subjects
         SET assignment_status = 'inactive',
             ended_at = COALESCE(ended_at, NOW()),
             ended_reason = COALESCE(ended_reason, 'Teacher account retired; marks retained'),
             ended_by_admin_id = COALESCE(ended_by_admin_id, ?)
         WHERE teacher_id = ?
           AND COALESCE(assignment_status, 'active') = 'active'
           AND ended_at IS NULL`,
        [adminId, teacherId]
      );
      aLevelCleanupCount = aLevelCleanup.affectedRows || 0;
    }

    const [retirement] = await conn.query(
      `UPDATE teachers
       SET account_status = 'retired',
           retired_at = NOW(),
           retired_reason = ?,
           retired_by_admin_id = ?
       WHERE id = ?
         AND COALESCE(NULLIF(account_status, ''), 'active') = 'active'`,
      [retiredReason, adminId, teacherId]
    );

    if (retirement.affectedRows === 0) {
      await conn.rollback();
      return res.status(409).json({ message: "This teacher account could not be retired." });
    }

    await conn.commit();
    queueAdminYearSnapshotRefresh(pool, "teacher-retire");

    await logAuditEvent({
      userId: adminId,
      userRole: "admin",
      action: "RETIRE_TEACHER_ACCOUNT",
      entityType: "teacher",
      entityId: teacherId,
      description: `Retired ${teacher.name} (#${teacherId}); preserved ${Number(oLevelMarksMeta?.count || 0)} O-Level and ${aLevelMarksCount} A-Level mark rows`,
      ipAddress: extractClientIp(req),
    });

    return res.json({
      message: "Teacher account retired. Existing marks and assignment history were retained.",
      action: "retired",
      retiredId: teacherId,
      deletedId: teacherId,
      affectedRows: retirement.affectedRows,
      retainedMarks: {
        oLevel: Number(oLevelMarksMeta?.count || 0),
        aLevel: aLevelMarksCount,
      },
      endedAssignments: {
        oLevel: oLevelCleanup.affectedRows || 0,
        aLevel: aLevelCleanupCount,
      },
    });
  } catch (err) {
    await conn.rollback();
    console.error("Error deleting teacher:", err);
    res.status(500).json({ message: "Failed to delete teacher" });
  } finally {
    conn.release();
  }
});

// ADMIN -> PERMANENTLY DELETE A RETIRED TEACHER ACCOUNT
app.delete("/api/admin/teachers/:id/permanent", authAdmin, requireAdminReauth, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const teacherId = Number(req.params.id);
    const adminId = Number(req.admin?.id) || 1;
    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({ message: "Invalid teacher id" });
    }

    await ensureTeacherAccountLifecycleColumns(pool);
    await ensureTeacherAssignmentLifecycleColumns(pool);
    const hasAlevelAssignmentsTable = await ensureALevelTeacherSubjectLifecycleColumns(pool);
    await conn.beginTransaction();

    const [[teacher]] = await conn.query(
      `SELECT id, name, email, COALESCE(NULLIF(account_status, ''), 'active') AS account_status
       FROM teachers
       WHERE id = ?
       FOR UPDATE`,
      [teacherId]
    );

    if (!teacher) {
      await conn.rollback();
      return res.status(404).json({ message: "Teacher not found" });
    }
    if (teacher.account_status !== "retired") {
      await conn.rollback();
      return res.status(409).json({
        message: "Retire this teacher and complete the handover before deleting the account permanently.",
      });
    }

    const [[oLevelAssignments]] = await conn.query(
      `SELECT COUNT(*) AS count
       FROM teacher_assignments
       WHERE teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [teacherId]
    );

    let aLevelAssignmentsCount = 0;
    if (hasAlevelAssignmentsTable) {
      const [[aLevelAssignments]] = await conn.query(
        `SELECT COUNT(*) AS count
         FROM alevel_teacher_subjects
         WHERE teacher_id = ?
           AND COALESCE(assignment_status, 'active') = 'active'
           AND ended_at IS NULL`,
        [teacherId]
      );
      aLevelAssignmentsCount = Number(aLevelAssignments?.count || 0);
    }

    const activeAssignmentCount = Number(oLevelAssignments?.count || 0) + aLevelAssignmentsCount;
    if (activeAssignmentCount > 0) {
      await conn.rollback();
      return res.status(409).json({
        message: `Complete the handover first. This teacher still has ${activeAssignmentCount} active assignment${activeAssignmentCount === 1 ? "" : "s"}.`,
      });
    }

    if (await tableExists(conn, "timetable_teacher_availability")) {
      await conn.query("DELETE FROM timetable_teacher_availability WHERE teacher_id = ?", [teacherId]);
    }
    if (await tableExists(conn, "ark_teacher_login_notice_acknowledgments")) {
      await conn.query(
        "DELETE FROM ark_teacher_login_notice_acknowledgments WHERE teacher_id = ?",
        [teacherId]
      );
    }
    if (
      await tableExists(conn, "teacher_password_resets") &&
      await columnExists(conn, "teacher_password_resets", "teacher_id")
    ) {
      await conn.query("DELETE FROM teacher_password_resets WHERE teacher_id = ?", [teacherId]);
    }

    let deletionMode = "hard_delete";
    try {
      const [deletion] = await conn.query(
        `DELETE FROM teachers
         WHERE id = ?
           AND COALESCE(NULLIF(account_status, ''), 'active') = 'retired'`,
        [teacherId]
      );
      if (deletion.affectedRows !== 1) {
        await conn.rollback();
        return res.status(409).json({ message: "This retired teacher could not be deleted." });
      }
    } catch (deleteError) {
      if (!["ER_ROW_IS_REFERENCED", "ER_ROW_IS_REFERENCED_2"].includes(deleteError?.code)) {
        throw deleteError;
      }

      deletionMode = "historical_tombstone";
      const disabledPasswordHash = await bcrypt.hash(crypto.randomBytes(48).toString("hex"), 12);
      const [anonymized] = await conn.query(
        `UPDATE teachers
         SET name = ?,
             email = ?,
             subject1 = NULL,
             subject2 = NULL,
             password_hash = ?,
             account_status = 'deleted',
             retired_reason = 'Permanently deleted after handover'
         WHERE id = ?
           AND COALESCE(NULLIF(account_status, ''), 'active') = 'retired'`,
        [
          `Former Teacher #${teacherId}`,
          `deleted-teacher-${teacherId}@invalid.local`,
          disabledPasswordHash,
          teacherId,
        ]
      );
      if (anonymized.affectedRows !== 1) {
        await conn.rollback();
        return res.status(409).json({ message: "This retired teacher could not be deleted." });
      }
    }

    await conn.commit();
    queueAdminYearSnapshotRefresh(pool, "teacher-permanent-delete");

    try {
      await logAuditEvent({
        userId: adminId,
        userRole: "admin",
        action: "DELETE_RETIRED_TEACHER_ACCOUNT",
        entityType: "teacher",
        entityId: teacherId,
        description: `Permanently deleted retired teacher account for ${teacher.name} (${teacher.email}, #${teacherId}); historical marks and ended assignments retained (${deletionMode})`,
        ipAddress: extractClientIp(req),
      });
    } catch (auditError) {
      console.warn("Teacher permanent deletion audit failed:", auditError.message);
    }

    return res.json({
      message: "Retired teacher account deleted permanently. Historical marks and ended assignments were retained.",
      action: "deleted",
      deletedId: teacherId,
      deletionMode,
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error("Error permanently deleting teacher:", err);
    return res.status(500).json({ message: "Failed to permanently delete teacher" });
  } finally {
    conn.release();
  }
});


// ===============================
// ADMIN → STUDENTS
// ===============================
app.get("/api/students", authAdmin, async (req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);
    const [rows] = await pool.query(
      `SELECT *
       FROM students
       WHERE COALESCE(NULLIF(status, ''), 'active') = 'active'
       ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error("Error loading students:", err);
    res.status(500).json({ message: "Failed to load students" });
  }
});

app.post("/api/students", authAdmin, async (req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);
    const { name, gender, dob, class_level, stream, subjects } = req.body;

    if (!name || !class_level || !stream) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    // Guard against accidental duplicate submissions on slow networks.
    const [existing] = await pool.query(
      `SELECT id, name, class_level, stream, dob
       FROM students
       WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
         AND class_level = ?
         AND stream = ?
         AND (dob <=> ?)
       LIMIT 1`,
      [name, class_level, stream, dob || null]
    );

    if (existing.length > 0) {
      return res.status(409).json({
        message: "Possible duplicate learner detected. This learner already exists for the same class/stream/date of birth.",
        existing: existing[0],
      });
    }

    const subjectsJson = JSON.stringify(subjects || []);

    const [result] = await pool.query(
      `INSERT INTO students
       (name, gender, dob, class_level, stream, subjects)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [name, gender, dob, class_level, stream, subjectsJson]
    );

    const [rows] = await pool.query(
      "SELECT * FROM students WHERE id = ?",
      [result.insertId]
    );

    queueAdminYearSnapshotRefresh(pool, "student-create");
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error("Error adding student:", err);
    res.status(500).json({ message: "Failed to add student" });
  }
});
// ===============================
// LOOKUP → TEACHERS (Admin UI)
// ===============================
app.get("/api/teachers", authAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, name, email
       FROM teachers
       ORDER BY name`
    );
    res.json(rows);
  } catch (err) {
    console.error("Error loading teachers:", err);
    res.status(500).json({ message: "Failed to load teachers" });
  }
});
// ===============================
// LOOKUP → SUBJECTS
// ===============================
app.get("/api/subjects", async (req, res) => {
  try {
    try {
      const [rows] = await pool.query(
        "SELECT id, name FROM subjects ORDER BY name"
      );
      return res.json(rows);
    } catch {
      // fallback: derive from assignments
      const [rows] = await pool.query(
        "SELECT DISTINCT subject FROM teacher_assignments ORDER BY subject"
      );
      const mapped = rows.map((r, i) => ({
        id: i + 1,
        name: r.subject,
      }));
      return res.json(mapped);
    }
  } catch (err) {
    console.error("Error loading subjects:", err);
    res.status(500).json({ message: "Failed to load subjects" });
  }
});
// ===============================
// LOOKUP → CLASSES
// ===============================
app.get("/api/classes", async (req, res) => {
  try {
    try {
      const [rows] = await pool.query(
        "SELECT id, name FROM classes ORDER BY name"
      );
      return res.json(rows);
    } catch {
      const [rows] = await pool.query(
        "SELECT DISTINCT class_level FROM teacher_assignments ORDER BY class_level"
      );
      const mapped = rows.map((r, i) => ({
        id: i + 1,
        name: r.class_level,
      }));
      return res.json(mapped);
    }
  } catch (err) {
    console.error("Error loading classes:", err);
    res.status(500).json({ message: "Failed to load classes" });
  }
});
// LOOKUP → TEACHERS (no admin auth, safe)
app.get("/api/lookup/teachers", async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, name FROM teachers ORDER BY name"
    );
    res.json(rows);
  } catch (err) {
    console.error("Lookup teachers error:", err);
    res.status(500).json({ message: "Failed to load teachers" });
  }
});

// ===============================
// ADMIN → ASSIGN SUBJECT TO TEACHER
// ===============================
app.post("/api/admin/assignments", authAdmin, async (req, res) => {
  let conn;
  try {
    const teacherId = Number(req.body?.teacherId);
    const class_level = String(req.body?.class_level || "").trim();
    const stream = String(req.body?.stream || "").trim();
    const subject = String(req.body?.subject || "").trim();
    const replaceAssignmentId = Number(req.body?.replaceAssignmentId || 0);
    const replaceReason = String(req.body?.replaceReason || "").trim();

    if (!teacherId || !class_level || !stream || !subject) {
      return res.status(400).json({
        message: "teacherId, class_level, stream and subject are required",
      });
    }

    await ensureTeacherAccountLifecycleColumns(pool);
    await ensureTeacherAssignmentLifecycleColumns(pool);
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [[teacherRow]] = await conn.query(
      `SELECT id, name FROM teachers
       WHERE id = ?
         AND COALESCE(NULLIF(account_status, ''), 'active') = 'active'
         AND retired_at IS NULL
       LIMIT 1`,
      [teacherId]
    );

    if (!teacherRow) {
      await conn.rollback();
      return res.status(404).json({ message: "Teacher not found" });
    }

    const [existing] = await conn.query(
      `SELECT id FROM teacher_assignments
       WHERE teacher_id = ?
         AND class_level = ?
         AND stream = ?
         AND subject = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [teacherId, class_level, stream, subject]
    );

    if (existing.length > 0) {
      await conn.rollback();
      return res.status(409).json({
        message: "This assignment already exists",
      });
    }

    const [conflict] = await conn.query(
      `SELECT ta.id, ta.teacher_id, t.name AS teacher_name
       FROM teacher_assignments ta
       LEFT JOIN teachers t ON t.id = ta.teacher_id
       WHERE ta.class_level = ?
         AND ta.stream = ?
         AND ta.subject = ?
         AND COALESCE(ta.assignment_status, 'active') = 'active'
         AND ta.ended_at IS NULL
       FOR UPDATE`,
      [class_level, stream, subject]
    );

    const activeConflict = conflict[0] || null;
    if (activeConflict && (!replaceAssignmentId || Number(activeConflict.id) !== replaceAssignmentId)) {
      await conn.rollback();
      return res.status(409).json({
        message: `This subject is already assigned to ${activeConflict.teacher_name || "another teacher"} for ${class_level} ${stream}. Use Replace Teacher to hand this slot over without deleting marks.`,
        activeAssignment: activeConflict,
      });
    }

    if (replaceAssignmentId && !activeConflict) {
      await conn.rollback();
      return res.status(404).json({
        message: "The assignment being replaced is no longer active.",
      });
    }

    if (activeConflict && Number(activeConflict.teacher_id) === teacherId) {
      await conn.rollback();
      return res.status(409).json({
        message: "This teacher already owns the active assignment for this subject and stream.",
      });
    }

    const [result] = await conn.query(
      `INSERT INTO teacher_assignments
       (teacher_id, class_level, stream, subject, assignment_status, created_at)
       VALUES (?, ?, ?, ?, 'active', NOW())`,
      [teacherId, class_level, stream, subject]
    );

    if (activeConflict) {
      await conn.query(
        `UPDATE teacher_assignments
         SET assignment_status = 'inactive',
             ended_at = NOW(),
             ended_reason = ?,
             ended_by_admin_id = ?,
             replaced_by_assignment_id = ?
         WHERE id = ?`,
        [
          replaceReason || `Replaced by ${teacherRow.name || `teacher #${teacherId}`}`,
          Number(req.admin?.id) || 1,
          result.insertId,
          activeConflict.id,
        ]
      );
    }

    await conn.commit();
    conn.release();
    conn = null;

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: activeConflict ? "REPLACE_ASSIGNMENT_TEACHER" : "ASSIGN_SUBJECT",
      entityType: "subject",
      entityId: Number(result.insertId),
      description: activeConflict
        ? `${subject} in ${class_level} ${stream} handed over from ${activeConflict.teacher_name || `teacher #${activeConflict.teacher_id}`} (#${activeConflict.teacher_id}) to ${teacherRow.name || `teacher #${teacherId}`} (#${teacherId})`
        : `${subject} assigned to ${class_level} ${stream} (${teacherRow.name || `teacher #${teacherId}`}, #${teacherId})`,
      ipAddress: extractClientIp(req),
    });

    queueAdminYearSnapshotRefresh(pool, activeConflict ? "olevel-assignment-replace" : "olevel-assignment-create");
    res.status(201).json({
      id: result.insertId,
      teacherId,
      teacher_name: teacherRow.name,
      class_level,
      stream,
      subject,
      assignment_status: "active",
      replacedAssignmentId: activeConflict?.id || null,
    });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Assignment create rollback error:", rollbackError); }
      conn.release();
    }
    console.error("Error assigning subject:", err);
    res.status(500).json({ message: "Failed to assign subject" });
  }
});
// delete assignment 
app.delete("/api/admin/assignments/:id", authAdmin, requireAdminReauth, async (req, res) => {
  let conn;
  try {
    const assignmentId = Number(req.params.id);
    if (!Number.isInteger(assignmentId) || assignmentId <= 0) {
      return res.status(400).json({ message: "Invalid assignment id" });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [[assignmentRow]] = await conn.query(
      `SELECT ta.id, ta.teacher_id, ta.class_level, ta.stream, ta.subject,
              COALESCE(ta.assignment_status, 'active') AS assignment_status,
              ta.ended_at,
              COALESCE(t.name, CONCAT('Teacher #', ta.teacher_id)) AS teacher_name
       FROM teacher_assignments ta
       LEFT JOIN teachers t ON t.id = ta.teacher_id
       WHERE ta.id = ?`,
      [assignmentId]
    );

    if (!assignmentRow) {
      await conn.rollback();
      return res.status(404).json({ message: "Assignment not found" });
    }

    const [[marksMeta]] = await conn.query(
      `SELECT COUNT(*) AS count
       FROM marks
       WHERE assignment_id = ?`,
      [assignmentId]
    );

    if (Number(marksMeta?.count || 0) > 0) {
      const [result] = await conn.query(
        `UPDATE teacher_assignments
         SET assignment_status = 'inactive',
             ended_at = COALESCE(ended_at, NOW()),
             ended_reason = COALESCE(?, ended_reason, 'Ended by admin; marks retained'),
             ended_by_admin_id = COALESCE(ended_by_admin_id, ?)
         WHERE id = ?`,
        [
          String(req.body?.reason || "").trim() || "Ended by admin; marks retained",
          Number(req.admin?.id) || 1,
          assignmentId,
        ]
      );

      if (result.affectedRows === 0) {
        await conn.rollback();
        return res.status(404).json({ message: "Assignment not found" });
      }

      await conn.commit();
      conn.release();
      conn = null;

      await logAuditEvent({
        userId: Number(req.admin?.id) || 1,
        userRole: "admin",
        action: "END_ASSIGNMENT",
        entityType: "subject",
        entityId: assignmentId,
        description: `Ended ${assignmentRow.subject} assignment for ${assignmentRow.class_level} ${assignmentRow.stream} (${assignmentRow.teacher_name}); retained ${marksMeta.count} mark rows`,
        ipAddress: extractClientIp(req),
      });

      queueAdminYearSnapshotRefresh(pool, "olevel-assignment-end");
      return res.json({
        message: "Assignment ended. Existing marks were retained for reports and history.",
        action: "ended",
        retainedMarks: Number(marksMeta.count || 0),
      });
    }

    await conn.query(
      `UPDATE teacher_assignments
       SET replaced_by_assignment_id = NULL
       WHERE replaced_by_assignment_id = ?`,
      [assignmentId]
    );

    const [result] = await conn.query("DELETE FROM teacher_assignments WHERE id = ?", [assignmentId]);

    if (result.affectedRows === 0) {
      await conn.rollback();
      return res.status(404).json({ message: "Assignment not found" });
    }

    await conn.commit();
    conn.release();
    conn = null;

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "REMOVE_EMPTY_ASSIGNMENT",
      entityType: "subject",
      entityId: assignmentId,
      description: `Removed empty ${assignmentRow.subject} assignment for ${assignmentRow.class_level} ${assignmentRow.stream} (${assignmentRow.teacher_name}, #${assignmentRow.teacher_id})`,
      ipAddress: extractClientIp(req),
    });

    queueAdminYearSnapshotRefresh(pool, "olevel-assignment-delete");
    res.json({ message: "Empty assignment deleted successfully", action: "deleted", retainedMarks: 0 });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Rollback error:", rollbackError); }
      conn.release();
    }
    console.error("Delete assignment error:", err);
    res.status(500).json({ message: "Failed to delete assignment" });
  }
});


// ===============================
// ADMIN → MARKS DETAIL (PREVIEW)
// ===============================
app.get("/api/admin/marks-detail", authAdmin, async (req, res) => {
  try {
    const assignmentId = parseInt(req.query.assignmentId, 10);
    const term = req.query.term;
    const year = parseInt(req.query.year, 10);
    const aoi = req.query.aoi;

    if (!assignmentId || !term || !year || !aoi) {
      return res.status(400).json({
        message: "assignmentId, term, year and aoi are required",
      });
    }

    // Normalize (IMPORTANT — fixes empty previews)
    const normTerm = term.trim();
    const normAoi = aoi.trim().toUpperCase();

    await ensureStudentLifecycleColumns(pool);
    const [[assignment]] = await pool.query(
      `SELECT id, teacher_id, subject, class_level, stream
       FROM teacher_assignments
       WHERE id = ?`,
      [assignmentId]
    );

    if (!assignment) {
      return res.status(404).json({ message: "Assignment not found." });
    }

    const [savedRows] = await pool.query(
      `
      SELECT
        m.id AS mark_id,
        m.assignment_id,
        s.id AS student_id,
        s.name AS student_name,
        s.gender,
        s.class_level,
        s.stream,
        m.score,
        m.status,
        m.term,
        m.year,
        m.aoi_label,
        'saved' AS entry_state
      FROM marks m
      JOIN students s ON s.id = m.student_id
      WHERE
        m.assignment_id = ?
        AND m.term = ?
        AND m.year = ?
        AND m.aoi_label = ?
      ORDER BY m.id DESC
      `,
      [assignmentId, normTerm, year, normAoi]
    );

    const [candidateRows] = await pool.query(
      `SELECT id AS student_id, name AS student_name, gender, class_level, stream
       FROM students
       WHERE class_level = ?
         AND stream = ?
         AND COALESCE(NULLIF(status, ''), 'active') = 'active'
       ORDER BY name`,
      [assignment.class_level, assignment.stream]
    );

    const candidateIds = candidateRows.map((row) => Number(row.student_id));
    const registeredIds = await getRegisteredStudentIdsForSubject(
      pool,
      candidateIds,
      assignment.subject,
      year
    );

    const [participationRows] = await pool.query(
      `SELECT DISTINCT m.student_id
       FROM marks m
       JOIN teacher_assignments ta ON ta.id = m.assignment_id
       WHERE ta.class_level = ?
         AND ta.stream = ?
         AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
         AND m.term = ?
         AND m.year = ?`,
      [assignment.class_level, assignment.stream, assignment.subject, normTerm, year]
    );
    participationRows.forEach((row) => registeredIds.add(Number(row.student_id)));

    const rowsByStudent = new Map();
    savedRows.forEach((row) => {
      const studentId = Number(row.student_id);
      if (!rowsByStudent.has(studentId)) rowsByStudent.set(studentId, row);
    });

    candidateRows.forEach((student) => {
      const studentId = Number(student.student_id);
      if (!registeredIds.has(studentId) || rowsByStudent.has(studentId)) return;
      rowsByStudent.set(studentId, {
        mark_id: null,
        assignment_id: assignmentId,
        ...student,
        score: null,
        status: null,
        term: normTerm,
        year,
        aoi_label: normAoi,
        entry_state: "not_entered",
      });
    });

    const rows = Array.from(rowsByStudent.values()).sort((left, right) =>
      String(left.student_name || "").localeCompare(String(right.student_name || ""))
    );

    res.json(rows);
  } catch (err) {
    console.error("Error loading admin marks detail:", err);
    res.status(500).json({ message: "Failed to load marks detail" });
  }
});

// Create a mark where the teacher did not submit any entry for the learner.
app.post("/api/admin/marks/override", authAdmin, async (req, res) => {
  const assignmentId = Number(req.body?.assignmentId);
  const studentId = Number(req.body?.studentId);
  const year = Number(req.body?.year);
  const term = String(req.body?.term || "").trim();
  const requestedComponent = String(req.body?.aoi || "").trim().toUpperCase();
  let conn;

  if (
    !Number.isInteger(assignmentId) || assignmentId <= 0 ||
    !Number.isInteger(studentId) || studentId <= 0 ||
    !Number.isInteger(year) || year <= 0 ||
    !term || !requestedComponent
  ) {
    return res.status(400).json({ message: "Assignment, learner, term, year and assessment are required." });
  }

  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    await ensureStudentLifecycleColumns(conn);

    const [[assignment]] = await conn.query(
      `SELECT id, teacher_id, subject, class_level, stream
       FROM teacher_assignments
       WHERE id = ?
       FOR UPDATE`,
      [assignmentId]
    );
    if (!assignment) {
      await conn.rollback();
      return res.status(404).json({ message: "Assignment not found." });
    }

    const [[student]] = await conn.query(
      `SELECT id AS student_id, name AS student_name, gender, class_level, stream
       FROM students
       WHERE id = ?
         AND class_level = ?
         AND stream = ?
         AND COALESCE(NULLIF(status, ''), 'active') = 'active'
       FOR UPDATE`,
      [studentId, assignment.class_level, assignment.stream]
    );
    if (!student) {
      await conn.rollback();
      return res.status(400).json({ message: "The learner is not active in this assignment's class and stream." });
    }

    const allowedComponents = getOLevelMarkEntryComponents(term, year);
    if (!allowedComponents.includes(requestedComponent)) {
      await conn.rollback();
      return res.status(400).json({
        message: `${requestedComponent} is not available for ${term} ${year}.`,
      });
    }

    const registeredIds = await getRegisteredStudentIdsForSubject(
      conn,
      [studentId],
      assignment.subject,
      year
    );
    if (!registeredIds.has(studentId)) {
      const [[participation]] = await conn.query(
        `SELECT m.id
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE m.student_id = ?
           AND ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.term = ?
           AND m.year = ?
         LIMIT 1`,
        [studentId, assignment.class_level, assignment.stream, assignment.subject, term, year]
      );
      if (!participation) {
        await conn.rollback();
        return res.status(400).json({ message: `The learner is not registered for ${assignment.subject}.` });
      }
    }

    let override;
    try {
      override = normalizeAdminMarkOverride({
        component: requestedComponent,
        status: req.body?.status,
        score: req.body?.score,
      });
    } catch (validationError) {
      await conn.rollback();
      return res.status(400).json({ message: validationError.message });
    }

    const [result] = await conn.query(
      `INSERT INTO marks
        (teacher_id, assignment_id, student_id, score, status, year, term, aoi_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        id = LAST_INSERT_ID(id),
        score = VALUES(score),
        status = VALUES(status),
        teacher_id = VALUES(teacher_id)`,
      [
        assignment.teacher_id,
        assignmentId,
        studentId,
        override.score,
        override.status,
        year,
        term,
        override.component,
      ]
    );
    const markId = Number(result.insertId);

    await conn.commit();

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "ADMIN_CREATE_MISSING_MARK",
      entityType: "marks",
      entityId: markId || assignmentId,
      description: `Entered previously unsubmitted ${assignment.subject} ${override.component} for ${student.student_name} (${student.class_level} ${student.stream}, ${term} ${year}): ${override.status === "Missed" ? "Missed" : override.score}`,
      ipAddress: extractClientIp(req),
    });
    queueAdminYearSnapshotRefresh(pool, "admin-create-missing-mark");

    return res.json({
      message: `${student.student_name}'s ${override.component} score was entered.`,
      mark: {
        mark_id: markId,
        assignment_id: assignmentId,
        student_id: studentId,
        student_name: student.student_name,
        gender: student.gender,
        class_level: student.class_level,
        stream: student.stream,
        score: override.score,
        status: override.status,
        term,
        year,
        aoi_label: override.component,
        entry_state: "saved",
      },
    });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Rollback error:", rollbackError); }
    }
    console.error("Admin missing mark override error:", err);
    return res.status(500).json({ message: "Failed to enter the missing mark." });
  } finally {
    if (conn) conn.release();
  }
});

// ===============================
// ADMIN -> MARK OVERRIDE
// ===============================
app.patch("/api/admin/marks/:markId", authAdmin, async (req, res) => {
  const markId = Number(req.params.markId);
  let conn;

  if (!Number.isInteger(markId) || markId <= 0) {
    return res.status(400).json({ message: "A valid mark is required." });
  }

  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [[mark]] = await conn.query(
      `
      SELECT
        m.id AS mark_id,
        m.assignment_id,
        m.teacher_id,
        m.student_id,
        m.score,
        m.status,
        m.term,
        m.year,
        m.aoi_label,
        s.name AS student_name,
        s.gender,
        s.class_level,
        s.stream,
        ta.subject
      FROM marks m
      JOIN students s ON s.id = m.student_id
      JOIN teacher_assignments ta ON ta.id = m.assignment_id
      WHERE m.id = ?
      FOR UPDATE
      `,
      [markId]
    );

    if (!mark) {
      await conn.rollback();
      return res.status(404).json({ message: "That mark no longer exists." });
    }

    let override;
    try {
      override = normalizeAdminMarkOverride({
        component: mark.aoi_label,
        status: req.body?.status,
        score: req.body?.score,
      });
    } catch (validationError) {
      await conn.rollback();
      return res.status(400).json({ message: validationError.message });
    }

    const { component, score: nextScore, status: nextStatus } = override;
    const oldStatus = String(mark.status || "").trim() || (mark.score === null ? "Missed" : "Present");
    const oldScore = mark.score === null || mark.score === undefined ? null : Number(mark.score);
    const scoreUnchanged = oldScore === nextScore || (oldScore === null && nextScore === null);
    const statusUnchanged = oldStatus.toLowerCase() === nextStatus.toLowerCase();

    if (!scoreUnchanged || !statusUnchanged) {
      await conn.query(
        `UPDATE marks SET score = ?, status = ? WHERE id = ?`,
        [nextScore, nextStatus, markId]
      );
    }

    await conn.commit();

    const displayValue = (score, status) =>
      String(status || "").toLowerCase() === "missed" || score === null
        ? "Missed"
        : String(score);

    if (!scoreUnchanged || !statusUnchanged) {
      await logAuditEvent({
        userId: Number(req.admin?.id) || 1,
        userRole: "admin",
        action: "ADMIN_OVERRIDE_MARK",
        entityType: "marks",
        entityId: markId,
        description: `Overrode ${mark.subject} ${component} for ${mark.student_name} (${mark.class_level} ${mark.stream}, ${mark.term} ${mark.year}): ${displayValue(oldScore, oldStatus)} -> ${displayValue(nextScore, nextStatus)}`,
        ipAddress: extractClientIp(req),
      });
      queueAdminYearSnapshotRefresh(pool, "admin-mark-override");
    }

    res.json({
      message: scoreUnchanged && statusUnchanged
        ? "No score change was needed."
        : `${mark.student_name}'s ${component} score was updated.`,
      mark: {
        mark_id: markId,
        assignment_id: mark.assignment_id,
        student_id: mark.student_id,
        student_name: mark.student_name,
        gender: mark.gender,
        class_level: mark.class_level,
        stream: mark.stream,
        score: nextScore,
        status: nextStatus,
        term: mark.term,
        year: mark.year,
        aoi_label: component,
      },
    });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Rollback error:", rollbackError); }
    }
    console.error("Admin mark override error:", err);
    res.status(500).json({ message: "Failed to override mark." });
  } finally {
    if (conn) conn.release();
  }
});

// ===============================
// ADMIN → SCORE SHEET (NOTICEBOARD PDF SOURCE)
// ===============================
app.get("/api/admin/score-sheet", authAdmin, async (req, res) => {
  try {
    await ensureStudentLifecycleColumns(pool);
    const classLevel = String(req.query.class_level || "").trim();
    const stream = String(req.query.stream || "").trim();
    const term = String(req.query.term || "").trim();
    const year = parseInt(req.query.year, 10);

    if (!classLevel || !stream || !term || !year) {
      return res.status(400).json({
        message: "class_level, stream, term and year are required",
      });
    }

    const [subjectRows] = await pool.query(
      `
      SELECT
        ta.id AS assignment_id,
        ta.subject,
        COALESCE(t.name, '—') AS teacher_name
      FROM marks m
      JOIN teacher_assignments ta ON ta.id = m.assignment_id
      LEFT JOIN teachers t ON t.id = ta.teacher_id
      WHERE ta.class_level = ?
        AND ta.stream = ?
        AND m.term = ?
        AND m.year = ?
        AND m.aoi_label IN ('AOI1', 'AOI2', 'AOI3', 'EXAM80')
      GROUP BY ta.id, ta.subject, t.name
      ORDER BY ta.subject
      `,
      [classLevel, stream, term, year]
    );

    // Teacher handovers can leave marks under more than one assignment ID.
    // Collapse those IDs into one printable subject instead of duplicating or
    // silently omitting part of the subject's marks.
    const subjects = buildNoticeboardSubjectGroups(subjectRows);

    const assignmentIds = collectNoticeboardAssignmentIds(subjects);

    let students = [];
    let marks = [];
    if (assignmentIds.length > 0) {
      const placeholders = assignmentIds.map(() => "?").join(",");
      const [rows] = await pool.query(
        `
        SELECT
          id AS mark_id,
          assignment_id,
          student_id,
          aoi_label,
          score,
          status
        FROM marks
        WHERE term = ?
          AND year = ?
          AND assignment_id IN (${placeholders})
          AND aoi_label IN ('AOI1', 'AOI2', 'AOI3', 'EXAM80')
        ORDER BY id ASC
        `,
        [term, year, ...assignmentIds]
      );
      marks = rows || [];

      // Build this historical sheet from the marks in the selected period.
      // A later pause, promotion, graduation, or stream edit must not hide a
      // learner who submitted work while they belonged to this class.
      const [learnerRows] = await pool.query(
        `
        SELECT DISTINCT s.id, s.name, s.gender
        FROM marks m
        JOIN students s ON s.id = m.student_id
        WHERE m.term = ?
          AND m.year = ?
          AND m.assignment_id IN (${placeholders})
          AND m.aoi_label IN ('AOI1', 'AOI2', 'AOI3', 'EXAM80')
        ORDER BY s.name
        `,
        [term, year, ...assignmentIds]
      );
      students = learnerRows || [];
    }

    return res.json({
      class_level: classLevel,
      stream,
      term,
      year,
      students,
      subjects: subjects || [],
      marks,
    });
  } catch (err) {
    console.error("Score sheet source error:", err);
    return res.status(500).json({ message: "Failed to load score sheet data" });
  }
});
app.post("/api/teacher/marks", authTeacher, async (req, res) => {
  let conn;
  try {
    const teacherId = req.teacher.id;

    const assignmentId = parseInt(req.body.assignmentId, 10);
    const year = parseInt(req.body.year, 10);
    const term = req.body.term?.trim();
    const marks = req.body.marks;
    const clearMarks = Array.isArray(req.body.clearMarks) ? req.body.clearMarks : [];

    if (!assignmentId || !year || !term || !Array.isArray(marks)) {
      return res.status(400).json({ message: "Invalid marks payload" });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);

    // 1) Ensure assignment exists and belongs to this teacher
    const [[assignmentRow]] = await pool.query(
      `SELECT subject, class_level, stream
       FROM teacher_assignments
       WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [assignmentId, teacherId]
    );

    if (!assignmentRow) {
      return res.status(404).json({ message: "Assignment not found or not assigned to this teacher" });
    }

    const assignmentSubject = (assignmentRow.subject || "").trim();

    const [[existingMarksMeta]] = await pool.query(
      `SELECT COUNT(*) AS count
       FROM marks
       WHERE assignment_id = ?
         AND teacher_id = ?
         AND year = ?
         AND term = ?`,
      [assignmentId, teacherId, year, term]
    );
    const hasExistingMarks = Number(existingMarksMeta?.count || 0) > 0;

    // 2) Collect unique studentIds from payload (upserts + clears)
    const studentIds = Array.from(
      new Set(
        [...marks, ...clearMarks]
          .map((m) => Number(m.studentId))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );

    if (studentIds.length === 0) {
      return res.status(400).json({ message: "No valid studentIds provided" });
    }

    await ensureMarksArchiveTablesReady(pool);

    // 3) Start transaction and validate registrations in batch
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const registeredIdsSet = await getRegisteredStudentIdsForSubject(
      conn,
      studentIds,
      assignmentSubject,
      year
    );

    const notRegistered = studentIds.filter((id) => !registeredIdsSet.has(id));
    if (notRegistered.length > 0) {
      await conn.rollback();
      return res.status(400).json({
        message: `Students not registered for ${assignmentSubject}: ${notRegistered.join(",")}`,
      });
    }

    const allowedAois = getOLevelMarkEntryComponents(term, year);

    // 4) Clear explicitly emptied marks first
    for (const m of clearMarks) {
      const aoi = (m.aoi || "").trim().toUpperCase();
      const sid = Number(m.studentId);

      if (!aoi || !allowedAois.includes(aoi) || !Number.isInteger(sid) || sid <= 0) {
        await conn.rollback();
        return res.status(400).json({ message: "Invalid clearMarks payload" });
      }

      if (!registeredIdsSet.has(sid)) {
        await conn.rollback();
        return res.status(400).json({ message: `Student ${sid} is not registered for ${assignmentSubject}` });
      }

      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.student_id = ?
          AND m.year = ?
          AND m.term = ?
          AND CAST(m.aoi_label AS CHAR) = ?
        `,
        params: [assignmentRow.class_level, assignmentRow.stream, assignmentSubject, sid, year, term, aoi],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher cleared ${aoi} for ${assignmentSubject} in ${term} ${year}`,
        sourceAction: "CLEAR_MARKS",
      });

      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.student_id = ?
           AND m.year = ?
           AND m.term = ?
           AND m.aoi_label = ?`,
        [assignmentRow.class_level, assignmentRow.stream, assignmentSubject, sid, year, term, aoi]
      );
    }

    // 5) Validate each mark entry and insert/upsert using the transaction connection
    for (const m of marks) {
      const isMissed = m.score === "Missed";
      const aoi = (m.aoi || "").trim().toUpperCase();

      if (!aoi || !allowedAois.includes(aoi)) {
        await conn.rollback();
        return res.status(400).json({
          message: `Each mark must include a valid AOI (${allowedAois.join(", ")})`,
        });
      }

      // Ensure the student is actually part of the validated list (extra safety)
      const sid = Number(m.studentId);
      if (!registeredIdsSet.has(sid)) {
        await conn.rollback();
        return res.status(400).json({ message: `Student ${sid} is not registered for ${assignmentSubject}` });
      }

      // score presence/format for present students
      if (!isMissed) {
        if (
          m.score === "" ||
          m.score === null ||
          m.score === undefined ||
          Number.isNaN(Number(m.score))
        ) {
          await conn.rollback();
          return res.status(400).json({
            message: "Present students must have a valid score",
          });
        }

        const scoreNum = Number(m.score);
        if (aoi === "EXAM80") {
          if (scoreNum < 0 || scoreNum > 80) {
            await conn.rollback();
            return res.status(400).json({ message: "EXAM80 score must be between 0 and 80" });
          }
        } else if (scoreNum < 0.9 || scoreNum > 3.0) {
          await conn.rollback();
          return res.status(400).json({ message: "AOI score must be between 0.9 and 3.0" });
        }
      }

      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id <> ?
          AND m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.student_id = ?
          AND m.year = ?
          AND m.term = ?
          AND CAST(m.aoi_label AS CHAR) = ?
        `,
        params: [assignmentId, assignmentRow.class_level, assignmentRow.stream, assignmentSubject, sid, year, term, aoi],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher updated carried-over ${aoi} for ${assignmentSubject} in ${term} ${year}`,
        sourceAction: "REPLACE_HANDOVER_MARK",
      });

      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE m.assignment_id <> ?
           AND ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.student_id = ?
           AND m.year = ?
           AND m.term = ?
           AND m.aoi_label = ?`,
        [assignmentId, assignmentRow.class_level, assignmentRow.stream, assignmentSubject, sid, year, term, aoi]
      );

      // upsert mark (same logic as before), use transaction connection
      await conn.query(
        `
        INSERT INTO marks
          (teacher_id, assignment_id, student_id, score, status, year, term, aoi_label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          score = VALUES(score),
          status = VALUES(status),
          year = VALUES(year),
          term = VALUES(term),
          teacher_id = VALUES(teacher_id)
        `,
        [
          teacherId,
          assignmentId,
          sid,
          isMissed ? null : Number(m.score),
          isMissed ? "Missed" : "Present",
          year,
          term,
          aoi,
        ]
      );
    }

    // commit transaction
    await conn.commit();
    conn.release();
    conn = null;

    const marksAction =
      hasExistingMarks || clearMarks.length > 0 ? "UPDATE_MARKS" : "SUBMIT_MARKS";
    const marksVerb = marksAction === "UPDATE_MARKS" ? "Updated" : "Submitted";
    try {
      await logAuditEvent({
        userId: teacherId,
        userRole: "teacher",
        action: marksAction,
        entityType: "marks",
        entityId: assignmentId,
        description: `${marksVerb} ${assignmentSubject} marks for ${assignmentRow.class_level} ${assignmentRow.stream} (${term} ${year})`,
        ipAddress: extractClientIp(req),
      });
    } catch (auditError) {
      console.error("Marks saved but audit logging failed:", auditError);
    }

    res.json({ message: "Marks saved successfully", savedEntries: marks.length, clearedEntries: clearMarks.length });
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch (e) {
        console.error("Rollback error:", e);
      }
      conn.release();
    }
    console.error("❌ Save marks error:", err);
    res.status(500).json({ message: "Failed to save marks" });
  }
});


async function loadTeacherOLevelMarks(req, res, logLabel = "Load marks") {
  try {
    const teacherId = req.teacher.id;
    const assignmentId = parseInt(req.query.assignmentId, 10);
    const year = parseInt(req.query.year, 10);
    const term = req.query.term?.trim();

    if (!assignmentId || !year || !term) {
      return res.status(400).json({ message: "Missing parameters" });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);

    const [[assignment]] = await pool.query(
      `SELECT id, class_level, stream, subject
       FROM teacher_assignments
       WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [assignmentId, teacherId]
    );

    if (!assignment) {
      return res.status(404).json({ message: "Assignment not found" });
    }

    // Replacement handovers create a new active assignment id, while old marks
    // remain attached to previous ended assignment ids. Read by slot so the new
    // teacher can review the full class/stream/subject history.
    const [rows] = await pool.query(
      `
      SELECT
        m.assignment_id,
        student_id,
        score,
        status,
        aoi_label
      FROM marks m
      JOIN teacher_assignments ta ON ta.id = m.assignment_id
      WHERE ta.class_level = ?
        AND ta.stream = ?
        AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
        AND m.year = ?
        AND m.term = ?
      ORDER BY
        CASE WHEN m.assignment_id = ? THEN 0 ELSE 1 END,
        m.id DESC
      `,
      [assignment.class_level, assignment.stream, assignment.subject, year, term, assignmentId]
    );

    const seen = new Set();
    const dedupedRows = [];
    for (const row of rows || []) {
      const key = `${row.student_id}__${String(row.aoi_label || "").trim().toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { assignment_id: _assignmentId, ...markRow } = row;
      dedupedRows.push(markRow);
    }

    res.json(dedupedRows);
  } catch (err) {
    console.error(`❌ ${logLabel}:`, err);
    res.status(500).json({ message: "Failed to load marks" });
  }
}

/* Combined S3/S4 optional-subject roster. Source assignments remain stream-specific. */
app.get("/api/teachers/combined-optional/students", authTeacher, async (req, res) => {
  try {
    await ensureTeacherAssignmentLifecycleColumns(pool);
    await ensureStudentLifecycleColumns(pool);
    const context = await getCombinedOLevelOptionalContext(
      pool,
      req.teacher.id,
      req.query.assignmentIds
    );
    if (!context.valid) {
      return res.status(400).json({ message: context.message });
    }

    const year = Number(req.query.year);
    const streams = context.assignments.map((assignment) => assignment.stream);
    const [candidateRows] = await pool.query(
      `SELECT id, name, gender, stream
       FROM students
       WHERE class_level = ?
         AND stream IN (?, ?)
         AND COALESCE(NULLIF(status, ''), 'active') = 'active'
       ORDER BY FIELD(stream, ?, ?), name`,
      [context.classLevel, ...streams, ...streams]
    );

    const registeredIds = new Set();
    for (const stream of streams) {
      const streamIds = (candidateRows || [])
        .filter((learner) => learner.stream === stream)
        .map((learner) => Number(learner.id));
      const streamRegistrations = await getRegisteredStudentIdsForSubject(
        pool,
        streamIds,
        context.subjectByStream.get(stream),
        year
      );
      streamRegistrations.forEach((id) => registeredIds.add(Number(id)));
    }

    const students = (candidateRows || [])
      .filter((learner) => registeredIds.has(Number(learner.id)))
      .map((learner) => ({
        ...learner,
        source_assignment_id: context.assignmentByStream.get(learner.stream),
      }));

    return res.json({ students });
  } catch (err) {
    console.error("Combined optional learners error:", err);
    return res.status(500).json({ message: "Failed to load combined optional-subject learners" });
  }
});

app.get("/api/teachers/combined-optional/marks", authTeacher, async (req, res) => {
  try {
    const year = Number(req.query.year);
    const term = String(req.query.term || "").trim();
    if (!Number.isInteger(year) || year <= 0 || !term) {
      return res.status(400).json({ message: "Year and term are required." });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);
    await ensureStudentLifecycleColumns(pool);
    const context = await getCombinedOLevelOptionalContext(
      pool,
      req.teacher.id,
      req.query.assignmentIds
    );
    if (!context.valid) {
      return res.status(400).json({ message: context.message });
    }

    const [firstAssignment, secondAssignment] = context.assignments;
    const assignmentIds = context.assignments.map((assignment) => Number(assignment.id));
    const [rows] = await pool.query(
      `SELECT
         m.id AS mark_id,
         m.assignment_id,
         m.student_id,
         m.score,
         m.status,
         CAST(m.aoi_label AS CHAR) AS aoi_label,
         s.stream
       FROM marks m
       JOIN teacher_assignments ta ON ta.id = m.assignment_id
       JOIN students s ON s.id = m.student_id
       WHERE m.year = ?
         AND m.term = ?
         AND s.class_level = ?
         AND ta.class_level = ?
         AND COALESCE(NULLIF(s.status, ''), 'active') = 'active'
         AND (
           (ta.stream = ? AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?)))
           OR
           (ta.stream = ? AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?)))
         )
       ORDER BY m.student_id, m.id DESC`,
      [
        year,
        term,
        context.classLevel,
        context.classLevel,
        firstAssignment.stream,
        firstAssignment.subject,
        secondAssignment.stream,
        secondAssignment.subject,
      ]
    );

    const deduped = new Map();
    for (const row of rows || []) {
      const component = String(row.aoi_label || "").trim().toUpperCase();
      const key = `${row.student_id}:${component}`;
      const expectedAssignmentId = context.assignmentByStream.get(row.stream);
      const currentIsAnchored = Number(row.assignment_id) === Number(expectedAssignmentId);
      const existing = deduped.get(key);
      const existingIsAnchored =
        Number(existing?.assignment_id) === Number(expectedAssignmentId);
      if (!existing || (currentIsAnchored && !existingIsAnchored)) {
        deduped.set(key, row);
      }
    }

    return res.json(
      Array.from(deduped.values()).map(
        ({ mark_id, assignment_id, stream, ...mark }) => mark
      )
    );
  } catch (err) {
    console.error("Combined optional marks error:", err);
    return res.status(500).json({ message: "Failed to load combined optional-subject marks" });
  }
});

app.post("/api/teachers/combined-optional/marks", authTeacher, async (req, res) => {
  const marks = Array.isArray(req.body?.marks) ? req.body.marks : [];
  const clearMarks = Array.isArray(req.body?.clearMarks) ? req.body.clearMarks : [];
  const year = Number(req.body?.year);
  const term = String(req.body?.term || "").trim();
  const teacherId = Number(req.teacher?.id);
  let conn = null;

  if (!Number.isInteger(year) || year <= 0 || !term || (!marks.length && !clearMarks.length)) {
    return res.status(400).json({ message: "Assignment IDs, year, term and mark changes are required." });
  }

  try {
    await ensureTeacherAssignmentLifecycleColumns(pool);
    await ensureStudentLifecycleColumns(pool);
    await ensureMarksArchiveTablesReady(pool);
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const context = await getCombinedOLevelOptionalContext(
      conn,
      teacherId,
      req.body.assignmentIds,
      { lock: true }
    );
    if (!context.valid) {
      await conn.rollback();
      return res.status(400).json({ message: context.message });
    }

    const changedEntries = [...marks, ...clearMarks];
    const studentIds = Array.from(
      new Set(
        changedEntries
          .map((entry) => Number(entry?.studentId))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );
    if (studentIds.length === 0) {
      await conn.rollback();
      return res.status(400).json({ message: "No valid learners were supplied." });
    }

    const placeholders = studentIds.map(() => "?").join(", ");
    const streams = context.assignments.map((assignment) => assignment.stream);
    const [studentRows] = await conn.query(
      `SELECT id, stream
       FROM students
       WHERE id IN (${placeholders})
         AND class_level = ?
         AND stream IN (?, ?)
         AND COALESCE(NULLIF(status, ''), 'active') = 'active'`,
      [...studentIds, context.classLevel, ...streams]
    );
    const studentStreamById = new Map(
      (studentRows || []).map((learner) => [Number(learner.id), learner.stream])
    );
    if (studentStreamById.size !== studentIds.length) {
      await conn.rollback();
      return res.status(400).json({ message: "A learner is outside this combined optional-subject roster." });
    }

    const registeredIds = new Set();
    for (const stream of streams) {
      const streamIds = studentIds.filter((id) => studentStreamById.get(id) === stream);
      const streamRegistrations = await getRegisteredStudentIdsForSubject(
        conn,
        streamIds,
        context.subjectByStream.get(stream),
        year
      );
      streamRegistrations.forEach((id) => registeredIds.add(Number(id)));
    }
    const notRegistered = studentIds.filter((id) => !registeredIds.has(id));
    if (notRegistered.length > 0) {
      await conn.rollback();
      return res.status(400).json({
        message: `Learners not registered for this optional subject: ${notRegistered.join(", ")}`,
      });
    }

    const allowedAois = getOLevelMarkEntryComponents(term, year);
    const validateComponent = (entry) => {
      const component = String(entry?.aoi || "").trim().toUpperCase();
      return allowedAois.includes(component) ? component : null;
    };

    for (const entry of clearMarks) {
      const studentId = Number(entry.studentId);
      const component = validateComponent(entry);
      if (!component) {
        await conn.rollback();
        return res.status(400).json({ message: "Invalid clearMarks assessment component." });
      }

      const stream = studentStreamById.get(studentId);
      const subject = context.subjectByStream.get(stream);
      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.student_id = ?
          AND m.year = ?
          AND m.term = ?
          AND CAST(m.aoi_label AS CHAR) = ?
        `,
        params: [context.classLevel, stream, subject, studentId, year, term, component],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher cleared ${component} for combined ${subject} in ${term} ${year}`,
        sourceAction: "CLEAR_MARKS",
      });
      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.student_id = ?
           AND m.year = ?
           AND m.term = ?
           AND CAST(m.aoi_label AS CHAR) = ?`,
        [context.classLevel, stream, subject, studentId, year, term, component]
      );
    }

    for (const entry of marks) {
      const studentId = Number(entry.studentId);
      const component = validateComponent(entry);
      const isMissed = entry.score === "Missed";
      const numericScore = Number(entry.score);
      if (!component) {
        await conn.rollback();
        return res.status(400).json({ message: `Marks must use ${allowedAois.join(", ")}.` });
      }
      if (
        !isMissed &&
        (!Number.isFinite(numericScore) ||
          (component === "EXAM80"
            ? numericScore < 0 || numericScore > 80
            : numericScore < 0.9 || numericScore > 3))
      ) {
        await conn.rollback();
        return res.status(400).json({
          message: component === "EXAM80"
            ? "EXAM80 score must be between 0 and 80."
            : "AOI score must be between 0.9 and 3.0.",
        });
      }

      const stream = studentStreamById.get(studentId);
      const subject = context.subjectByStream.get(stream);
      const assignmentId = context.assignmentByStream.get(stream);
      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id <> ?
          AND m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.student_id = ?
          AND m.year = ?
          AND m.term = ?
          AND CAST(m.aoi_label AS CHAR) = ?
        `,
        params: [assignmentId, context.classLevel, stream, subject, studentId, year, term, component],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher updated carried-over ${component} for combined ${subject} in ${term} ${year}`,
        sourceAction: "REPLACE_HANDOVER_MARK",
      });
      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE m.assignment_id <> ?
           AND ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.student_id = ?
           AND m.year = ?
           AND m.term = ?
           AND CAST(m.aoi_label AS CHAR) = ?`,
        [assignmentId, context.classLevel, stream, subject, studentId, year, term, component]
      );
      await conn.query(
        `INSERT INTO marks
          (teacher_id, assignment_id, student_id, score, status, year, term, aoi_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
          score = VALUES(score),
          status = VALUES(status),
          year = VALUES(year),
          term = VALUES(term),
          teacher_id = VALUES(teacher_id)`,
        [
          teacherId,
          assignmentId,
          studentId,
          isMissed ? null : numericScore,
          isMissed ? "Missed" : "Present",
          year,
          term,
          component,
        ]
      );
    }

    await conn.commit();
    conn.release();
    conn = null;

    try {
      await logAuditEvent({
        userId: teacherId,
        userRole: "teacher",
        action: "UPDATE_MARKS",
        entityType: "marks",
        entityId: Number(context.assignments[0].id),
        description: `Saved combined ${context.subject} marks for ${context.classLevel} ${streams.join(" + ")} (${term} ${year})`,
        ipAddress: extractClientIp(req),
      });
    } catch (auditError) {
      console.error("Combined optional marks saved but audit logging failed:", auditError);
    }

    return res.json({ message: "Combined optional-subject marks saved successfully" });
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Combined optional rollback error:", rollbackError);
      }
    }
    console.error("Combined optional save error:", err);
    return res.status(500).json({ message: "Failed to save combined optional-subject marks" });
  } finally {
    if (conn) conn.release();
  }
});

app.get("/api/teacher/marks", authTeacher, async (req, res) => {
  return loadTeacherOLevelMarks(req, res, "Load marks error");
});
// -----------------------
// PLURAL ALIAS: students for an assignment
// -----------------------
app.get(
  "/api/teachers/assignments/:assignmentId/students",
  authTeacher,
  async (req, res) => {
    try {
      const assignmentId = Number(req.params.assignmentId);
      if (!assignmentId) return res.status(400).json({ message: "Invalid assignment id" });
      await ensureTeacherAssignmentLifecycleColumns(pool);
      await ensureStudentLifecycleColumns(pool);

      const [[assignment]] = await pool.query(
        `SELECT class_level, stream, subject
         FROM teacher_assignments
         WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
        [assignmentId, req.teacher.id]
      );

      if (!assignment) {
        return res.status(404).json({ message: "Assignment not found" });
      }

      const subject = assignment.subject;

      // If you have subject_registrations, change JOIN accordingly;
      // this fallback uses JSON stored subjects (existing pattern).
      const [students] = await pool.query(
        `
        SELECT s.id, s.name, s.gender
        FROM students s
        WHERE s.class_level = ?
          AND s.stream = ?
          AND COALESCE(NULLIF(s.status, ''), 'active') = 'active'
          AND JSON_CONTAINS(s.subjects, JSON_QUOTE(?))
        ORDER BY s.name
        `,
        [assignment.class_level, assignment.stream, subject]
      );

      res.json({ students: Array.isArray(students) ? students : [] });
    } catch (err) {
      console.error("❌ Load students error (plural):", err);
      res.status(500).json({ message: "Failed to load learners" });
    }
  }
);
// -----------------------
// PLURAL: GET marks (for frontend 'load marks')
// -----------------------
app.get("/api/teachers/marks", authTeacher, async (req, res) => {
  return loadTeacherOLevelMarks(req, res, "Load marks error (plural)");
});
// -----------------------
// PLURAL: POST marks (save) — transactional, validates registration
// Paste this if your frontend posts to /api/teachers/marks
// -----------------------
app.post("/api/teachers/marks", authTeacher, async (req, res) => {
  let conn;
  try {
    const teacherId = req.teacher.id;

    const assignmentId = parseInt(req.body.assignmentId, 10);
    const year = parseInt(req.body.year, 10);
    const term = req.body.term?.trim();
    const marks = req.body.marks;
    const clearMarks = Array.isArray(req.body.clearMarks) ? req.body.clearMarks : [];

    if (!assignmentId || !year || !term || !Array.isArray(marks)) {
      return res.status(400).json({ message: "Invalid marks payload" });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);

    // ensure assignment belongs to teacher
    const [[assignmentRow]] = await pool.query(
      `SELECT subject, class_level, stream
       FROM teacher_assignments
       WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL`,
      [assignmentId, teacherId]
    );
    if (!assignmentRow) {
      return res.status(404).json({ message: "Assignment not found or not assigned to this teacher" });
    }
    const assignmentSubject = (assignmentRow.subject || "").trim();

    const [[existingMarksMeta]] = await pool.query(
      `SELECT COUNT(*) AS count
       FROM marks
       WHERE assignment_id = ?
         AND teacher_id = ?
         AND year = ?
         AND term = ?`,
      [assignmentId, teacherId, year, term]
    );
    const hasExistingMarks = Number(existingMarksMeta?.count || 0) > 0;

    // build unique student id list (upserts + clears)
    const studentIds = Array.from(
      new Set(
        [...marks, ...clearMarks]
          .map((m) => Number(m.studentId))
          .filter((id) => Number.isInteger(id) && id > 0)
      )
    );
    if (studentIds.length === 0) {
      return res.status(400).json({ message: "No valid studentIds provided" });
    }

    await ensureMarksArchiveTablesReady(pool);

    // transaction
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const registeredIdsSet = await getRegisteredStudentIdsForSubject(
      conn,
      studentIds,
      assignmentSubject,
      year
    );

    const notRegistered = studentIds.filter((id) => !registeredIdsSet.has(id));
    if (notRegistered.length > 0) {
      await conn.rollback();
      return res.status(400).json({
        message: `Students not registered for ${assignmentSubject}: ${notRegistered.join(",")}`,
      });
    }

    const allowedAois = getOLevelMarkEntryComponents(term, year);

    const normalizedClearMarks = [];
    for (const mark of clearMarks) {
      const aoi = String(mark?.aoi || "").trim().toUpperCase();
      const studentId = Number(mark?.studentId);
      if (!allowedAois.includes(aoi) || !Number.isInteger(studentId) || studentId <= 0) {
        await conn.rollback();
        return res.status(400).json({ message: "Invalid clearMarks payload" });
      }
      if (!registeredIdsSet.has(studentId)) {
        await conn.rollback();
        return res.status(400).json({ message: `Student ${studentId} is not registered for ${assignmentSubject}` });
      }
      normalizedClearMarks.push({ studentId, aoi });
    }

    const normalizedMarks = [];
    for (const mark of marks) {
      const aoi = String(mark?.aoi || "").trim().toUpperCase();
      const studentId = Number(mark?.studentId);
      const isMissed = mark?.score === "Missed";

      if (!allowedAois.includes(aoi)) {
        await conn.rollback();
        return res.status(400).json({
          message: `Each mark must include a valid AOI (${allowedAois.join(", ")})`,
        });
      }
      if (!Number.isInteger(studentId) || !registeredIdsSet.has(studentId)) {
        await conn.rollback();
        return res.status(400).json({ message: `Student ${studentId} is not registered for ${assignmentSubject}` });
      }

      const score = isMissed ? null : Number(mark?.score);
      if (
        !isMissed &&
        (mark?.score === "" ||
          mark?.score === null ||
          mark?.score === undefined ||
          !Number.isFinite(score))
      ) {
        await conn.rollback();
        return res.status(400).json({ message: "Present students must have a valid score" });
      }
      if (!isMissed && aoi === "EXAM80" && (score < 0 || score > 80)) {
        await conn.rollback();
        return res.status(400).json({ message: "EXAM80 score must be between 0 and 80" });
      }
      if (!isMissed && aoi !== "EXAM80" && (score < 0.9 || score > 3.0)) {
        await conn.rollback();
        return res.status(400).json({ message: "AOI score must be between 0.9 and 3.0" });
      }

      normalizedMarks.push({ studentId, aoi, score, isMissed });
    }

    const uniqueByAssessment = (entries) =>
      Array.from(
        new Map(entries.map((entry) => [`${entry.studentId}:${entry.aoi}`, entry])).values()
      );
    const upsertEntries = uniqueByAssessment(normalizedMarks);
    const upsertKeys = new Set(upsertEntries.map((entry) => `${entry.studentId}:${entry.aoi}`));
    const clearEntries = uniqueByAssessment(normalizedClearMarks).filter(
      (entry) => !upsertKeys.has(`${entry.studentId}:${entry.aoi}`)
    );
    const assessmentFilter = (entries) => ({
      sql: entries
        .map(() => "(m.student_id = ? AND CAST(m.aoi_label AS CHAR) = ?)")
        .join(" OR "),
      params: entries.flatMap((entry) => [entry.studentId, entry.aoi]),
    });

    if (clearEntries.length > 0) {
      const filter = assessmentFilter(clearEntries);
      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.year = ?
          AND m.term = ?
          AND (${filter.sql})
        `,
        params: [
          assignmentRow.class_level,
          assignmentRow.stream,
          assignmentSubject,
          year,
          term,
          ...filter.params,
        ],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher cleared marks for ${assignmentSubject} in ${term} ${year}`,
        sourceAction: "CLEAR_MARKS",
      });
      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.year = ?
           AND m.term = ?
           AND (${filter.sql})`,
        [
          assignmentRow.class_level,
          assignmentRow.stream,
          assignmentSubject,
          year,
          term,
          ...filter.params,
        ]
      );
    }

    if (upsertEntries.length > 0) {
      const filter = assessmentFilter(upsertEntries);
      await archiveOLevelMarks(conn, {
        whereSql: `
          m.assignment_id <> ?
          AND m.assignment_id IN (
            SELECT ta_slot.id
            FROM teacher_assignments ta_slot
            WHERE ta_slot.class_level = ?
              AND ta_slot.stream = ?
              AND LOWER(TRIM(ta_slot.subject)) = LOWER(TRIM(?))
          )
          AND m.year = ?
          AND m.term = ?
          AND (${filter.sql})
        `,
        params: [
          assignmentId,
          assignmentRow.class_level,
          assignmentRow.stream,
          assignmentSubject,
          year,
          term,
          ...filter.params,
        ],
        deletedByUserId: teacherId,
        deletedByRole: "teacher",
        deleteReason: `Teacher updated carried-over marks for ${assignmentSubject} in ${term} ${year}`,
        sourceAction: "REPLACE_HANDOVER_MARK",
      });
      await conn.query(
        `DELETE m
         FROM marks m
         JOIN teacher_assignments ta ON ta.id = m.assignment_id
         WHERE m.assignment_id <> ?
           AND ta.class_level = ?
           AND ta.stream = ?
           AND LOWER(TRIM(ta.subject)) = LOWER(TRIM(?))
           AND m.year = ?
           AND m.term = ?
           AND (${filter.sql})`,
        [
          assignmentId,
          assignmentRow.class_level,
          assignmentRow.stream,
          assignmentSubject,
          year,
          term,
          ...filter.params,
        ]
      );

      const chunkSize = 200;
      for (let offset = 0; offset < upsertEntries.length; offset += chunkSize) {
        const chunk = upsertEntries.slice(offset, offset + chunkSize);
        const valueSql = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
        const valueParams = chunk.flatMap((entry) => [
          teacherId,
          assignmentId,
          entry.studentId,
          entry.score,
          entry.isMissed ? "Missed" : "Present",
          year,
          term,
          entry.aoi,
        ]);
        await conn.query(
          `INSERT INTO marks
            (teacher_id, assignment_id, student_id, score, status, year, term, aoi_label)
           VALUES ${valueSql}
           ON DUPLICATE KEY UPDATE
            score = VALUES(score),
            status = VALUES(status),
            year = VALUES(year),
            term = VALUES(term),
            teacher_id = VALUES(teacher_id)`,
          valueParams
        );
      }
    }

    await conn.commit();
    conn.release();
    conn = null;

    const marksAction =
      hasExistingMarks || clearMarks.length > 0 ? "UPDATE_MARKS" : "SUBMIT_MARKS";
    const marksVerb = marksAction === "UPDATE_MARKS" ? "Updated" : "Submitted";
    try {
      await logAuditEvent({
        userId: teacherId,
        userRole: "teacher",
        action: marksAction,
        entityType: "marks",
        entityId: assignmentId,
        description: `${marksVerb} ${assignmentSubject} marks for ${assignmentRow.class_level} ${assignmentRow.stream} (${term} ${year})`,
        ipAddress: extractClientIp(req),
      });
    } catch (auditError) {
      console.error("Marks saved but audit logging failed:", auditError);
    }

    res.json({ message: "Marks saved successfully", savedEntries: marks.length, clearedEntries: clearMarks.length });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (e) { console.error("Rollback error:", e); }
      conn.release();
    }
    console.error("❌ Save marks error (plural):", err);
    const retryableCodes = new Set([
      "ER_LOCK_DEADLOCK",
      "ER_LOCK_WAIT_TIMEOUT",
      "PROTOCOL_CONNECTION_LOST",
      "ECONNRESET",
      "ETIMEDOUT",
    ]);
    const retryable = retryableCodes.has(err?.code);
    res.status(retryable ? 503 : 500).json({
      code: retryable ? "MARKS_SAVE_RETRYABLE" : "MARKS_SAVE_FAILED",
      message: retryable
        ? "The marks service was briefly busy. Please retry the save."
        : "Failed to save marks",
    });
  }
});

// DELETE /api/admin/marks-set
app.delete("/api/admin/marks-set", authAdmin, requireAdminReauth, async (req, res) => {
  let conn;
  try {
    const { assignmentId, term, year, aoi } = req.body;

    if (!assignmentId || !term || !year || !aoi) {
      return res.status(400).json({
        message: "assignmentId, term, year and aoi are required",
      });
    }

    await ensureMarksArchiveTablesReady(pool);

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [[assignmentRow]] = await conn.query(
      `SELECT class_level, stream, subject
       FROM teacher_assignments
       WHERE id = ?
       LIMIT 1`,
      [assignmentId]
    );

    const archivedRows = await archiveOLevelMarks(conn, {
      whereSql: "m.assignment_id = ? AND m.term = ? AND m.year = ? AND CAST(m.aoi_label AS CHAR) = ?",
      params: [assignmentId, term, year, aoi],
      deletedByUserId: Number(req.admin?.id) || 1,
      deletedByRole: "admin",
      deleteReason: `Admin deleted ${aoi} mark set for ${assignmentRow?.subject || "subject"} in ${term} ${year}`,
      sourceAction: "DELETE_MARKS_SET",
    });

    const [result] = await conn.query(
      `DELETE FROM marks
       WHERE assignment_id = ?
         AND term = ?
         AND year = ?
         AND aoi_label = ?`,
      [assignmentId, term, year, aoi]
    );

    await conn.commit();
    conn.release();
    conn = null;

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "UNLOCK_MARKS",
      entityType: "marks",
      entityId: Number(assignmentId),
      description:
        `Unlocked ${aoi} for ${assignmentRow?.subject || "subject"} (${assignmentRow?.class_level || "?"} ${assignmentRow?.stream || "?"}) ${term} ${year}; rows affected: ${result.affectedRows}; archived: ${archivedRows}`,
      ipAddress: extractClientIp(req),
    });

    res.json({
      message: "Mark set deleted successfully",
      deletedRows: result.affectedRows,
    });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Rollback error:", rollbackError); }
      conn.release();
    }
    console.error("Error deleting mark set:", err);
    res.status(500).json({ message: "Server error while deleting mark set" });
  }
});

app.get("/api/admin/marks-archive", authAdmin, async (req, res) => {
  try {
    await ensureMarksArchiveTablesReady(pool);
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);

    const [oLevelRows] = await pool.query(
      `
        SELECT
          'O-Level' AS level_name,
          dma.assignment_id,
          ta.class_level,
          ta.stream,
          ta.subject,
          dma.term,
          dma.year,
          CAST(dma.aoi_label AS CHAR) AS component_key,
          CAST(dma.aoi_label AS CHAR) AS component_label,
          dma.deleted_at,
          DATE_FORMAT(dma.deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at_key,
          dma.deleted_by_role,
          dma.delete_reason,
          dma.source_action,
          COUNT(*) AS archived_rows,
          MAX(dma.restored_at) AS restored_at,
          MAX(CASE WHEN ta.id IS NOT NULL THEN 1 ELSE 0 END) AS assignment_exists
        FROM deleted_marks_archive dma
        LEFT JOIN teacher_assignments ta ON ta.id = dma.assignment_id
        GROUP BY
          dma.assignment_id,
          ta.class_level,
          ta.stream,
          ta.subject,
          dma.term,
          dma.year,
          dma.aoi_label,
          dma.deleted_at,
          dma.deleted_by_role,
          dma.delete_reason,
          dma.source_action
        ORDER BY dma.deleted_at DESC
        LIMIT ?
      `,
      [limit]
    );

    const [retainedOLevelRows] = await pool.query(
      `
        SELECT
          'O-Level' AS level_name,
          m.assignment_id,
          ta.class_level,
          ta.stream,
          ta.subject,
          m.term,
          m.year,
          CAST(m.aoi_label AS CHAR) AS component_key,
          CAST(m.aoi_label AS CHAR) AS component_label,
          COALESCE(ta.ended_at, MAX(m.updated_at), MAX(m.created_at)) AS deleted_at,
          NULL AS deleted_at_key,
          'system' AS deleted_by_role,
          COALESCE(ta.ended_reason, 'Assignment ended; marks retained') AS delete_reason,
          'RETAINED_LIVE_MARKS' AS source_action,
          COUNT(*) AS archived_rows,
          NULL AS restored_at,
          1 AS assignment_exists,
          'live_retained' AS record_source
        FROM marks m
        JOIN teacher_assignments ta ON ta.id = m.assignment_id
        WHERE COALESCE(ta.assignment_status, 'active') <> 'active'
           OR ta.ended_at IS NOT NULL
        GROUP BY
          m.assignment_id,
          ta.class_level,
          ta.stream,
          ta.subject,
          m.term,
          m.year,
          m.aoi_label,
          ta.ended_at,
          ta.ended_reason
        ORDER BY deleted_at DESC
        LIMIT ?
      `,
      [limit]
    );

    const [aLevelRows] = await pool.query(
      `
        SELECT
          'A-Level' AS level_name,
          dama.assignment_id,
          NULL AS class_level,
          ats.stream,
          CASE
            WHEN COALESCE(ats.paper_label, 'Single') = 'Single' THEN s.name
            ELSE CONCAT(s.name, ' — ', ats.paper_label)
          END AS subject,
          dama.term,
          NULL AS year,
          CAST(dama.exam_id AS CHAR) AS component_key,
          COALESCE(ae.name, CONCAT('Exam ', dama.exam_id)) AS component_label,
          dama.deleted_at,
          DATE_FORMAT(dama.deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at_key,
          dama.deleted_by_role,
          dama.delete_reason,
          dama.source_action,
          COUNT(*) AS archived_rows,
          MAX(dama.restored_at) AS restored_at,
          MAX(CASE WHEN ats.id IS NOT NULL THEN 1 ELSE 0 END) AS assignment_exists
        FROM deleted_alevel_marks_archive dama
        LEFT JOIN alevel_teacher_subjects ats ON ats.id = dama.assignment_id
        LEFT JOIN alevel_subjects s ON s.id = ats.subject_id
        LEFT JOIN alevel_exams ae ON ae.id = dama.exam_id
        GROUP BY
          dama.assignment_id,
          ats.stream,
          s.name,
          ats.paper_label,
          dama.term,
          dama.exam_id,
          ae.name,
          dama.deleted_at,
          dama.deleted_by_role,
          dama.delete_reason,
          dama.source_action
        ORDER BY dama.deleted_at DESC
        LIMIT ?
      `,
      [limit]
    );

    const rows = [
      ...oLevelRows.map((row) => ({ ...row, record_source: "archive" })),
      ...aLevelRows.map((row) => ({ ...row, record_source: "archive" })),
      ...retainedOLevelRows,
    ]
      .sort((a, b) => new Date(b.deleted_at).getTime() - new Date(a.deleted_at).getTime())
      .slice(0, limit * 3)
      .map((row) => ({
        ...row,
        archived_rows: Number(row.archived_rows || 0),
        assignment_exists: Boolean(row.assignment_exists),
        restored_at: row.restored_at || null,
      }));

    res.json({ rows });
  } catch (err) {
    console.error("Marks archive list error:", err);
    res.status(500).json({ message: "Failed to load deleted marks archive" });
  }
});

app.post("/api/admin/marks-archive/restore", authAdmin, async (req, res) => {
  let conn;
  try {
    await ensureMarksArchiveTablesReady(pool);

    const {
      levelName,
      assignmentId,
      term,
      year,
      componentKey,
      deletedAtKey,
    } = req.body || {};

    const normalizedLevel = String(levelName || "").trim();
    const normalizedAssignmentId = Number(assignmentId);
    const normalizedTerm = String(term || "").trim();
    const normalizedDeletedAtKey = String(deletedAtKey || "").trim();

    if (!normalizedLevel || !normalizedAssignmentId || !normalizedTerm || !componentKey || !normalizedDeletedAtKey) {
      return res.status(400).json({ message: "levelName, assignmentId, term, componentKey and deletedAtKey are required" });
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const adminUserId = Number(req.admin?.id) || 1;

    if (normalizedLevel === "O-Level") {
      const normalizedYear = Number(year);
      const normalizedAoi = String(componentKey).trim().toUpperCase();

      const [[assignmentRow]] = await conn.query(
        `SELECT id, class_level, stream, subject
         FROM teacher_assignments
         WHERE id = ?`,
        [normalizedAssignmentId]
      );

      if (!assignmentRow) {
        await conn.rollback();
        return res.status(404).json({ message: "Assignment no longer exists. Restore cannot continue." });
      }

      const [[archiveMeta]] = await conn.query(
        `SELECT COUNT(*) AS count
         FROM deleted_marks_archive
         WHERE assignment_id = ?
           AND term = ?
           AND year = ?
           AND aoi_label = ?
           AND DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') = ?
           AND restored_at IS NULL`,
        [normalizedAssignmentId, normalizedTerm, normalizedYear, normalizedAoi, normalizedDeletedAtKey]
      );

      if (!Number(archiveMeta?.count || 0)) {
        await conn.rollback();
        return res.status(404).json({ message: "No archived O-Level marks found for that restore set." });
      }

      const [restoreResult] = await conn.query(
        `
          INSERT INTO marks (
            teacher_id,
            assignment_id,
            student_id,
            score,
            status,
            year,
            term,
            aoi_label,
            created_at,
            updated_at
          )
          SELECT
            dma.teacher_id,
            dma.assignment_id,
            dma.student_id,
            dma.score,
            dma.status,
            dma.year,
            dma.term,
            dma.aoi_label,
            COALESCE(dma.original_created_at, NOW()),
            COALESCE(dma.original_updated_at, NOW())
          FROM deleted_marks_archive dma
          WHERE dma.assignment_id = ?
            AND dma.term = ?
            AND dma.year = ?
            AND dma.aoi_label = ?
            AND DATE_FORMAT(dma.deleted_at, '%Y-%m-%d %H:%i:%s') = ?
            AND dma.restored_at IS NULL
            AND NOT EXISTS (
              SELECT 1
              FROM marks m
              WHERE m.assignment_id = dma.assignment_id
                AND m.student_id = dma.student_id
                AND m.year = dma.year
                AND m.term = dma.term
                AND CAST(m.aoi_label AS CHAR) = CAST(dma.aoi_label AS CHAR)
            )
        `,
        [normalizedAssignmentId, normalizedTerm, normalizedYear, normalizedAoi, normalizedDeletedAtKey]
      );

      const [updateResult] = await conn.query(
        `
          UPDATE deleted_marks_archive
          SET restored_at = NOW(),
              restored_by_user_id = ?,
              restored_by_role = 'admin'
          WHERE assignment_id = ?
            AND term = ?
            AND year = ?
            AND aoi_label = ?
            AND DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') = ?
            AND restored_at IS NULL
        `,
        [adminUserId, normalizedAssignmentId, normalizedTerm, normalizedYear, normalizedAoi, normalizedDeletedAtKey]
      );

      await conn.commit();
      conn.release();
      conn = null;

      await logAuditEvent({
        userId: adminUserId,
        userRole: "admin",
        action: "RESTORE_MARKS",
        entityType: "marks",
        entityId: normalizedAssignmentId,
        description: `Restored ${normalizedAoi} marks for ${assignmentRow.subject} (${assignmentRow.class_level} ${assignmentRow.stream}) ${normalizedTerm} ${normalizedYear}; restored rows: ${restoreResult.affectedRows}; archive rows closed: ${updateResult.affectedRows}`,
        ipAddress: extractClientIp(req),
      });

      return res.json({
        message: "O-Level marks restored successfully",
        restoredRows: Number(restoreResult.affectedRows || 0),
        closedArchiveRows: Number(updateResult.affectedRows || 0),
      });
    }

    if (normalizedLevel === "A-Level") {
      const normalizedExamId = Number(componentKey);

      const [[assignmentRow]] = await conn.query(
        `SELECT
           ats.id,
           ats.stream,
           ats.paper_label,
           s.name AS subject,
           ae.name AS exam_name
         FROM alevel_teacher_subjects ats
         JOIN alevel_subjects s ON s.id = ats.subject_id
         LEFT JOIN alevel_exams ae ON ae.id = ?
         WHERE ats.id = ?`,
        [normalizedExamId, normalizedAssignmentId]
      );

      if (!assignmentRow) {
        await conn.rollback();
        return res.status(404).json({ message: "A-Level assignment no longer exists. Restore cannot continue." });
      }

      const [[archiveMeta]] = await conn.query(
        `SELECT COUNT(*) AS count
         FROM deleted_alevel_marks_archive
         WHERE assignment_id = ?
           AND term = ?
           AND exam_id = ?
           AND DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') = ?
           AND restored_at IS NULL`,
        [normalizedAssignmentId, normalizedTerm, normalizedExamId, normalizedDeletedAtKey]
      );

      if (!Number(archiveMeta?.count || 0)) {
        await conn.rollback();
        return res.status(404).json({ message: "No archived A-Level marks found for that restore set." });
      }

      const [restoreResult] = await conn.query(
        `
          INSERT INTO alevel_marks (
            learner_id,
            assignment_id,
            subject_id,
            exam_id,
            score,
            teacher_id,
            term
          )
          SELECT
            dama.learner_id,
            dama.assignment_id,
            dama.subject_id,
            dama.exam_id,
            dama.score,
            dama.teacher_id,
            dama.term
          FROM deleted_alevel_marks_archive dama
          WHERE dama.assignment_id = ?
            AND dama.term = ?
            AND dama.exam_id = ?
            AND DATE_FORMAT(dama.deleted_at, '%Y-%m-%d %H:%i:%s') = ?
            AND dama.restored_at IS NULL
            AND NOT EXISTS (
              SELECT 1
              FROM alevel_marks am
              WHERE am.learner_id = dama.learner_id
                AND am.assignment_id = dama.assignment_id
                AND am.exam_id = dama.exam_id
                AND am.term = dama.term
            )
        `,
        [normalizedAssignmentId, normalizedTerm, normalizedExamId, normalizedDeletedAtKey]
      );

      const [updateResult] = await conn.query(
        `
          UPDATE deleted_alevel_marks_archive
          SET restored_at = NOW(),
              restored_by_user_id = ?,
              restored_by_role = 'admin'
          WHERE assignment_id = ?
            AND term = ?
            AND exam_id = ?
            AND DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') = ?
            AND restored_at IS NULL
        `,
        [adminUserId, normalizedAssignmentId, normalizedTerm, normalizedExamId, normalizedDeletedAtKey]
      );

      await conn.commit();
      conn.release();
      conn = null;

      const assignmentLabel =
        assignmentRow.paper_label && assignmentRow.paper_label !== "Single"
          ? `${assignmentRow.subject} — ${assignmentRow.paper_label}`
          : assignmentRow.subject;

      await logAuditEvent({
        userId: adminUserId,
        userRole: "admin",
        action: "RESTORE_MARKS",
        entityType: "marks",
        entityId: normalizedAssignmentId,
        description: `Restored A-Level ${assignmentRow.exam_name || "Exam"} marks for ${assignmentLabel} in ${assignmentRow.stream} (${normalizedTerm}); restored rows: ${restoreResult.affectedRows}; archive rows closed: ${updateResult.affectedRows}`,
        ipAddress: extractClientIp(req),
      });

      return res.json({
        message: "A-Level marks restored successfully",
        restoredRows: Number(restoreResult.affectedRows || 0),
        closedArchiveRows: Number(updateResult.affectedRows || 0),
      });
    }

    await conn.rollback();
    return res.status(400).json({ message: "Unsupported archive level" });
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (rollbackError) { console.error("Restore archive rollback error:", rollbackError); }
      conn.release();
    }
    console.error("Restore marks archive error:", err);
    res.status(500).json({ message: "Failed to restore archived marks" });
  }
});
// GET /api/notices (teachers)
app.get("/api/school-calendar", async (req, res) => {
  try {
    const calendar = await readSchoolCalendarSettings();
    res.json(calendar);
  } catch (err) {
    console.error("Load school calendar error:", err);
    res.status(500).json({ message: "Failed to load school calendar" });
  }
});

app.get("/api/admin/school-calendar", authAdmin, async (req, res) => {
  try {
    const calendar = await readSchoolCalendarSettings();
    res.json(calendar);
  } catch (err) {
    console.error("Admin load school calendar error:", err);
    res.status(500).json({ message: "Failed to load school calendar" });
  }
});

app.put("/api/admin/school-calendar", authAdmin, async (req, res) => {
  try {
    const existingCalendar = await readSchoolCalendarSettings();
    const normalized = normalizeSchoolCalendarPayload(req.body || {});
    const missingDates = normalized.entries.filter((entry) => !entry.from || !entry.to);
    if (missingDates.length) {
      return res.status(400).json({
        message: `Fill in both dates for ${missingDates[0].label}.`,
      });
    }

    const invalidRange = normalized.entries.find((entry) => entry.from > entry.to);
    if (invalidRange) {
      return res.status(400).json({
        message: `${invalidRange.label} has an end date before its start date.`,
      });
    }

    const previousAcademicYear = Number(existingCalendar?.academicYear);
    const nextAcademicYear = Number(normalized.academicYear);
    const isAcademicYearRollover =
      Number.isInteger(previousAcademicYear) &&
      previousAcademicYear > 0 &&
      Number.isInteger(nextAcademicYear) &&
      nextAcademicYear > 0 &&
      previousAcademicYear !== nextAcademicYear;

    if (isAcademicYearRollover) {
      await captureAdminYearSnapshot(pool, previousAcademicYear);
    }

    await ensureSchoolCalendarSettingsTable();
    await pool.query(
      `INSERT INTO school_calendar_settings (id, academic_year, calendar_json)
       VALUES (1, ?, ?)
       ON DUPLICATE KEY UPDATE
         academic_year = VALUES(academic_year),
         calendar_json = VALUES(calendar_json)`,
      [normalized.academicYear, JSON.stringify(normalized.entries)]
    );

    const saved = await readSchoolCalendarSettings();

    await logAuditEvent({
      userId: Number(req.admin?.id) || 1,
      userRole: "admin",
      action: "UPDATE_SCHOOL_CALENDAR",
      entityType: "system",
      entityId: 1,
      description: `Updated school calendar for academic year ${saved.academicYear}`,
      ipAddress: extractClientIp(req),
    });

    queueAdminYearSnapshotRefresh(pool, "school-calendar-save");
    res.json(saved);
  } catch (err) {
    console.error("Save school calendar error:", err);
    res.status(500).json({ message: "Failed to save school calendar" });
  }
});

// GET /api/notices (teachers)
app.get("/api/notices", async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, title, body, created_at FROM notices ORDER BY created_at DESC"
    );
    res.json(rows);
  } catch (err) {
    console.error("Load notices error:", err);
    res.status(500).json({ message: "Failed to load notices" });
  }
});

// POST /api/admin/notices
app.post("/api/admin/notices", authAdmin, async (req, res) => {
  try {
    const { title, body } = req.body;
    if (!title || !body) {
      return res.status(400).json({ message: "Title and body required" });
    }

    const [result] = await pool.query(
      "INSERT INTO notices (title, body) VALUES (?, ?)",
      [title, body]
    );

    res.json({
      id: result.insertId,
      title,
      body,
      created_at: new Date(),
    });
  } catch (err) {
    console.error("Create notice error:", err);
    res.status(500).json({ message: "Failed to create notice" });
  }
});
// DELETE /api/admin/notices/:id
app.delete("/api/admin/notices/:id", authAdmin, requireAdminReauth, async (req, res) => {
  try {
    const { id } = req.params;

    const [result] = await pool.query(
      "DELETE FROM notices WHERE id = ?",
      [id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Notice not found" });
    }

    res.json({ message: "Notice deleted successfully" });
  } catch (err) {
    console.error("Delete notice error:", err);
    res.status(500).json({ message: "Failed to delete notice" });
  }
});

app.post("/api/teacher/change-password", authTeacher, async (req, res) => {
  try {
    const teacherId = req.teacher.id;
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "Missing fields" });
    }

    const [rows] = await pool.query(
      "SELECT name, email, password_hash FROM teachers WHERE id = ?",
      [teacherId]
    );

    if (!rows.length) {
      return res.status(404).json({ message: "Teacher not found" });
    }

    const valid = await bcrypt.compare(
      currentPassword,
      rows[0].password_hash
    );

    if (!valid) {
      return res.status(401).json({ message: "Incorrect current password" });
    }

    const hashed = await bcrypt.hash(newPassword, 10);

    await pool.query(
      "UPDATE teachers SET password_hash = ? WHERE id = ?",
      [hashed, teacherId]
    );

    fireAndForgetEmail(
      () => sendTeacherPasswordChangedEmail(rows[0].email, rows[0].name),
      "Legacy teacher password change notice"
    );

    res.json({ message: "Password updated successfully" });
  } catch (err) {
    console.error("❌ Change password error:", err);
    res.status(500).json({ message: "Server error" });
  }
});
// add to server.js (or routes/teachers.js if you keep teacher routes there)
// GET analytics for a class (AOI breakdown)
app.get("/api/teachers/analytics/class", authTeacher, async (req, res) => {
  try {
    const assignmentId = parseInt(req.query.assignmentId, 10);
    const term = (req.query.term || "").trim();
    const year = parseInt(req.query.year, 10);

    if (!assignmentId || !term || !year) {
      return res.status(400).json({ message: "assignmentId, term and year are required" });
    }

    const [rows] = await pool.query(
      `
      SELECT 
        m.aoi_label AS aoi_label,
        COUNT(*) AS total,
        AVG(m.score) AS average,
        SUM(CASE WHEN m.status = 'Missed' THEN 1 ELSE 0 END) AS missed
      FROM marks m
      WHERE m.assignment_id = ?
        AND m.term = ?
        AND m.year = ?
      GROUP BY m.aoi_label
      `,
      [assignmentId, term, year]
    );

    res.json({
      assignmentId,
      term,
      year,
      breakdown: Array.isArray(rows) ? rows : []
    });
  } catch (err) {
    console.error("Analytics error:", err);
    res.status(500).json({ message: "Failed to load analytics" });
  }
});
// ===============================
// TEACHER → SUBJECT ANALYTICS
// ===============================
app.get("/api/teachers/analytics/subject", authTeacher, async (req, res) => {
  try {
    const teacherId = req.teacher.id;
    const assignmentId = parseInt(req.query.assignmentId, 10);
    const year = parseInt(req.query.year, 10);
    const term = req.query.term?.trim();

    if (!assignmentId || !year || !term) {
      return res.status(400).json({
        message: "assignmentId, year and term are required",
      });
    }

    await ensureTeacherAssignmentLifecycleColumns(pool);
    await ensureStudentLifecycleColumns(pool);

    // 1️⃣ Validate assignment belongs to teacher
    const [[assignment]] = await pool.query(
      `
      SELECT class_level, stream, subject
      FROM teacher_assignments
      WHERE id = ? AND teacher_id = ?
         AND COALESCE(assignment_status, 'active') = 'active'
         AND ended_at IS NULL
      `,
      [assignmentId, teacherId]
    );

    if (!assignment) {
      return res.status(404).json({ message: "Assignment not found" });
    }

    // 2️⃣ Count registered learners for this subject
    const [[{ registered_count }]] = await pool.query(
      `
      SELECT COUNT(*) AS registered_count
      FROM students
      WHERE class_level = ?
        AND stream = ?
        AND COALESCE(NULLIF(status, ''), 'active') = 'active'
        AND JSON_CONTAINS(subjects, JSON_QUOTE(?))
      `,
      [assignment.class_level, assignment.stream, assignment.subject]
    );

    // 3️⃣ AOI analytics (only for this assignment)
    const [aoiRows] = await pool.query(
      `
      SELECT
        aoi_label,
        COUNT(*) AS attempts,
        ROUND(AVG(score), 2) AS average_score,
        SUM(status = 'Missed') AS missed_count
      FROM marks
      WHERE assignment_id = ?
        AND year = ?
        AND term = ?
      GROUP BY aoi_label
      ORDER BY aoi_label
      `,
      [assignmentId, year, term]
    );

    // 4️⃣ Overall subject average (across all AOIs)
    const [[overall]] = await pool.query(
      `
      SELECT ROUND(AVG(score), 2) AS overall_average
      FROM marks
      WHERE assignment_id = ?
        AND year = ?
        AND term = ?
        AND status = 'Present'
      `,
      [assignmentId, year, term]
    );

    res.json({
      assignment: {
        id: assignmentId,
        subject: assignment.subject,
        class_level: assignment.class_level,
        stream: assignment.stream,
      },
      meta: {
        registered_learners: registered_count,
        year,
        term,
      },
      aois: aoiRows || [],
      overall_average: overall?.overall_average ?? "—",
    });
  } catch (err) {
    console.error("❌ Subject analytics error:", err);
    res.status(500).json({ message: "Failed to load subject analytics" });
  }
});
// Put this in server.js (or your admin router) where `app` and `db` are available
app.put("/api/admin/students/:id", authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const payload = req.body;

    console.log("[UPDATE STUDENT] route hit, id =", id);
    console.log("[UPDATE STUDENT] body:", JSON.stringify(payload));

    if (!payload || typeof payload !== "object") {
      console.error("[UPDATE STUDENT] missing body or invalid JSON");
      return res.status(400).json({ message: "Invalid request body" });
    }

    const { name, gender, dob, class_level, stream, subjects } = payload;

    if (!name || !gender || !class_level || !stream) {
      console.warn("[UPDATE STUDENT] validation failed", { name, gender, class_level, stream });
      return res.status(400).json({ message: "Missing required fields" });
    }

    const subjectsJson = JSON.stringify(Array.isArray(subjects) ? subjects : []);

    const sql =
      "UPDATE students SET name = ?, gender = ?, dob = ?, class_level = ?, stream = ?, subjects = ? WHERE id = ?";

    const params = [name, gender, dob || null, class_level, stream, subjectsJson, id];

    // Promise-based mysql2 pool (current backend setup)
    const [result] = await db.query(sql, params);
    if (!result || result.affectedRows === 0) {
      return res.status(404).json({ message: "Student not found" });
    }

    const [rows] = await db.query("SELECT * FROM students WHERE id = ?", [id]);
    const row = rows && rows[0];
    if (!row) return res.status(404).json({ message: "Student not found after update" });

    try {
      row.subjects = row.subjects ? JSON.parse(row.subjects) : [];
    } catch (e) {
      console.warn("[UPDATE STUDENT] subjects JSON parse failed:", e);
      row.subjects = [];
    }
    queueAdminYearSnapshotRefresh(pool, "student-update");
    return res.json(row);
  } catch (err) {
    console.error("[UPDATE STUDENT] Unexpected server error:", err && err.stack ? err.stack : err);
    return res.status(500).json({ message: "Server error", detail: err.message || String(err) });
  }
});

app.get("/health", async (req, res) => {
  try {
    // if you have a pool
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", db: "connected" });
  } catch (err) {
    res.status(500).json({ status: "error", db: "disconnected" });
  }
});

// Final error boundary: operational logs retain detail, clients never receive
// stack traces, database errors, or filesystem paths.
app.use((err, req, res, _next) => {
  const status = Number(err?.status || err?.statusCode || 500);
  if (status >= 500) console.error("Unhandled request error", { path: req.originalUrl, message: err?.message });
  if (res.headersSent) return;
  res.status(status >= 400 && status < 600 ? status : 500).json({
    message: status >= 500 ? "Internal server error" : (err?.message || "Request failed"),
  });
});

/* =======================
   START SERVER
======================= */

const server = http.createServer(app);

export const io = new Server(server, {
  cors: {
    origin: ["https://stphillipsequatorial.com", "https://www.stphillipsequatorial.com", "http://localhost:5173"],
  },
});
const socketToUserId = new Map();
const userIdToSockets = new Map();
const activeDmCalls = new Map();

export const getOnlineUserIds = () => Array.from(userIdToSockets.keys());

// A socket identity comes only from a verified Vine session.  In particular,
// never accept an actor id supplied by the browser as proof of identity.
io.use(async (socket, next) => {
  try {
    const token = String(socket.handshake.auth?.token || socket.handshake.headers?.authorization || "")
      .replace(/^Bearer\s+/i, "").trim();
    const decoded = jwt.verify(token, getJwtSecret());
    const userId = Number(decoded?.id);
    if (!userId || decoded?.role === "teacher" || decoded?.purpose) throw new Error("invalid token purpose");
    if (decoded?.jti) {
      const [[session]] = await db.query(
        "SELECT revoked_at FROM vine_user_sessions WHERE user_id = ? AND session_jti = ? LIMIT 1",
        [userId, decoded.jti]
      );
      if (!session || session.revoked_at) throw new Error("revoked session");
    }
    const [[user]] = await db.query(
      "SELECT id FROM vine_users WHERE id = ? AND (delete_requested_at IS NULL OR DATE_ADD(delete_requested_at, INTERVAL 10 DAY) > NOW()) LIMIT 1",
      [userId]
    );
    if (!user) throw new Error("inactive account");
    socket.data.userId = userId;
    socket.data.sessionJti = decoded.jti || null;
    next();
  } catch {
    next(new Error("Unauthorized"));
  }
});

const isDmConversationParticipant = async (conversationId, userId) => {
  const cid = Number(conversationId);
  const uid = Number(userId);
  if (!cid || !uid) return false;
  try {
    await ensureDmSchema();
    const [[row]] = await db.query(
      `
      SELECT 1
      FROM vine_conversations c
      LEFT JOIN vine_conversation_members gm
        ON gm.conversation_id = c.id AND gm.user_id = ? AND gm.status = 'active'
      WHERE c.id = ?
        AND (
          (COALESCE(c.conversation_type, 'direct') = 'direct'
            AND (c.user1_id = ? OR c.user2_id = ?))
          OR (c.conversation_type = 'group' AND gm.user_id IS NOT NULL)
        )
      LIMIT 1
      `,
      [uid, cid, uid, uid]
    );
    return Boolean(row);
  } catch {
    return false;
  }
};

const getDmConversationParticipants = async (conversationId) => {
  const cid = Number(conversationId);
  if (!cid) return null;
  try {
    await ensureDmSchema();
    const [[row]] = await db.query(
      `
      SELECT user1_id, user2_id
      FROM vine_conversations
      WHERE id = ?
        AND COALESCE(conversation_type, 'direct') = 'direct'
      LIMIT 1
      `,
      [cid]
    );
    return row || null;
  } catch {
    return null;
  }
};

const getVineUserCallSummary = async (userId) => {
  const uid = Number(userId);
  if (!uid) return null;
  try {
    const [[row]] = await db.query(
      `
      SELECT id, username, display_name, avatar_url, is_verified
      FROM vine_users
      WHERE id = ?
      LIMIT 1
      `,
      [uid]
    );
    return row || null;
  } catch {
    return null;
  }
};

const createMissedCallNotification = async ({ toUserId, fromUserId, conversationId, callId }) => {
  const targetId = Number(toUserId);
  const actorId = Number(fromUserId);
  const cid = Number(conversationId);
  if (!targetId || !actorId || !cid) return;
  const meta = JSON.stringify({
    conversation_id: cid,
    call_id: callId || null,
    target_path: `/vine/dms/${cid}`,
  });
  try {
    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id, meta_json)
      VALUES (?, ?, 'missed_call', NULL, NULL, ?)
      `,
      [targetId, actorId, meta]
    );
  } catch {
    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
      VALUES (?, ?, 'missed_call', NULL, NULL)
      `,
      [targetId, actorId]
    ).catch(() => {});
  }
  io.to(`user-${targetId}`).emit("notification");
};

const finalizeDmCall = async (callId, status) => {
  const normalizedCallId = String(callId || "").trim();
  const call = activeDmCalls.get(normalizedCallId);
  if (!call) return null;

  activeDmCalls.delete(normalizedCallId);
  if (call.ringTimer) clearTimeout(call.ringTimer);
  const durationSeconds = call.connectedAt
    ? Math.max(1, Math.floor((Date.now() - call.connectedAt) / 1000))
    : 0;

  let message = null;
  try {
    message = await recordDmCallMessage({
      conversationId: call.conversationId,
      callId: normalizedCallId,
      callerId: call.callerId,
      status,
      durationSeconds,
    });
  } catch (err) {
    console.warn("DM call history could not be saved:", err?.message || err);
  }

  if (status === "missed") {
    await createMissedCallNotification({
      toUserId: call.calleeId,
      fromUserId: call.callerId,
      conversationId: call.conversationId,
      callId: normalizedCallId,
    }).catch(() => {});
  }
  return message;
};

io.on("connection", (socket) => {
  console.log("🔌 Socket connected:", socket.id);

  const uid = Number(socket.data.userId);
  const existingSockets = userIdToSockets.get(uid);
  const wasOnline = Boolean(existingSockets && existingSockets.size > 0);
  socket.join(`user-${uid}`);
  socketToUserId.set(socket.id, uid);
  if (!userIdToSockets.has(uid)) userIdToSockets.set(uid, new Set());
  userIdToSockets.get(uid).add(socket.id);
  if (!wasOnline) io.emit("user_presence_changed", { userId: uid, is_online_now: true, last_active_at: new Date().toISOString() });

  registerVineEClassSocketHandlers({
    io,
    socket,
    db,
  });

  socket.on("join_conversation", async (conversationId) => {
    const userId = socketToUserId.get(socket.id);
    if (!(await isDmConversationParticipant(conversationId, userId))) return;
    socket.join(`conversation-${conversationId}`);
    console.log("💬 Joined conversation:", conversationId);
  });

  socket.on("leave_conversation", (conversationId) => {
    socket.leave(`conversation-${conversationId}`);
  });

  socket.on("dm_typing_start", ({ conversationId }) => {
    const userId = socketToUserId.get(socket.id);
    if (!conversationId || !userId || !socket.rooms.has(`conversation-${conversationId}`)) return;
    socket.to(`conversation-${conversationId}`).emit("dm_typing_start", {
      conversationId,
      userId,
    });
  });

  socket.on("dm_typing_stop", ({ conversationId }) => {
    const userId = socketToUserId.get(socket.id);
    if (!conversationId || !userId || !socket.rooms.has(`conversation-${conversationId}`)) return;
    socket.to(`conversation-${conversationId}`).emit("dm_typing_stop", {
      conversationId,
      userId,
    });
  });

  socket.on("dm_call_invite", async (payload = {}) => {
    const conversationId = payload.conversationId;
    const callId = String(payload.callId || "").trim();
    if (!conversationId || !callId || callId.length > 120 || !payload.offer) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeSuspension = await getActiveVineSuspension(db, fromUserId).catch((error) => {
      console.error("DM call suspension check failed:", error);
      return null;
    });
    if (activeSuspension) {
      socket.emit("dm_call_decline", {
        conversationId,
        callId,
        fromUserId,
        toUserId: fromUserId,
        reason: "suspended",
        suspension: activeSuspension,
      });
      return;
    }
    const participants = await getDmConversationParticipants(conversationId);
    const toUserId = Number(participants?.user1_id) === Number(fromUserId)
      ? Number(participants?.user2_id || 0)
      : Number(participants?.user1_id || 0);
    if (!toUserId || Number(toUserId) === Number(fromUserId)) return;
    if (activeDmCalls.has(callId)) return;
    const activeCall = {
      callId,
      conversationId: Number(conversationId),
      callerId: Number(fromUserId),
      calleeId: Number(toUserId),
      callerSocketId: socket.id,
      calleeSocketId: null,
      createdAt: Date.now(),
      acceptedAt: null,
      connectedAt: null,
      ringTimer: null,
    };
    activeCall.ringTimer = setTimeout(async () => {
      if (!activeDmCalls.has(callId)) return;
      io.to(`user-${activeCall.callerId}`).emit("dm_call_end", {
        conversationId: activeCall.conversationId,
        callId,
        reason: "no_answer",
      });
      io.to(`user-${activeCall.calleeId}`).emit("dm_call_end", {
        conversationId: activeCall.conversationId,
        callId,
        reason: "no_answer",
      });
      await finalizeDmCall(callId, "missed");
    }, 50000);
    activeDmCalls.set(callId, activeCall);
    const caller = await getVineUserCallSummary(fromUserId);
    const invitePayload = {
      ...payload,
      fromUserId,
      toUserId,
      caller,
      createdAt: new Date().toISOString(),
    };
    io.to(`user-${toUserId}`).emit("dm_call_invite", invitePayload);
    if (!userIdToSockets.has(Number(toUserId))) {
      await finalizeDmCall(callId, "missed");
      io.to(`user-${fromUserId}`).emit("dm_call_decline", {
        conversationId,
        callId,
        fromUserId: toUserId,
        toUserId: fromUserId,
        reason: "offline",
      });
    }
  });

  socket.on("dm_call_accept", async (payload = {}) => {
    const conversationId = payload.conversationId;
    if (!conversationId || !payload.callId || !payload.answer) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeCall = activeDmCalls.get(String(payload.callId || "").trim());
    if (
      !activeCall ||
      activeCall.conversationId !== Number(conversationId) ||
      Number(activeCall.calleeId) !== Number(fromUserId)
    ) return;
    activeCall.acceptedAt = activeCall.acceptedAt || Date.now();
    activeCall.calleeSocketId = socket.id;
    if (activeCall.ringTimer) clearTimeout(activeCall.ringTimer);
    activeCall.ringTimer = null;
    const targetRoom = `user-${activeCall.callerId}`;
    socket.to(targetRoom).emit("dm_call_accept", {
      ...payload,
      fromUserId,
    });
    socket.to(`user-${activeCall.calleeId}`).emit("dm_call_answered_elsewhere", {
      conversationId: activeCall.conversationId,
      callId: activeCall.callId,
    });
  });

  socket.on("dm_call_connected", async (payload = {}) => {
    const conversationId = payload.conversationId;
    if (!conversationId || !payload.callId) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeCall = activeDmCalls.get(String(payload.callId || "").trim());
    if (
      !activeCall ||
      !activeCall.acceptedAt ||
      activeCall.conversationId !== Number(conversationId) ||
      ![activeCall.callerId, activeCall.calleeId].includes(Number(fromUserId))
    ) return;
    activeCall.connectedAt = activeCall.connectedAt || Date.now();
  });

  socket.on("dm_call_decline", async (payload = {}) => {
    const conversationId = payload.conversationId;
    if (!conversationId || !payload.callId) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeCall = activeDmCalls.get(String(payload.callId || "").trim());
    if (
      !activeCall ||
      activeCall.conversationId !== Number(conversationId) ||
      Number(activeCall.calleeId) !== Number(fromUserId)
    ) return;
    const targetRoom = `user-${activeCall.callerId}`;
    socket.to(targetRoom).emit("dm_call_decline", {
      ...payload,
      fromUserId,
    });
    socket.to(`user-${activeCall.calleeId}`).emit("dm_call_end", {
      conversationId: activeCall.conversationId,
      callId: activeCall.callId,
      reason: "declined_elsewhere",
    });
    await finalizeDmCall(
      payload.callId,
      payload.reason === "busy" ? "busy" : "declined"
    );
  });

  socket.on("dm_call_end", async (payload = {}) => {
    const conversationId = payload.conversationId;
    if (!conversationId || !payload.callId) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeCall = activeDmCalls.get(String(payload.callId || "").trim());
    if (
      !activeCall ||
      activeCall.conversationId !== Number(conversationId) ||
      ![activeCall.callerId, activeCall.calleeId].includes(Number(fromUserId))
    ) return;
    const targetUserId = Number(fromUserId) === activeCall.callerId
      ? activeCall.calleeId
      : activeCall.callerId;
    const targetRoom = `user-${targetUserId}`;
    socket.to(targetRoom).emit("dm_call_end", {
      ...payload,
      fromUserId,
    });
    const finalStatus = activeCall.connectedAt
      ? "completed"
      : activeCall.acceptedAt
        ? "failed"
        : "missed";
    await finalizeDmCall(payload.callId, finalStatus);
  });

  socket.on("dm_call_signal", async (payload = {}) => {
    const conversationId = payload.conversationId;
    if (!conversationId || !payload.callId || !payload.candidate) return;
    const fromUserId = socket.data.userId;
    if (!(await isDmConversationParticipant(conversationId, fromUserId))) return;
    const activeCall = activeDmCalls.get(String(payload.callId || "").trim());
    if (
      !activeCall ||
      activeCall.conversationId !== Number(conversationId) ||
      ![activeCall.callerId, activeCall.calleeId].includes(Number(fromUserId))
    ) return;
    const targetUserId = Number(fromUserId) === activeCall.callerId
      ? activeCall.calleeId
      : activeCall.callerId;
    const targetRoom = `user-${targetUserId}`;
    socket.to(targetRoom).emit("dm_call_signal", {
      ...payload,
      fromUserId,
    });
  });

  socket.on("disconnect", () => {
    const uid = socketToUserId.get(socket.id);
    let userIsOffline = false;
    if (uid) {
      const set = userIdToSockets.get(uid);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          userIdToSockets.delete(uid);
          userIsOffline = true;
          db.query("UPDATE vine_users SET last_active_at = NOW() WHERE id = ?", [uid]).catch(() => {});
          io.emit("user_presence_changed", {
            userId: uid,
            is_online_now: false,
            last_active_at: new Date().toISOString(),
          });
        }
      }
      socketToUserId.delete(socket.id);
    }
    const disconnectedCalls = Array.from(activeDmCalls.values()).filter((call) =>
      call.callerSocketId === socket.id ||
      call.calleeSocketId === socket.id ||
      (!call.acceptedAt && userIsOffline && Number(call.calleeId) === Number(uid))
    );
    disconnectedCalls.forEach((call) => {
      const otherUserId = Number(uid) === call.callerId ? call.calleeId : call.callerId;
      io.to(`user-${otherUserId}`).emit("dm_call_end", {
        conversationId: call.conversationId,
        callId: call.callId,
        fromUserId: uid,
        reason: "disconnected",
      });
      const finalStatus = call.connectedAt
        ? "completed"
        : call.acceptedAt
          ? "failed"
          : "missed";
      void finalizeDmCall(call.callId, finalStatus);
    });
    console.log("❌ Socket disconnected:", socket.id);
  });
});

validateSecurityConfiguration();
const listenHost = process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
server.listen(PORT, listenHost, () => {
  console.log(`✅ Spess Ark backend + WS running on http://localhost:${PORT}`);
  startVineEClassHostReaper({ io, db });
  ensureDmSchema()
    .then(() => console.log("✅ Vine group DM storage ready"))
    .catch((err) => {
      console.error("Vine group DM storage setup failed:", err);
    });
  ensureTeacherAccountLifecycleColumns(pool).catch((err) => {
    console.error("Teacher account lifecycle setup failed:", err);
  });
  ensureStudentLifecycleColumns(pool).catch((err) => {
    console.error("Student lifecycle setup failed:", err);
  });
  ensureAlevelPromotionSchemaReady(pool).catch((err) => {
    console.error("A-Level promotion lifecycle setup failed:", err);
  });
  ensureParentPortalSchemaReady(pool)
    .then(() => console.log("✅ SPESS Parents storage ready"))
    .catch((err) => {
      console.error("SPESS Parents storage setup failed:", err);
    });
  ensureSiteVisitSchemaReady(pool)
    .then(() => console.log("✅ Public visitor counter ready"))
    .catch((err) => {
      console.error("Public visitor counter setup failed:", err);
    });
  ensureTeacherAssignmentLifecycleColumns(pool).catch((err) => {
    console.error("Teacher assignment lifecycle setup failed:", err);
  });
  ensureTimetableSchemaReady(pool)
    .then(() => console.log("✅ Timetable storage ready"))
    .catch((err) => {
      console.error("Timetable storage setup failed:", err);
    });
});
