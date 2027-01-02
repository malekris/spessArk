import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { db } from "../../server.js";
import { sendVineWelcomeEmail, sendVineResetCodeEmail, sendVineVerificationCodeEmail, sendVineSuspensionEmail, sendVineUnsuspensionEmail, sendVineWarningEmail, sendVineDeletionScheduledEmail, sendVineDeletionCancelledEmail } from "../../utils/email.js";
import authMiddleware from "../../middleware/authMiddleware.js";
import authOptional from "../authOptional.js";
import { authenticate } from "../auth.js";
import { uploadAvatarMemory, uploadBannerMemory, uploadCommunitySupportFile } from "../../middleware/upload.js";
import { io } from "../../server.js"; 
import { uploadPostCloudinary } from "../../middleware/upload.js";
import cloudinary from "../../config/cloudinary.js";
import sharp from "sharp";
import { S3Client, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getGuardianPerfSnapshot, recordPerfQuery, recordPerfRoute } from "./perfStore.js";
import createVineAnalyticsRouter from "./vineAnalyticsRoutes.js";
import createVineCommunityLibraryRouter from "./vineCommunityLibraryRoutes.js";
import createVineCommunityAssignmentsRouter from "./vineCommunityAssignmentsRoutes.js";
import createVineCommunityAttendanceRouter from "./vineCommunityAttendanceRoutes.js";
import createVineCommunitySettingsRouter from "./vineCommunitySettingsRoutes.js";
import createVineCommunityInsightRouter from "./vineCommunityInsightRoutes.js";
import createVineCommunityDiscoveryRouter from "./vineCommunityDiscoveryRoutes.js";
import createVineCommunityEClassRouter from "./vineCommunityEClassRoutes.js";
import createVineAvatarThumbnailRouter from "./vineAvatarThumbnailRoutes.js";
import createVineNotificationRouter from "./vineNotificationRoutes.js";
import createVineDelightRouter from "./vineDelightRoutes.js";
import createVineMultiplayerRouter from "./vineMultiplayerRoutes.js";
import createVineProfileMediaRouter from "./vineProfileMediaRoutes.js";
import { endEClassRuntimeSession } from "./vineEClassSocket.js";
import { VINE_READ_NOTIFICATION_RETENTION_DAYS, createCleanupExpiredReadNotifications } from "./vineNotificationCleanup.js";
import { VINE_CACHE_TTLS, buildVineCacheKey, readThroughVineCache, clearVineReadCache } from "./vineCache.js";
import { getPokePair, resolvePokeState } from "./profilePokes.js";
import { calculateConsecutiveDayStreak } from "./profileStreak.js";
import { buildProfilePicturePostPayload } from "./profilePicturePost.js";
import { buildSuspensionResponse, getActiveVineSuspension } from "./vineSuspensions.js";
import { getJwtSecret } from "../../config/security.js";
import { createDatabaseRateLimit } from "../../middleware/databaseRateLimit.js";
import { ARCADE_SCORE_SELECT, ARCADE_TOTAL_SQL } from "./vineGameScore.js";
import {
  getSessionExpiry,
  getVineSessionIdleMs,
  resolveRequestedSessionMode,
} from "../../utils/deviceSession.js";

const router = express.Router();
const limitVineResetIssue = createDatabaseRateLimit(() => db, { namespace: "vine-reset-issue", max: 3, account: (req) => req.body?.email });
const limitVineResetVerify = createDatabaseRateLimit(() => db, { namespace: "vine-reset-verify", max: 5, account: (req) => req.body?.email });
router.use(createVineAvatarThumbnailRouter());
const applyManagedVisualNoCache = (res) => {
  res.set({
    "Cache-Control": "no-cache, no-store, must-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  });
};
const managedVisualNoCache = (_req, res, next) => {
  applyManagedVisualNoCache(res);
  next();
};
const SESSION_IDLE_MS = 1 * 60 * 60 * 1000;
const JWT_SECRET = getJwtSecret();
const VINE_JWT_EXPIRES_IN = process.env.VINE_JWT_EXPIRES_IN || "7d";
const GIPHY_API_KEY = process.env.GIPHY_API_KEY || "";
const USE_R2_UPLOADS = String(process.env.USE_R2_UPLOADS || "").toLowerCase() === "true";
const R2_ACCOUNT_ID = String(process.env.R2_ACCOUNT_ID || "").trim();
const R2_BUCKET = String(process.env.R2_BUCKET || "").trim();
const R2_ACCESS_KEY_ID = String(process.env.R2_ACCESS_KEY_ID || "").trim();
const R2_SECRET_ACCESS_KEY = String(process.env.R2_SECRET_ACCESS_KEY || "").trim();
const R2_PUBLIC_BASE_URL = String(process.env.R2_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
const R2_ENDPOINT =
  R2_ACCOUNT_ID
    ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
    : String(process.env.R2_ENDPOINT || "").trim();
const r2Ready = Boolean(
  R2_BUCKET && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_ENDPOINT && R2_PUBLIC_BASE_URL
);
const r2Client = r2Ready
  ? new S3Client({
      region: "auto",
      endpoint: R2_ENDPOINT,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
    })
  : null;

// Guardian-managed website visuals are stored in Cloudflare R2 only. Failing
// clearly here prevents an accidental fallback to a legacy storage provider.
const requireR2Storage = (_req, res, next) => {
  if (!r2Ready || !r2Client) {
    return res.status(503).json({ message: "Cloudflare R2 storage is not configured." });
  }
  next();
};

const isR2Url = (rawUrl) => {
  const asString = String(rawUrl || "").trim();
  if (!asString) return false;
  if (R2_PUBLIC_BASE_URL && asString.startsWith(R2_PUBLIC_BASE_URL)) return true;
  return /\.r2\.dev\//i.test(asString) || /\.r2\.cloudflarestorage\.com\//i.test(asString);
};

const isStoredVineUploadUrl = (rawUrl) => {
  if (isR2Url(rawUrl)) return true;
  try {
    const parsed = new URL(String(rawUrl || ""));
    return parsed.protocol === "https:" && parsed.hostname === "res.cloudinary.com";
  } catch {
    return false;
  }
};

const extractR2KeyFromUrl = (rawUrl) => {
  const asString = String(rawUrl || "").trim();
  if (!asString) return null;
  if (R2_PUBLIC_BASE_URL && asString.startsWith(R2_PUBLIC_BASE_URL)) {
    return asString.slice(R2_PUBLIC_BASE_URL.length).replace(/^\/+/, "");
  }
  try {
    const parsed = new URL(asString);
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (!parts.length) return null;
    if (
      /\.r2\.cloudflarestorage\.com$/i.test(parsed.hostname) &&
      parts[0] === R2_BUCKET
    ) {
      parts.shift();
    }
    return parts.join("/") || null;
  } catch {
    return null;
  }
};

const extractCloudinaryPublicId = (rawUrl) => {
  const asString = String(rawUrl || "").trim();
  if (!asString) return null;
  try {
    const parsed = new URL(asString);
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const uploadIndex = pathParts.findIndex((p) => p === "upload");
    if (uploadIndex < 0) return null;
    const tail = pathParts.slice(uploadIndex + 1);
    if (!tail.length) return null;
    if (/^(image|video|raw)$/i.test(tail[0])) tail.shift();
    if (/^(upload|private|authenticated)$/i.test(tail[0])) tail.shift();
    if (tail[0] && /^v\d+$/i.test(tail[0])) tail.shift();
    if (!tail.length) return null;
    const last = tail[tail.length - 1] || "";
    tail[tail.length - 1] = last.replace(/\.[^/.?#]+$/, "");
    const publicId = tail.join("/");
    return publicId || null;
  } catch {
    return null;
  }
};

const mapGiphyGif = (item) => {
  const images = item?.images || {};
  const full =
    images.fixed_width?.url ||
    images.downsized?.url ||
    images.original?.url ||
    null;
  const preview =
    images.fixed_width_small?.url ||
    images.fixed_height_small?.url ||
    images.preview_gif?.url ||
    images.fixed_width?.url ||
    full;
  if (!full) return null;
  return {
    id: item?.id || crypto.randomUUID(),
    title: item?.title || "GIF",
    url: full,
    preview_url: preview,
  };
};

const fetchGiphy = async (endpoint, params = {}) => {
  if (!GIPHY_API_KEY) {
    return { results: [], error: "GIPHY_API_KEY missing" };
  }
  const qs = new URLSearchParams({
    api_key: GIPHY_API_KEY,
    rating: "pg-13",
    lang: "en",
    ...params,
  });
  const url = `https://api.giphy.com/v1/gifs/${endpoint}?${qs.toString()}`;
  const res = await fetch(url);
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`GIPHY ${endpoint} failed (${res.status}): ${txt}`);
  }
  const json = await res.json();
  const results = Array.isArray(json?.data) ? json.data.map(mapGiphyGif).filter(Boolean) : [];
  return { results };
};

const emitVineFeedUpdated = (payload = {}) => {
  clearVineReadCache();
  try {
    io.emit("vine_feed_updated", payload);
  } catch (err) {
    console.warn("Failed to emit vine_feed_updated", err?.message || err);
  }
};

const emitVineStatusUpdated = (payload = {}) => {
  clearVineReadCache();
  try {
    io.emit("vine_status_updated", payload);
  } catch (err) {
    console.warn("Failed to emit vine_status_updated", err?.message || err);
  }
};

const isLikelyVideoUrl = (url) =>
  /\/video\/upload\//i.test(url) || /\.(mp4|mov|webm|m4v|avi|mkv|ogv)(\?|$)/i.test(url);

const isLikelyRawUrl = (url) =>
  /\/raw\/upload\//i.test(url) || /\.pdf(\?|$)/i.test(url);

const isLikelyImageUrl = (url) => {
  const value = String(url || "").trim();
  if (!value) return false;
  if (isLikelyVideoUrl(value) || isLikelyRawUrl(value)) return false;
  return (
    isR2Url(value) ||
    /\/image\/upload\//i.test(value) ||
    /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)(\?|$)/i.test(value)
  );
};

const VINE_POST_MAX_LENGTH = 5000;
const VINE_POST_MAX_MEDIA_FILES = 30;
const COMMUNITY_MEMORY_WALL_TAG = "memorywall";
const VINE_SYSTEM_NOTICE_VERSION = String(
  process.env.VINE_SYSTEM_NOTICE_VERSION || "2026-03-vine-refresh"
).trim();
const VINE_SYSTEM_NOTICE_TITLE = String(
  process.env.VINE_SYSTEM_NOTICE_TITLE || "A quick Vine update"
).trim();
const VINE_SYSTEM_NOTICE_MESSAGE = String(
  process.env.VINE_SYSTEM_NOTICE_MESSAGE ||
    "We have polished a few things across Vine to keep it lighter, cleaner, and easier to use. Tap okay to continue."
).trim();
const VINE_SYSTEM_NOTICE_ENABLED = !["0", "false", "off"].includes(
  String(process.env.VINE_SYSTEM_NOTICE_ENABLED || "true").trim().toLowerCase()
);
const VINE_AUTH_THEME_DEFAULT_COVER_URL = String(
  process.env.VINE_AUTH_THEME_DEFAULT_COVER_URL || "/newactivities/fffffffffff.jpg"
).trim();
const VINE_SITE_VISUAL_DEFAULT_HOME_HERO_URL = String(
  process.env.VINE_SITE_VISUAL_DEFAULT_HOME_HERO_URL || "/newhome.jpg"
).trim();
const VINE_SITE_VISUAL_DEFAULT_BOARDING_LOGIN_URL = String(
  process.env.VINE_SITE_VISUAL_DEFAULT_BOARDING_LOGIN_URL || "/newactivities/covercover.jpeg"
).trim();
const VINE_SITE_VISUAL_DEFAULT_ARK_AUTH_SLIDES = Array.from({ length: 11 }, (_, index) => `/slide${index + 1}.jpg`);
const VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_BANNER_URL = String(
  process.env.VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_BANNER_URL || "/newactivities/cov.jpg"
).trim();
const VINE_SITE_VISUAL_DEFAULT_CONTACT_HERO_URL = String(
  process.env.VINE_SITE_VISUAL_DEFAULT_CONTACT_HERO_URL || "/celine.jpg"
).trim();
const VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_GALLERY = [
  "/newactivities/IMG_5033.jpg",
  "/newactivities/IMG_5036.jpg",
  "/newactivities/IMG_5038.jpg",
  "/newactivities/IMG_5045%202.jpg",
  "/newactivities/IMG_5049%202.jpg",
  "/newactivities/IMG_5050.jpg",
  "/newactivities/IMG_5054.jpg",
  "/newactivities/IMG_5055.jpg",
  "/newactivities/IMG_5061.jpg",
  "/newactivities/IMG_5063.jpg",
  "/newactivities/IMG_5067.jpg",
  "/newactivities/IMG_5084.jpg",
  "/newactivities/IMG_5086%202.jpg",
  "/newactivities/IMG_5087%202.jpg",
  "/newactivities/IMG_5088%202.jpg",
  "/newactivities/IMG_5090.jpg",
  "/newactivities/IMG_5093.jpg",
  "/newactivities/IMG_5094.jpg",
  "/newactivities/IMG_5096.jpg",
  "/newactivities/IMG_5101.jpg",
  "/newactivities/IMG_5115%202.jpg",
  "/newactivities/IMG_5117.jpg",
  ...Array.from({ length: 20 }, (_, index) => `/image${index + 1}.jpg`),
];
const VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_LATEST_BATCH = VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_GALLERY.slice(0, 6);
const VINE_SITE_VISUAL_DEFAULT_HOMEPAGE_CONTENT = {
  why_spess: {
    eyebrow: "Why choose SPESS?",
    title: "A grounded education for a changing world.",
    intro: "Learners grow through strong academics, purposeful discipline, faith, and a connected school community.",
    cards: [
      { title: "Whole-learner growth", body: "Academic ambition, character, confidence, and service are developed together." },
      { title: "Accessible excellence", body: "A government USE school committed to quality O-Level and A-Level education." },
      { title: "Faith in action", body: "Church of Uganda values shape a caring culture of responsibility and purpose." },
      { title: "Connected community", body: "Families, teachers, and learners stay informed through our digital school platforms." },
    ],
  },
  academic_pathways: {
    eyebrow: "Academic pathways",
    title: "A clear journey from foundation to future.",
    intro: "Our learning pathways support students as they build knowledge, discover strengths, and prepare for their next step.",
    items: [
      {
        label: "O-Level",
        title: "Build a strong foundation",
        body: "A broad secondary education that strengthens core knowledge, study habits, practical skills, and personal responsibility.",
        highlights: ["Government USE access", "Broad subject foundation", "Guided learner development"],
      },
      {
        label: "A-Level",
        title: "Prepare with direction",
        body: "Focused advanced study that helps learners deepen subject mastery and prepare for university, training, and service.",
        highlights: ["Focused subject combinations", "Higher-study preparation", "Leadership and responsibility"],
      },
    ],
  },
  digital_platforms: {
    eyebrow: "Digital campus",
    title: "School life, learning, and progress—connected.",
    intro: "Our digital platforms make essential school services easier to reach for learners, teachers, and families.",
    items: [
      { key: "ark", title: "SPESS ARK", body: "Academic workflows, teacher tools, marks, and school administration in one place.", cta: "Open ARK", href: "/ark" },
      { key: "vine", title: "SPESS Vine", body: "A school community space for communication, learning, news, and participation.", cta: "Enter Vine", href: "/vine/enter" },
      { key: "reports", title: "SPESS Reports", body: "Secure access for families to view learner progress and released school reports.", cta: "View reports", href: "/reports" },
      { key: "mail", title: "SPESS MAIL", body: "A new school inbox for the messages that matter—coming soon.", cta: "Coming soon", href: "/mail" },
    ],
  },
  headteacher: {
    eyebrow: "A word from school leadership",
    title: "Welcome to St. Phillip’s.",
    name: "The Headteacher",
    role: "Headteacher",
    message: "We believe every learner deserves an education that calls out their ability, strengthens their character, and prepares them to serve with confidence. At St. Phillip’s, academic growth and faith move together in a community where every learner is known and encouraged.",
    image_url: "",
  },
  faqs: [
    { question: "Which academic levels does St. Phillip’s offer?", answer: "The school offers both O-Level and A-Level secondary education." },
    { question: "Is St. Phillip’s a government USE school?", answer: "Yes. St. Phillip’s is a government USE school committed to accessible, quality education." },
    { question: "How can families access learner reports?", answer: "Use SPESS Reports from the homepage. Families can sign in through the secure reports portal when reports are released." },
    { question: "Where can I find current school dates and updates?", answer: "The School Updates section on this homepage shows published news and important dates from the current academic calendar." },
    { question: "How can I contact or visit the school?", answer: "Use the contact section below for the school’s communication channels and campus map." },
  ],
  quick_actions: [
    { key: "ark", label: "ARK", href: "/ark" },
    { key: "vine", label: "Vine", href: "/vine/enter" },
    { key: "reports", label: "Reports", href: "/reports" },
    { key: "mail", label: "Mail", href: "/mail" },
    { key: "contact", label: "Contact", href: "#contact" },
  ],
};
const VINE_AUTH_THEME_EFFECT_OPTIONS = new Set([
  "clean",
  "cinematic",
  "floral",
  "botanical",
  "dawn",
  "noir",
]);
const VINE_AUTH_THEME_ALIGNMENT_OPTIONS = new Set(["left", "center", "right"]);

const deleteR2ObjectByUrl = async (url) => {
  if (!isR2Url(url) || !r2Client || !r2Ready) return false;
  const key = extractR2KeyFromUrl(url);
  if (!key) return false;
  try {
    await r2Client.send(
      new DeleteObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
      })
    );
  } catch {
    // A missing object should not prevent its database reference being replaced.
  }
  return true;
};

const deleteCloudinaryByUrl = async (url) => {
  if (await deleteR2ObjectByUrl(url)) return;

  const asString = String(url || "");
  const publicId = extractCloudinaryPublicId(asString);
  if (!publicId) return;

  const resourceTypes = isLikelyRawUrl(asString)
    ? ["raw"]
    : isLikelyVideoUrl(asString)
    ? ["video"]
    : ["image", "video", "raw"];

  for (const resourceType of resourceTypes) {
    try {
      const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: resourceType,
        invalidate: true,
      });
      if (result?.result === "ok" || result?.result === "deleted") return;
    } catch {
      // try next resource type
    }
  }
};

const isUserBlocked = async (blockerId, blockedId) => {
  if (!blockerId || !blockedId) return false;
  const [rows] = await db.query(
    "SELECT 1 FROM vine_blocks WHERE blocker_id = ? AND blocked_id = ? LIMIT 1",
    [blockerId, blockedId]
  );
  return rows.length > 0;
};

const isUserMuted = async (muterId, mutedId) => {
  if (!muterId || !mutedId) return false;
  const [rows] = await db.query(
    "SELECT 1 FROM vine_mutes WHERE muter_id = ? AND muted_id = ? LIMIT 1",
    [muterId, mutedId]
  );
  return rows.length > 0;
};

const isMutedBy = async (muterId, mutedId) => {
  return isUserMuted(muterId, mutedId);
};

const isModeratorAccount = (user) => {
  if (!user) return false;
  if (Number(user.is_admin) === 1) return true;
  if (String(user.role || "").toLowerCase() === "moderator") return true;
  if (String(user.badge_type || "").toLowerCase() === "guardian") return true;
  return ["vine guardian","vine_guardian"].includes(String(user.username || "").toLowerCase());
};

const isGuardianAccountById = async (userId) => {
  const numericUserId = Number(userId || 0);
  if (!numericUserId) return false;
  const [[row]] = await db.query(
    "SELECT username, role, is_admin, badge_type FROM vine_users WHERE id = ? LIMIT 1",
    [numericUserId]
  );
  return isModeratorAccount(row);
};

const getClientIp = (req) => {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (forwarded) return forwarded.slice(0, 64);
  return String(req.socket?.remoteAddress || "").slice(0, 64);
};

const extractBirthdayMonthDay = (value) => {
  const raw = String(value || "").trim();
  const directMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (directMatch) {
    return {
      month: Number(directMatch[2]),
      day: Number(directMatch[3]),
    };
  }

  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return {
    month: Number(dt.getUTCMonth()) + 1,
    day: Number(dt.getUTCDate()),
  };
};

const isLeapYear = (year) =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const buildBirthdayDateForYear = (year, month, day) => {
  const normalizedMonth = Number(month || 0);
  const normalizedDay = Number(day || 0);
  if (!normalizedMonth || !normalizedDay) return null;
  if (normalizedMonth === 2 && normalizedDay === 29 && !isLeapYear(year)) {
    return new Date(year, 1, 28, 12, 0, 0, 0);
  }
  return new Date(year, normalizedMonth - 1, normalizedDay, 12, 0, 0, 0);
};

const getUpcomingBirthdayData = (value, reference = new Date()) => {
  const monthDay = extractBirthdayMonthDay(value);
  if (!monthDay) return null;

  const today = new Date(
    reference.getFullYear(),
    reference.getMonth(),
    reference.getDate(),
    0,
    0,
    0,
    0
  );
  let nextBirthday = buildBirthdayDateForYear(today.getFullYear(), monthDay.month, monthDay.day);
  if (!nextBirthday) return null;

  let birthdayStart = new Date(
    nextBirthday.getFullYear(),
    nextBirthday.getMonth(),
    nextBirthday.getDate(),
    0,
    0,
    0,
    0
  );

  if (birthdayStart < today) {
    nextBirthday = buildBirthdayDateForYear(today.getFullYear() + 1, monthDay.month, monthDay.day);
    if (!nextBirthday) return null;
    birthdayStart = new Date(
      nextBirthday.getFullYear(),
      nextBirthday.getMonth(),
      nextBirthday.getDate(),
      0,
      0,
      0,
      0
    );
  }

  const daysUntil = Math.round((birthdayStart.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  return {
    birthMonth: monthDay.month,
    birthDay: monthDay.day,
    daysUntil,
    nextBirthdayAt: birthdayStart.toISOString(),
  };
};

const BIRTHDAY_EDIT_WINDOW_DAYS = 365;
const BIRTHDAY_EDIT_LIMIT = 2;

const normalizeBirthdayDateValue = (value) => {
  const raw = String(value || "").trim();
  const directMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (directMatch) {
    return `${directMatch[1]}-${directMatch[2]}-${directMatch[3]}`;
  }
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate()
  ).padStart(2, "0")}`;
};

const validateBirthdayInput = (rawValue) => {
  const rawDate = String(rawValue || "").trim();
  const match = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return { ok: false, message: "Please enter a valid birthday" };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    Number.isNaN(parsed.getTime()) ||
    Number(parsed.getUTCFullYear()) !== year ||
    Number(parsed.getUTCMonth()) !== month - 1 ||
    Number(parsed.getUTCDate()) !== day
  ) {
    return { ok: false, message: "Please enter a valid birthday" };
  }

  if (parsed > new Date()) {
    return { ok: false, message: "Birthday cannot be in the future" };
  }

  return { ok: true, rawDate, parsed };
};

const buildBirthdayEditState = (rows = []) => {
  const recentRows = Array.isArray(rows) ? rows : [];
  const count = recentRows.length;
  const remaining = Math.max(0, BIRTHDAY_EDIT_LIMIT - count);
  const newest = recentRows[0] || null;
  const oldest = recentRows[count - 1] || null;
  const nextAvailableAt =
    count >= BIRTHDAY_EDIT_LIMIT && oldest?.edited_at
      ? new Date(new Date(oldest.edited_at).getTime() + BIRTHDAY_EDIT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
      : null;
  return {
    birthday_edits_used_last_365_days: count,
    birthday_edits_remaining: remaining,
    birthday_last_edited_at: newest?.edited_at ? new Date(newest.edited_at).toISOString() : null,
    birthday_next_edit_available_at: nextAvailableAt,
  };
};

const buildDisplayNameEditState = (rows = []) => {
  const recentRows = Array.isArray(rows) ? rows : [];
  const count = recentRows.length;
  const remaining = Math.max(0, BIRTHDAY_EDIT_LIMIT - count);
  const newest = recentRows[0] || null;
  const oldest = recentRows[count - 1] || null;
  const nextAvailableAt =
    count >= BIRTHDAY_EDIT_LIMIT && oldest?.edited_at
      ? new Date(new Date(oldest.edited_at).getTime() + BIRTHDAY_EDIT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
      : null;
  return {
    display_name_edits_used_last_365_days: count,
    display_name_edits_remaining: remaining,
    display_name_last_edited_at: newest?.edited_at ? new Date(newest.edited_at).toISOString() : null,
    display_name_next_edit_available_at: nextAvailableAt,
  };
};

const normalizeDisplayNameInput = (value) => {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 100);
};

const hasTable = async (dbName, tableName) => {
  const [rows] = await db.query(
    `
    SELECT 1
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    LIMIT 1
    `,
    [dbName, tableName]
  );
  return rows.length > 0;
};

const hasColumn = async (dbName, tableName, columnName) => {
  const [rows] = await db.query(
    `
    SELECT 1
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?
    LIMIT 1
    `,
    [dbName, tableName, columnName]
  );
  return rows.length > 0;
};

const normalizeClientRequestId = (value) => {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  return trimmed.slice(0, 80);
};

let cachedDbName = null;
const getDbName = async () => {
  if (cachedDbName) return cachedDbName;
  const [[row]] = await db.query("SELECT DATABASE() AS dbName");
  cachedDbName = row?.dbName || null;
  return cachedDbName;
};

const VINE_ANALYTICS_TIMEZONE = String(
  process.env.VINE_ANALYTICS_TIMEZONE || "Africa/Kampala"
).trim() || "Africa/Kampala";
const parsedAnalyticsOffsetHours = Number(process.env.VINE_ANALYTICS_TZ_OFFSET_HOURS || 3);
const VINE_ANALYTICS_TZ_OFFSET_HOURS = Number.isFinite(parsedAnalyticsOffsetHours)
  ? parsedAnalyticsOffsetHours
  : 3;

const analyticsDaySql = (expression) =>
  `DATE(DATE_ADD(${expression}, INTERVAL ${VINE_ANALYTICS_TZ_OFFSET_HOURS} HOUR))`;

const analyticsTodaySql = `DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${VINE_ANALYTICS_TZ_OFFSET_HOURS} HOUR))`;

// Sessions do not always end with an explicit logout, so last_seen_at is our passive close marker.
const analyticsSessionDurationSql = (createdExpression, endedExpression) =>
  `GREATEST(TIMESTAMPDIFF(SECOND, ${createdExpression}, COALESCE(${endedExpression}, ${createdExpression})), 0)`;

const getAnalyticsDayKey = (date = new Date(), timeZone = VINE_ANALYTICS_TIMEZONE) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const year = String(map.year || "").padStart(4, "0");
  const month = String(map.month || "").padStart(2, "0");
  const day = String(map.day || "").padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const parseGuardianAnalyticsDateInput = (value, isEnd = false) => {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (raw.length <= 10) {
    const base = new Date(`${raw}${isEnd ? "T23:59:59.999Z" : "T00:00:00.000Z"}`);
    if (Number.isNaN(base.getTime())) return null;
    base.setUTCHours(base.getUTCHours() - VINE_ANALYTICS_TZ_OFFSET_HOURS);
    return base;
  }
  const normalized = raw;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
};

const getGuardianAnalyticsRange = (query = {}, defaultDays = 6) => {
  const now = new Date();
  const rangeEnd = parseGuardianAnalyticsDateInput(query.to, true) || now;
  const rangeStart =
    parseGuardianAnalyticsDateInput(query.from, false) ||
    new Date(rangeEnd.getTime() - defaultDays * 86400000);
  if (rangeStart > rangeEnd) {
    const err = new Error("Invalid date range");
    err.status = 400;
    throw err;
  }
  const rangeMs = Math.max(1, rangeEnd.getTime() - rangeStart.getTime());
  const prevEnd = new Date(rangeStart.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - rangeMs);
  return {
    now,
    rangeStart,
    rangeEnd,
    prevStart,
    prevEnd,
  };
};

const buildAnalyticsUnionSql = (sources = [], { rangeStart = null, rangeEnd = null, selectBuilder } = {}) => {
  const params = [];
  const sql = sources
    .map((source) => {
      const where = [];
      if (source.extraWhere) where.push(source.extraWhere);
      if (rangeStart) {
        where.push(`${source.timeCol} >= ?`);
        params.push(rangeStart);
      }
      if (rangeEnd) {
        where.push(`${source.timeCol} <= ?`);
        params.push(rangeEnd);
      }
      return `
        SELECT ${selectBuilder(source)}
        FROM ${source.table} ${source.alias}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      `;
    })
    .join("\nUNION ALL\n");
  return { sql, params };
};

const calculatePct = (part, whole, decimals = 1) => {
  const safeWhole = Number(whole || 0);
  if (!safeWhole) return 0;
  return Number(((Number(part || 0) / safeWhole) * 100).toFixed(decimals));
};

const ANALYTICS_ACTIVITY_SOURCES = [
  {
    table: "vine_login_events",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "login",
  },
  {
    table: "vine_user_events",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "feed_view",
    extraWhere: "e.event_type = 'feed_view'",
  },
  {
    table: "vine_posts",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "post",
  },
  {
    table: "vine_comments",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "comment",
  },
  {
    table: "vine_likes",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "like",
  },
  {
    table: "vine_revines",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.created_at",
    label: "revine",
  },
  {
    table: "vine_messages",
    alias: "e",
    userCol: "e.sender_id",
    timeCol: "e.created_at",
    label: "dm",
  },
  {
    table: "vine_follows",
    alias: "e",
    userCol: "e.follower_id",
    timeCol: "e.created_at",
    label: "follow",
  },
  {
    table: "vine_community_submissions",
    alias: "e",
    userCol: "e.user_id",
    timeCol: "e.submitted_at",
    label: "assignment_submit",
  },
];

const ANALYTICS_ENGAGEMENT_SOURCES = ANALYTICS_ACTIVITY_SOURCES.filter(
  (source) => !["login", "feed_view"].includes(source.label)
);


let cleanupExpiredReadNotificationsImpl = null;
const cleanupExpiredReadNotifications = async () => {
  if (!cleanupExpiredReadNotificationsImpl) {
    cleanupExpiredReadNotificationsImpl = createCleanupExpiredReadNotifications({
      db,
      clearVineReadCache,
      readNotificationRetentionDays: VINE_READ_NOTIFICATION_RETENTION_DAYS,
    });
  }
  return cleanupExpiredReadNotificationsImpl();
};

const GUARDIAN_ACTIVITY_ONLINE_MS = 5 * 60 * 1000;
const GUARDIAN_ACTIVITY_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

const summarizeGuardianDevice = (rawValue) => {
  const raw = String(rawValue || "").trim();
  if (!raw) return "Unknown device";
  const lower = raw.toLowerCase();
  const browser =
    lower.includes("edg/")
      ? "Edge"
      : lower.includes("opr/") || lower.includes("opera")
      ? "Opera"
      : lower.includes("chrome/")
      ? "Chrome"
      : lower.includes("firefox/")
      ? "Firefox"
      : lower.includes("safari/") && !lower.includes("chrome/")
      ? "Safari"
      : "Browser";
  const platform =
    lower.includes("iphone")
      ? "iPhone"
      : lower.includes("ipad")
      ? "iPad"
      : lower.includes("android")
      ? "Android"
      : lower.includes("mac os") || lower.includes("macintosh")
      ? "Mac"
      : lower.includes("windows")
      ? "Windows"
      : lower.includes("linux")
      ? "Linux"
      : lower.includes("mobile")
      ? "Mobile"
      : "Desktop";
  return `${platform} • ${browser}`;
};

const summarizeVinePostSource = (rawValue) => {
  const lower = String(rawValue || "").trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes("iphone")) return "iPhone";
  if (lower.includes("ipad")) return "iPad";
  if (lower.includes("android")) return "Android";
  if (lower.includes("windows")) return "Windows";
  if (lower.includes("mac os") || lower.includes("macintosh")) return "Mac";
  if (lower.includes("linux")) return "Linux";
  if (lower.includes("mobile")) return "Mobile";
  return "Web";
};

const normalizeVinePostSourceLabel = (rawValue) => {
  const lower = String(rawValue || "").trim().toLowerCase();
  if (!lower) return null;
  if (lower === "iphone") return "iPhone";
  if (lower === "ipad") return "iPad";
  if (lower === "android") return "Android";
  if (lower === "windows") return "Windows";
  if (lower === "mac") return "Mac";
  if (lower === "linux") return "Linux";
  if (lower === "mobile") return "Mobile";
  if (lower === "web") return "Web";
  return summarizeVinePostSource(rawValue);
};

const buildGuardianActivityPath = (item = {}) => {
  if (item.post_id) {
    if (item.comment_id) {
      return `/vine/feed?post=${item.post_id}&comment=${item.comment_id}`;
    }
    return `/vine/feed?post=${item.post_id}`;
  }
  if (item.community_slug) {
    if (item.assignment_id) {
      return `/vine/communities/${item.community_slug}?tab=assignments`;
    }
    return `/vine/communities/${item.community_slug}`;
  }
  if (item.target_username) {
    return `/vine/profile/${item.target_username}`;
  }
  if (item.username) {
    return `/vine/profile/${item.username}`;
  }
  return "/vine/feed";
};

const normalizeGuardianActivityRows = (rows = []) =>
  rows.map((row) => ({
    event_key: row.event_key,
    user_id: Number(row.user_id || 0),
    username: row.username || "",
    display_name: row.display_name || row.username || "",
    avatar_url: row.avatar_url || "",
    is_verified: Number(row.is_verified || 0),
    badge_type: row.badge_type || null,
    role: row.role || "user",
    action_type: row.action_type || "activity",
    action_label: row.action_label || "Did something",
    target_label: row.target_label || "",
    detail: row.detail || "",
    created_at: row.created_at || null,
    post_id: row.post_id ? Number(row.post_id) : null,
    comment_id: row.comment_id ? Number(row.comment_id) : null,
    assignment_id: row.assignment_id ? Number(row.assignment_id) : null,
    community_slug: row.community_slug || "",
    target_username: row.target_username || "",
    navigate_path: buildGuardianActivityPath(row),
  }));

const buildGuardianActivitySnapshot = async (perfCtx, dbName, { loginLimit = 12, actionLimit = 28 } = {}) => {
  const safeLoginLimit = Math.max(10, Math.min(120, Number(loginLimit || 60)));
  const safeActionLimit = Math.max(30, Math.min(200, Number(actionLimit || 120)));
  const cacheKey = buildVineCacheKey("guardian-activity-v2", safeLoginLimit, safeActionLimit);
  const visibleActivityActorSql =
    `LOWER(COALESCE(u.username, '')) NOT IN ('vine guardian', 'vine_guardian', 'vine news', 'vine_news') ` +
    `AND LOWER(COALESCE(u.badge_type, '')) NOT IN ('guardian', 'news')`;

  return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.guardianActivity, async () => {
    const loginTableExists = await hasTable(dbName, "vine_user_sessions");
    if (!loginTableExists) {
      return { recent_logins: [], recent_actions: [] };
    }

    const [loginRows] = await timedVineQuery(
      perfCtx,
      "guardian-activity.recent-logins",
      `
      SELECT
        s.id AS session_id,
        s.user_id,
        s.created_at AS login_at,
        s.last_seen_at,
        s.revoked_at,
        s.device_info,
        s.ip_address,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        u.badge_type,
        u.role
      FROM vine_user_sessions s
      JOIN vine_users u ON u.id = s.user_id
      WHERE ${visibleActivityActorSql}
      ORDER BY s.created_at DESC
      LIMIT ?
      `,
      [safeLoginLimit]
    );

    const recentLoginRows = Array.isArray(loginRows) ? loginRows : [];
    const actionSince = new Date(Date.now() - GUARDIAN_ACTIVITY_LOOKBACK_MS);
    const hasActivityColumns = async (tableName, columns = []) => {
      if (!(await hasTable(dbName, tableName))) return false;
      const checks = await Promise.all(columns.map((column) => hasColumn(dbName, tableName, column)));
      return checks.every(Boolean);
    };

    const postsExists = await hasActivityColumns("vine_posts", ["id", "user_id", "created_at"]);
    const commentsExists = await hasActivityColumns("vine_comments", ["id", "user_id", "post_id", "created_at"]);
    const likesExists = await hasActivityColumns("vine_likes", ["id", "user_id", "post_id", "created_at"]);
    const revinesExists = await hasActivityColumns("vine_revines", ["id", "user_id", "post_id", "created_at"]);
    const followsExists = await hasActivityColumns("vine_follows", ["id", "follower_id", "following_id", "created_at"]);
    const messagesExists =
      (await hasActivityColumns("vine_messages", ["id", "sender_id", "conversation_id", "created_at"])) &&
      (await hasTable(dbName, "vine_conversations"));
    const communityMembersExists = await hasActivityColumns("vine_community_members", ["id", "user_id", "community_id", "joined_at"]);
    const submissionsExists =
      (await hasActivityColumns("vine_community_submissions", ["id", "user_id", "community_id", "submitted_at"])) &&
      (await hasTable(dbName, "vine_community_assignments"));

    const actionSelects = [];
    const actionParams = [];

    if (postsExists) {
      actionSelects.push(`
        SELECT
          CONCAT('post-', p.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'post' AS action_type,
          CASE WHEN p.community_id IS NULL THEN 'Posted on feed' ELSE 'Posted in community' END AS action_label,
          COALESCE(c.name, '') AS target_label,
          LEFT(TRIM(COALESCE(p.content, '')), 120) AS detail,
          p.created_at,
          p.id AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_posts p
        JOIN vine_users u ON u.id = p.user_id
        LEFT JOIN vine_communities c ON c.id = p.community_id
        WHERE p.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (commentsExists) {
      actionSelects.push(`
        SELECT
          CONCAT('comment-', cm.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          CASE WHEN cm.parent_comment_id IS NULL THEN 'comment' ELSE 'reply' END AS action_type,
          CASE WHEN cm.parent_comment_id IS NULL THEN 'Commented on a post' ELSE 'Replied in comments' END AS action_label,
          COALESCE(c.name, '') AS target_label,
          LEFT(TRIM(COALESCE(cm.content, '')), 120) AS detail,
          cm.created_at,
          cm.post_id AS post_id,
          cm.id AS comment_id,
          NULL AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_comments cm
        JOIN vine_users u ON u.id = cm.user_id
        LEFT JOIN vine_posts p ON p.id = cm.post_id
        LEFT JOIN vine_communities c ON c.id = p.community_id
        WHERE cm.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (likesExists) {
      actionSelects.push(`
        SELECT
          CONCAT('like-', l.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'like' AS action_type,
          'Liked a post' AS action_label,
          COALESCE(c.name, '') AS target_label,
          '' AS detail,
          l.created_at,
          l.post_id AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_likes l
        JOIN vine_users u ON u.id = l.user_id
        LEFT JOIN vine_posts p ON p.id = l.post_id
        LEFT JOIN vine_communities c ON c.id = p.community_id
        WHERE l.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (revinesExists) {
      actionSelects.push(`
        SELECT
          CONCAT('revine-', r.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'revine' AS action_type,
          'Revined a post' AS action_label,
          COALESCE(c.name, '') AS target_label,
          '' AS detail,
          r.created_at,
          r.post_id AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_revines r
        JOIN vine_users u ON u.id = r.user_id
        LEFT JOIN vine_posts p ON p.id = r.post_id
        LEFT JOIN vine_communities c ON c.id = p.community_id
        WHERE r.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (followsExists) {
      actionSelects.push(`
        SELECT
          CONCAT('follow-', f.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'follow' AS action_type,
          'Started following' AS action_label,
          COALESCE(target.display_name, target.username, '') AS target_label,
          '' AS detail,
          f.created_at,
          NULL AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          '' AS community_slug,
          COALESCE(target.username, '') AS target_username
        FROM vine_follows f
        JOIN vine_users u ON u.id = f.follower_id
        JOIN vine_users target ON target.id = f.following_id
        WHERE f.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (messagesExists) {
      actionSelects.push(`
        SELECT
          CONCAT('dm-', m.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'dm' AS action_type,
          'Sent a DM' AS action_label,
          COALESCE(target.display_name, target.username, '') AS target_label,
          '' AS detail,
          m.created_at,
          NULL AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          '' AS community_slug,
          COALESCE(target.username, '') AS target_username
        FROM vine_messages m
        JOIN vine_users u ON u.id = m.sender_id
        JOIN vine_conversations vc ON vc.id = m.conversation_id
        JOIN vine_users target
          ON target.id = CASE
            WHEN vc.user1_id = m.sender_id THEN vc.user2_id
            ELSE vc.user1_id
          END
        WHERE m.created_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (communityMembersExists) {
      actionSelects.push(`
        SELECT
          CONCAT('community-member-', m.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'community_join' AS action_type,
          'Joined a community' AS action_label,
          COALESCE(c.name, '') AS target_label,
          '' AS detail,
          m.joined_at AS created_at,
          NULL AS post_id,
          NULL AS comment_id,
          NULL AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_community_members m
        JOIN vine_users u ON u.id = m.user_id
        JOIN vine_communities c ON c.id = m.community_id
        WHERE m.joined_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    if (submissionsExists) {
      actionSelects.push(`
        SELECT
          CONCAT('submission-', s.id) AS event_key,
          u.id AS user_id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.role,
          'assignment_submit' AS action_type,
          'Submitted an assignment' AS action_label,
          COALESCE(a.title, '') AS target_label,
          '' AS detail,
          s.submitted_at AS created_at,
          NULL AS post_id,
          NULL AS comment_id,
          a.id AS assignment_id,
          COALESCE(c.slug, '') AS community_slug,
          '' AS target_username
        FROM vine_community_submissions s
        JOIN vine_users u ON u.id = s.user_id
        LEFT JOIN vine_community_assignments a ON a.id = s.assignment_id
        LEFT JOIN vine_communities c ON c.id = s.community_id
        WHERE s.submitted_at >= ?
          AND ${visibleActivityActorSql}
      `);
      actionParams.push(actionSince);
    }

    const sessionActionLimit = Math.max(160, safeActionLimit * 12);
    let allRecentActionRows = [];
    if (actionSelects.length) {
      const [rows] = await timedVineQuery(
        perfCtx,
        "guardian-activity.recent-actions",
        `
        SELECT *
        FROM (
          ${actionSelects.join("\nUNION ALL\n")}
        ) activity_feed
        ORDER BY created_at DESC
        LIMIT ?
        `,
        [...actionParams, sessionActionLimit]
      );
      allRecentActionRows = normalizeGuardianActivityRows(Array.isArray(rows) ? rows : []);
    }

    const nowMs = Date.now();
    const allRecentActions = allRecentActionRows.map((row) => ({
      ...row,
      is_online_now: Boolean(
        row.user_id &&
          recentLoginRows.some(
            (sessionRow) =>
              Number(sessionRow.user_id) === Number(row.user_id) &&
              !sessionRow.revoked_at &&
              nowMs - new Date(sessionRow.last_seen_at || 0).getTime() <= GUARDIAN_ACTIVITY_ONLINE_MS
          )
      ),
    }));
    const recentActions = allRecentActions.slice(0, safeActionLimit);

    const groupedLoginRows = new Map();
    for (const row of recentLoginRows) {
      const userId = Number(row.user_id || 0);
      if (!groupedLoginRows.has(userId)) groupedLoginRows.set(userId, []);
      groupedLoginRows.get(userId).push(row);
    }

    const recentLogins = recentLoginRows.map((row) => {
      const userId = Number(row.user_id || 0);
      const loginAtMs = new Date(row.login_at || 0).getTime();
      const lastSeenMs = new Date(row.last_seen_at || 0).getTime();
      const userSessions = groupedLoginRows.get(userId) || [];
      const currentSessionIndex = userSessions.findIndex((sessionRow) => Number(sessionRow.session_id) === Number(row.session_id));
      const newerSession = currentSessionIndex > 0 ? userSessions[currentSessionIndex - 1] : null;
      const windowEndMs = newerSession ? new Date(newerSession.login_at || 0).getTime() : Number.POSITIVE_INFINITY;
      const actionsDuringSession = allRecentActions.filter((activity) => {
        if (Number(activity.user_id) !== userId) return false;
        const actionMs = new Date(activity.created_at || 0).getTime();
        return Number.isFinite(actionMs) && actionMs >= loginAtMs && actionMs < windowEndMs;
      });
      const latestAction = actionsDuringSession[0] || null;
      const recentActionPreview = actionsDuringSession.slice(0, 3).map((activity) => ({
        event_key: activity.event_key,
        action_type: activity.action_type || "activity",
        action_label: activity.action_label || "Did something",
        target_label: activity.target_label || "",
        detail: activity.detail || "",
        created_at: activity.created_at || null,
        navigate_path: activity.navigate_path || buildGuardianActivityPath(activity),
      }));
      const isRevoked = Boolean(row.revoked_at);
      const isSessionActive =
        !isRevoked &&
        Number.isFinite(lastSeenMs) &&
        nowMs - lastSeenMs <= SESSION_IDLE_MS;
      const isOnlineNow =
        !isRevoked &&
        Number.isFinite(lastSeenMs) &&
        nowMs - lastSeenMs <= GUARDIAN_ACTIVITY_ONLINE_MS;

      return {
        session_id: Number(row.session_id || 0),
        user_id: userId,
        username: row.username || "",
        display_name: row.display_name || row.username || "",
        avatar_url: row.avatar_url || "",
        is_verified: Number(row.is_verified || 0),
        badge_type: row.badge_type || null,
        role: row.role || "user",
        login_at: row.login_at || null,
        last_seen_at: row.last_seen_at || null,
        revoked_at: row.revoked_at || null,
        device_label: summarizeGuardianDevice(row.device_info),
        ip_address: row.ip_address || "",
        session_state: isRevoked ? "ended" : isSessionActive ? "active" : "expired",
        is_online_now: isOnlineNow,
        actions_since_login: actionsDuringSession.length,
        recent_actions_preview: recentActionPreview,
        latest_action_label: latestAction?.action_label || "",
        latest_action_at: latestAction?.created_at || null,
        latest_target_label: latestAction?.target_label || "",
        latest_detail: latestAction?.detail || "",
        latest_action_type: latestAction?.action_type || "",
        navigate_path: latestAction?.navigate_path || `/vine/profile/${row.username}`,
      };
    });

    return {
      recent_logins: recentLogins,
      recent_actions: recentActions,
    };
  });
};

const VINE_PERF_LOGS_ENABLED = process.env.VINE_PERF_LOGS !== "0";
const VINE_PERF_CONSOLE_LOGS_ENABLED = process.env.VINE_PERF_CONSOLE_LOGS === "1";
const VINE_SLOW_ROUTE_MS = Math.max(50, Number(process.env.VINE_SLOW_ROUTE_MS || 700));
const VINE_SLOW_QUERY_MS = Math.max(25, Number(process.env.VINE_SLOW_QUERY_MS || 180));

const createVinePerfContext = (routeKey, meta = {}) => ({
  routeKey,
  meta,
  startedAt: Date.now(),
  queries: [],
});

const getPerfRowCount = (rows) => {
  if (Array.isArray(rows)) return rows.length;
  if (rows && typeof rows === "object") {
    if (Number.isFinite(Number(rows.affectedRows))) return Number(rows.affectedRows);
    if (Number.isFinite(Number(rows.insertId)) && Number(rows.insertId) > 0) return 1;
  }
  return 0;
};

const timedVineQuery = async (perfCtx, label, sql, params = []) => {
  const startedAt = Date.now();
  const result = await db.query(sql, params);
  const elapsedMs = Date.now() - startedAt;
  const rows = Array.isArray(result) ? result[0] : undefined;
  const rowCount = getPerfRowCount(rows);
  if (perfCtx && Array.isArray(perfCtx.queries)) {
    perfCtx.queries.push({ label, ms: elapsedMs, rows: rowCount });
  }
  if (VINE_PERF_LOGS_ENABLED && elapsedMs >= VINE_SLOW_QUERY_MS) {
    recordPerfQuery("vine", {
      route: perfCtx?.routeKey || "unknown",
      label,
      ms: elapsedMs,
      rows: rowCount,
    });
    if (VINE_PERF_CONSOLE_LOGS_ENABLED) {
      console.info(
        "[vine-perf][query]",
        JSON.stringify({
          route: perfCtx?.routeKey || "unknown",
          label,
          ms: elapsedMs,
          rows: rowCount,
        })
      );
    }
  }
  return result;
};

const finalizeVinePerfContext = (perfCtx, extra = {}) => {
  if (!VINE_PERF_LOGS_ENABLED || !perfCtx) return;
  const durationMs = Date.now() - perfCtx.startedAt;
  const totalQueryMs = perfCtx.queries.reduce((sum, query) => sum + Number(query.ms || 0), 0);
  const topQueries = [...perfCtx.queries]
    .sort((a, b) => Number(b.ms || 0) - Number(a.ms || 0))
    .slice(0, 3);
  const shouldLog =
    durationMs >= VINE_SLOW_ROUTE_MS ||
    topQueries.some((query) => Number(query.ms || 0) >= VINE_SLOW_QUERY_MS);
  if (!shouldLog) return;
  recordPerfRoute("vine", {
    route: perfCtx.routeKey,
    ms: durationMs,
    query_count: perfCtx.queries.length,
    query_ms: totalQueryMs,
    top_queries: topQueries,
    ...perfCtx.meta,
    ...extra,
  });
  if (VINE_PERF_CONSOLE_LOGS_ENABLED) {
    console.info(
      "[vine-perf][route]",
      JSON.stringify({
        route: perfCtx.routeKey,
        ms: durationMs,
        query_count: perfCtx.queries.length,
        query_ms: totalQueryMs,
        top_queries: topQueries,
        ...perfCtx.meta,
        ...extra,
      })
    );
  }
};

const runVinePerfRoute = async (routeKey, meta, work) => {
  const perfCtx = createVinePerfContext(routeKey, meta);
  try {
    return await work(perfCtx);
  } finally {
    finalizeVinePerfContext(perfCtx);
  }
};

const hasIndexNamed = async (dbName, tableName, indexName) => {
  const [rows] = await db.query(
    `
    SELECT 1
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?
    LIMIT 1
    `,
    [dbName, tableName, indexName]
  );
  return rows.length > 0;
};

const hasIndexWithColumns = async (dbName, tableName, columns = []) => {
  const normalizedColumns = columns.map((col) => String(col).trim().toLowerCase());
  if (!normalizedColumns.length) return false;

  const [rows] = await db.query(
    `
    SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    ORDER BY INDEX_NAME, SEQ_IN_INDEX
    `,
    [dbName, tableName]
  );

  const grouped = new Map();
  for (const row of rows) {
    const indexName = String(row.INDEX_NAME || "");
    if (!grouped.has(indexName)) grouped.set(indexName, []);
    grouped.get(indexName).push(String(row.COLUMN_NAME || "").trim().toLowerCase());
  }

  for (const cols of grouped.values()) {
    if (cols.length !== normalizedColumns.length) continue;
    if (cols.every((col, idx) => col === normalizedColumns[idx])) {
      return true;
    }
  }

  return false;
};

const ensureIndexExists = async (dbName, tableName, indexName, columns = []) => {
  if (!dbName || !columns.length) return;
  if (!(await hasTable(dbName, tableName))) return;
  if (await hasIndexNamed(dbName, tableName, indexName)) return;
  if (await hasIndexWithColumns(dbName, tableName, columns)) return;
  await db.query(`CREATE INDEX ${indexName} ON ${tableName} (${columns.join(", ")})`);
};

const ensureUniqueIndexExists = async (dbName, tableName, indexName, columns = []) => {
  if (!dbName || !columns.length) return;
  if (!(await hasTable(dbName, tableName))) return;
  if (await hasIndexNamed(dbName, tableName, indexName)) return;
  await db.query(`CREATE UNIQUE INDEX ${indexName} ON ${tableName} (${columns.join(", ")})`);
};

const getTableIndexes = async (dbName, tableName) => {
  if (!dbName) return [];
  const [rows] = await db.query(
    `
    SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    ORDER BY INDEX_NAME, SEQ_IN_INDEX
    `,
    [dbName, tableName]
  );

  const grouped = new Map();
  for (const row of rows) {
    const indexName = String(row.INDEX_NAME || "").trim();
    if (!indexName) continue;
    if (!grouped.has(indexName)) {
      grouped.set(indexName, {
        name: indexName,
        nonUnique: Number(row.NON_UNIQUE) === 1,
        columns: [],
      });
    }
    grouped.get(indexName).columns.push(String(row.COLUMN_NAME || "").trim().toLowerCase());
  }

  return Array.from(grouped.values());
};

const hasUniqueIndexWithExactColumns = async (dbName, tableName, columns = []) => {
  const normalizedColumns = columns.map((col) => String(col).trim().toLowerCase()).sort();
  if (!normalizedColumns.length) return false;

  const indexes = await getTableIndexes(dbName, tableName);
  return indexes.some((index) => {
    if (index.name === "PRIMARY" || index.nonUnique) return false;
    if (index.columns.length !== normalizedColumns.length) return false;
    const currentColumns = [...index.columns].sort();
    return currentColumns.every((column, idx) => column === normalizedColumns[idx]);
  });
};

const ensureScopedCommunityMembershipIndex = async (dbName, tableName, indexName) => {
  if (!dbName) return;
  if (!(await hasTable(dbName, tableName))) return;

  const expectedColumns = ["community_id", "user_id"];
  const indexes = await getTableIndexes(dbName, tableName);

  // March-era community caps could leave a unique index on user_id alone, which blocks
  // learners from joining multiple groups. Keep only the scoped community+user uniqueness.
  for (const index of indexes) {
    if (index.name === "PRIMARY" || index.nonUnique) continue;
    const touchesMembershipScope =
      index.columns.includes("user_id") || index.columns.includes("community_id");
    if (!touchesMembershipScope) continue;

    const sameColumns =
      index.columns.length === expectedColumns.length &&
      [...index.columns].sort().every((column, idx) => column === [...expectedColumns].sort()[idx]);
    if (sameColumns) continue;

    await db.query(`ALTER TABLE ${tableName} DROP INDEX ${index.name}`);
  }

  if (!(await hasUniqueIndexWithExactColumns(dbName, tableName, expectedColumns))) {
    await db.query(`CREATE UNIQUE INDEX ${indexName} ON ${tableName} (${expectedColumns.join(", ")})`);
  }
};

const logCommunityMembershipConflict = async ({
  routeKey,
  tableName,
  communityId,
  userId,
  requestId = null,
  err,
}) => {
  try {
    const dbName = await getDbName();
    const indexes = dbName ? await getTableIndexes(dbName, tableName) : [];
    const suspiciousIndexes = indexes.filter((index) => {
      if (index.name === "PRIMARY" || index.nonUnique) return false;
      if (!index.columns.includes("user_id")) return false;
      return !(index.columns.length === 2 && index.columns.includes("community_id"));
    });

    const [membershipRows] = await db.query(
      `
      SELECT community_id, role, joined_at
      FROM vine_community_members
      WHERE user_id = ?
      ORDER BY joined_at DESC, community_id DESC
      LIMIT 20
      `,
      [userId]
    ).catch(() => [[]]);

    const [targetMembershipRows] = await db.query(
      `
      SELECT community_id, role, joined_at
      FROM vine_community_members
      WHERE community_id = ? AND user_id = ?
      LIMIT 1
      `,
      [communityId, userId]
    ).catch(() => [[]]);

    const [requestRows] = await db.query(
      `
      SELECT id, community_id, status, created_at
      FROM vine_community_join_requests
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 20
      `,
      [userId]
    ).catch(() => [[]]);

    console.error(
      "[community-membership-debug]",
      JSON.stringify(
        {
          routeKey,
          tableName,
          communityId,
          userId,
          requestId,
          errorCode: err?.code || null,
          errno: err?.errno || null,
          sqlMessage: err?.sqlMessage || err?.message || null,
          suspiciousIndexes: suspiciousIndexes.map((index) => ({
            name: index.name,
            columns: index.columns,
          })),
          targetMembership: targetMembershipRows[0] || null,
          activeMemberships: membershipRows,
          activeJoinRequests: requestRows,
        },
        null,
        2
      )
    );
  } catch (debugErr) {
    console.error("[community-membership-debug] Failed to capture conflict details:", debugErr);
  }
};

let vinePerformanceSchemaReady = false;
let vinePerformanceSchemaPromise = null;

const ensureVinePerformanceSchema = async () => {
  if (vinePerformanceSchemaReady) return;
  if (vinePerformanceSchemaPromise) return vinePerformanceSchemaPromise;

  vinePerformanceSchemaPromise = (async () => {
    const dbName = await getDbName();
    if (!dbName) return;
    await ensureVinePostSourceSchema();
    await ensureVineRevineQuoteSchema();

    await db.query(`
      CREATE TABLE IF NOT EXISTS vine_notification_views (
        user_id INT NOT NULL PRIMARY KEY,
        last_seen_notification_id INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    const indexes = [
      ["vine_posts", "idx_vine_posts_created_id", ["created_at", "id"]],
      ["vine_posts", "idx_vine_posts_user_created", ["user_id", "created_at"]],
      ["vine_posts", "idx_vine_posts_community_created", ["community_id", "created_at"]],
      ["vine_posts", "idx_vine_posts_topic_created", ["topic_tag", "created_at"]],
      ["vine_revines", "idx_vine_revines_created_id", ["created_at", "id"]],
      ["vine_revines", "idx_vine_revines_user_created", ["user_id", "created_at"]],
      ["vine_revines", "idx_vine_revines_user_post", ["user_id", "post_id"]],
      ["vine_revines", "idx_vine_revines_post_user", ["post_id", "user_id"]],
      ["vine_comments", "idx_vine_comments_post_created", ["post_id", "created_at"]],
      ["vine_comments", "idx_vine_comments_parent_created", ["parent_comment_id", "created_at"]],
      ["vine_comments", "idx_vine_comments_user_created", ["user_id", "created_at"]],
      ["vine_likes", "idx_vine_likes_post_user", ["post_id", "user_id"]],
      ["vine_likes", "idx_vine_likes_user_post", ["user_id", "post_id"]],
      ["vine_likes", "idx_vine_likes_post_created", ["post_id", "created_at"]],
      ["vine_comment_likes", "idx_vine_comment_likes_comment_user", ["comment_id", "user_id"]],
      ["vine_comment_likes", "idx_vine_comment_likes_user_comment", ["user_id", "comment_id"]],
      ["vine_bookmarks", "idx_vine_bookmarks_user_post", ["user_id", "post_id"]],
      ["vine_bookmarks", "idx_vine_bookmarks_post_user", ["post_id", "user_id"]],
      ["vine_follows", "idx_vine_follows_follower_following", ["follower_id", "following_id"]],
      ["vine_follows", "idx_vine_follows_following_follower", ["following_id", "follower_id"]],
      ["vine_follow_requests", "idx_vine_follow_requests_requester_target_status", ["requester_id", "target_id", "status"]],
      ["vine_follow_requests", "idx_vine_follow_requests_target_status_created", ["target_id", "status", "created_at"]],
      ["vine_notifications", "idx_vine_notifications_user_read_created", ["user_id", "is_read", "created_at"]],
      ["vine_notifications", "idx_vine_notifications_user_id", ["user_id", "id"]],
      ["vine_notifications", "idx_vine_notifications_user_created", ["user_id", "created_at"]],
      ["vine_notifications", "idx_vine_notifications_actor", ["actor_id"]],
      ["vine_statuses", "idx_vine_statuses_user_expires_created", ["user_id", "expires_at", "created_at"]],
      ["vine_statuses", "idx_vine_statuses_expires_created", ["expires_at", "created_at"]],
      ["vine_blocks", "idx_vine_blocks_blocker_blocked", ["blocker_id", "blocked_id"]],
      ["vine_blocks", "idx_vine_blocks_blocked_blocker", ["blocked_id", "blocker_id"]],
      ["vine_mutes", "idx_vine_mutes_muter_muted", ["muter_id", "muted_id"]],
      ["vine_community_members", "idx_vine_community_members_community_user", ["community_id", "user_id"]],
      ["vine_community_members", "idx_vine_community_members_user_community", ["user_id", "community_id"]],
      ["vine_community_join_requests", "idx_vine_comm_join_req_comm_status_created", ["community_id", "status", "created_at"]],
      ["vine_community_join_requests", "idx_vine_comm_join_req_user_comm", ["user_id", "community_id"]],
    ];

    for (const [tableName, indexName, columns] of indexes) {
      try {
        await ensureIndexExists(dbName, tableName, indexName, columns);
      } catch (err) {
        console.warn(`Index ensure skipped for ${tableName}.${indexName}:`, err?.message || err);
      }
    }

    vinePerformanceSchemaReady = true;
  })().finally(() => {
    vinePerformanceSchemaPromise = null;
  });

  return vinePerformanceSchemaPromise;
};

let vineRevineQuoteSchemaReady = false;
const ensureVineRevineQuoteSchema = async () => {
  if (vineRevineQuoteSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  await ensureColumnExists(dbName, "vine_revines", "quote_content", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_revines", "quote_updated_at", "DATETIME NULL");
  vineRevineQuoteSchemaReady = true;
};

let vineRequestDedupSchemaReady = false;
const ensureVineRequestDedupSchema = async () => {
  if (vineRequestDedupSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  if (await hasTable(dbName, "vine_posts")) {
    if (!(await hasColumn(dbName, "vine_posts", "client_request_id"))) {
      await db.query("ALTER TABLE vine_posts ADD COLUMN client_request_id VARCHAR(80) NULL");
    }
    await ensureUniqueIndexExists(
      dbName,
      "vine_posts",
      "uniq_vine_posts_user_request",
      ["user_id", "client_request_id"]
    );
  }
  vineRequestDedupSchemaReady = true;
};

let vinePostSourceSchemaReady = false;
let vinePostSourceBackfillReady = false;
let vinePostSourceBackfillPromise = null;
const VINE_POST_SOURCE_BACKFILL_DAYS = 90;
const VINE_POST_SOURCE_BACKFILL_POST_LIMIT = 1000;
const VINE_POST_SOURCE_SESSION_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const VINE_POST_SOURCE_ACTIVE_PADDING_MS = 15 * 60 * 1000;
const VINE_POST_SOURCE_NEAREST_WINDOW_MS = 24 * 60 * 60 * 1000;

const parseVineTimestampMs = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return 0;
  const parsed = new Date(raw.includes("T") ? raw : raw.replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
};

const pickBestVinePostSourceLabel = (postRow, sessionRows = []) => {
  const postMs = parseVineTimestampMs(postRow?.created_at);
  if (!postMs) return null;

  let activeMatch = null;
  let nearestMatch = null;

  for (const sessionRow of sessionRows || []) {
    const label = summarizeVinePostSource(sessionRow?.device_info);
    if (!label) continue;

    const startMs = parseVineTimestampMs(sessionRow?.created_at);
    const seenMs = parseVineTimestampMs(
      sessionRow?.revoked_at || sessionRow?.last_seen_at || sessionRow?.created_at
    );
    const endMs = Math.max(startMs, seenMs);
    if (!startMs || !endMs) continue;

    if (
      postMs >= startMs - VINE_POST_SOURCE_ACTIVE_PADDING_MS &&
      postMs <= endMs + VINE_POST_SOURCE_ACTIVE_PADDING_MS
    ) {
      if (
        !activeMatch ||
        startMs > activeMatch.startMs ||
        (startMs === activeMatch.startMs && endMs > activeMatch.endMs)
      ) {
        activeMatch = { label, startMs, endMs };
      }
      continue;
    }

    const distanceMs = Math.min(Math.abs(postMs - startMs), Math.abs(postMs - endMs));
    if (distanceMs > VINE_POST_SOURCE_NEAREST_WINDOW_MS) continue;
    if (
      !nearestMatch ||
      distanceMs < nearestMatch.distanceMs ||
      (distanceMs === nearestMatch.distanceMs && startMs > nearestMatch.startMs)
    ) {
      nearestMatch = { label, startMs, endMs, distanceMs };
    }
  }

  return activeMatch?.label || nearestMatch?.label || null;
};

const ensureVinePostSourceBackfill = async () => {
  if (vinePostSourceBackfillReady) return;
  if (vinePostSourceBackfillPromise) return vinePostSourceBackfillPromise;

  vinePostSourceBackfillPromise = (async () => {
    const dbName = await getDbName();
    if (!dbName) return;
    await ensureAdvancedSettingsSchema();

    if (!(await hasTable(dbName, "vine_posts")) || !(await hasTable(dbName, "vine_user_sessions"))) {
      return;
    }

    await ensureIndexExists(
      dbName,
      "vine_user_sessions",
      "idx_vine_user_sessions_user_created",
      ["user_id", "created_at"]
    );
    await ensureIndexExists(
      dbName,
      "vine_user_sessions",
      "idx_vine_user_sessions_user_last_seen",
      ["user_id", "last_seen_at"]
    );

    const postsSince = new Date(Date.now() - VINE_POST_SOURCE_BACKFILL_DAYS * 24 * 60 * 60 * 1000);
    const sessionsSince = new Date(postsSince.getTime() - VINE_POST_SOURCE_SESSION_LOOKBACK_MS);

    const [postRows] = await db.query(
      `
      SELECT id, user_id, created_at
      FROM vine_posts
      WHERE post_source_label IS NULL
        AND created_at >= ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
      `,
      [postsSince, VINE_POST_SOURCE_BACKFILL_POST_LIMIT]
    );

    if (!Array.isArray(postRows) || !postRows.length) return;

    const userIds = [
      ...new Set(postRows.map((row) => Number(row.user_id || 0)).filter((id) => id > 0)),
    ];
    if (!userIds.length) return;

    const placeholders = userIds.map(() => "?").join(", ");
    const [sessionRows] = await db.query(
      `
      SELECT id, user_id, device_info, created_at, last_seen_at, revoked_at
      FROM vine_user_sessions
      WHERE user_id IN (${placeholders})
        AND COALESCE(device_info, '') <> ''
        AND last_seen_at >= ?
      ORDER BY user_id ASC, created_at DESC, id DESC
      `,
      [...userIds, sessionsSince]
    );

    if (!Array.isArray(sessionRows) || !sessionRows.length) return;

    const sessionsByUser = new Map();
    for (const row of sessionRows) {
      const userId = Number(row.user_id || 0);
      if (!userId) continue;
      if (!sessionsByUser.has(userId)) sessionsByUser.set(userId, []);
      sessionsByUser.get(userId).push(row);
    }

    const updates = [];
    for (const postRow of postRows) {
      const userId = Number(postRow.user_id || 0);
      if (!userId) continue;
      const label = pickBestVinePostSourceLabel(postRow, sessionsByUser.get(userId) || []);
      if (!label) continue;
      updates.push({ id: Number(postRow.id), label });
    }

    if (!updates.length) return;

    let updatedCount = 0;
    for (const update of updates) {
      const [result] = await db.query(
        `
        UPDATE vine_posts
        SET post_source_label = ?,
            post_source_origin = 'backfill',
            post_source_backfilled_at = NOW()
        WHERE id = ?
          AND post_source_label IS NULL
        `,
        [update.label, update.id]
      );
      updatedCount += Number(result?.affectedRows || 0);
    }

    if (updatedCount > 0) {
      clearVineReadCache();
      console.info(`[vine] backfilled post source labels for ${updatedCount} recent posts`);
    }
  })()
    .catch((err) => {
      console.error("Vine post source backfill error:", err?.message || err);
    })
    .finally(() => {
      vinePostSourceBackfillReady = true;
      vinePostSourceBackfillPromise = null;
    });

  return vinePostSourceBackfillPromise;
};

const ensureVinePostSourceSchema = async () => {
  if (vinePostSourceSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  await ensureColumnExists(dbName, "vine_posts", "post_source_label", "VARCHAR(80) NULL");
  await ensureColumnExists(dbName, "vine_posts", "post_source_origin", "VARCHAR(24) NULL");
  await ensureColumnExists(dbName, "vine_posts", "post_source_backfilled_at", "DATETIME NULL");
  vinePostSourceSchemaReady = true;
  await ensureVinePostSourceBackfill();
};

const buildPostIdPlaceholders = (rows = []) => {
  const postIds = [...new Set((rows || []).map((row) => Number(row?.id)).filter((id) => id > 0))];
  if (!postIds.length) {
    return { postIds: [], placeholders: "" };
  }
  return {
    postIds,
    placeholders: postIds.map(() => "?").join(", "),
  };
};

const buildCountMap = (rows = []) => {
  const map = new Map();
  for (const row of rows || []) {
    map.set(Number(row.post_id), Number(row.total || 0));
  }
  return map;
};

const enrichVinePostRows = async (rows, viewerId, perfCtx = null) => {
  const inputRows = Array.isArray(rows) ? rows.filter(Boolean) : [];
  if (!inputRows.length) return [];

  await ensurePollSchema();

  const safeViewerId = Number(viewerId || 0);
  const { postIds, placeholders } = buildPostIdPlaceholders(inputRows);
  if (!postIds.length) {
    return inputRows;
  }

  const uniqueCommunityIds = [
    ...new Set(
      inputRows
        .map((row) => Number(row?.community_id || 0))
        .filter((communityId) => communityId > 0)
    ),
  ];
  const communityPlaceholders = uniqueCommunityIds.map(() => "?").join(", ");

  const [
    [likeCountRows],
    [commentCountRows],
    [revineCountRows],
    [pollRows],
    [likedRows],
    [revinedRows],
    [bookmarkRows],
    [communityRows],
  ] = await Promise.all([
    timedVineQuery(
      perfCtx,
      "post-metrics.likes",
      `SELECT post_id, COUNT(*) AS total FROM vine_likes WHERE post_id IN (${placeholders}) GROUP BY post_id`,
      postIds
    ),
    timedVineQuery(
      perfCtx,
      "post-metrics.comments",
      `SELECT post_id, COUNT(*) AS total FROM vine_comments WHERE post_id IN (${placeholders}) GROUP BY post_id`,
      postIds
    ),
    timedVineQuery(
      perfCtx,
      "post-metrics.revines",
      `SELECT post_id, COUNT(*) AS total FROM vine_revines WHERE post_id IN (${placeholders}) GROUP BY post_id`,
      postIds
    ),
    timedVineQuery(
      perfCtx,
      "post-metrics.polls",
      `SELECT post_id FROM vine_polls WHERE post_id IN (${placeholders})`,
      postIds
    ),
    safeViewerId
      ? timedVineQuery(
          perfCtx,
          "post-metrics.viewer-likes",
          `
          SELECT
            post_id,
            COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction
          FROM vine_likes
          WHERE user_id = ? AND post_id IN (${placeholders})
          `,
          [safeViewerId, ...postIds]
        )
      : Promise.resolve([[]]),
    safeViewerId
      ? timedVineQuery(
          perfCtx,
          "post-metrics.viewer-revines",
          `SELECT post_id FROM vine_revines WHERE user_id = ? AND post_id IN (${placeholders})`,
          [safeViewerId, ...postIds]
        )
      : Promise.resolve([[]]),
    safeViewerId
      ? timedVineQuery(
          perfCtx,
          "post-metrics.viewer-bookmarks",
          `SELECT post_id FROM vine_bookmarks WHERE user_id = ? AND post_id IN (${placeholders})`,
          [safeViewerId, ...postIds]
        )
      : Promise.resolve([[]]),
    safeViewerId && uniqueCommunityIds.length
      ? timedVineQuery(
          perfCtx,
          "post-metrics.viewer-communities",
          `
          SELECT community_id
          FROM vine_community_members
          WHERE user_id = ? AND community_id IN (${communityPlaceholders})
          `,
          [safeViewerId, ...uniqueCommunityIds]
        )
      : Promise.resolve([[]]),
  ]);

  const likeCountMap = buildCountMap(likeCountRows);
  const commentCountMap = buildCountMap(commentCountRows);
  const revineCountMap = buildCountMap(revineCountRows);
  const pollPostIds = new Set((pollRows || []).map((row) => Number(row.post_id)));
  const viewerReactionMap = new Map(
    (likedRows || []).map((row) => [Number(row.post_id), normalizePostReaction(row.reaction)])
  );
  const viewerRevinedPostIds = new Set((revinedRows || []).map((row) => Number(row.post_id)));
  const viewerBookmarkedPostIds = new Set((bookmarkRows || []).map((row) => Number(row.post_id)));
  const viewerCommunityIds = new Set((communityRows || []).map((row) => Number(row.community_id)));

  return inputRows.map((row) => {
    const postId = Number(row.id);
    const communityId = Number(row.community_id || 0);
    const viewerReaction = viewerReactionMap.get(postId) || null;
    return {
      ...row,
      likes: likeCountMap.get(postId) || 0,
      comments: commentCountMap.get(postId) || 0,
      revines: revineCountMap.get(postId) || 0,
      user_liked: viewerReaction ? 1 : 0,
      user_revined: viewerRevinedPostIds.has(postId) ? 1 : 0,
      user_bookmarked: viewerBookmarkedPostIds.has(postId) ? 1 : 0,
      viewer_reaction: viewerReaction,
      has_poll: pollPostIds.has(postId) ? 1 : 0,
      viewer_community_member: communityId > 0 ? (viewerCommunityIds.has(communityId) ? 1 : 0) : 1,
    };
  });
};

const getVinePostRowById = async (postId, viewerId, perfCtx = null) => {
  await ensureVinePostSourceSchema();
  const [rows] = await timedVineQuery(
    perfCtx,
    "post.row-by-id",
    `
    SELECT
      CONCAT('post-', p.id) AS feed_id,
      p.id,
      p.user_id,
      p.community_id,
      p.topic_tag,
      p.is_community_pinned,
      c.name AS community_name,
      c.slug AS community_slug,
      p.content,
      p.image_url,
      p.link_preview,
      p.post_source_label,
      p.created_at,
      p.created_at AS sort_time,
      u.username,
      u.display_name,
      u.avatar_url,
      u.is_verified,
      u.is_private,
      u.badge_type,
      u.hide_like_counts,
      NULL AS revined_by,
      NULL AS reviner_username
    FROM vine_posts p
    JOIN vine_users u ON p.user_id = u.id
    LEFT JOIN vine_communities c ON c.id = p.community_id
    WHERE p.id = ?
    LIMIT 1
    `,
    [postId]
  );
  if (!rows[0]) return null;
  const [enriched] = await enrichVinePostRows(rows, viewerId);
  return enriched || null;
};

const FEED_PAGE_SIZE = 40;
const FEED_FOLLOWED_CANDIDATE_LIMIT = 120;
const FEED_PUBLIC_CANDIDATE_LIMIT = 140;
const FEED_REVINE_CANDIDATE_LIMIT = 120;
const FEED_NEWS_CANDIDATE_LIMIT = 160;
const FEED_ARCADE_CANDIDATE_LIMIT = 40;
const TRENDING_POST_CANDIDATE_LIMIT = 160;

const parseFeedCursor = (query = {}) => {
  const rawTime = String(query.cursor_time || "").trim();
  const rawFeedId = String(query.cursor_feed_id || "").trim();
  if (!rawTime || !rawFeedId) {
    return { time: null, feedId: "", kind: null, sourceId: 0 };
  }
  const parsed = new Date(rawTime);
  if (Number.isNaN(parsed.getTime())) {
    return { time: null, feedId: "", kind: null, sourceId: 0 };
  }
  const kind = rawFeedId.startsWith("revine-")
    ? "revine"
    : rawFeedId.startsWith("post-")
      ? "post"
      : null;
  const sourceId = Number(rawFeedId.split("-")[1] || 0);
  return {
    time: parsed,
    feedId: rawFeedId,
    kind,
    sourceId: Number.isFinite(sourceId) ? sourceId : 0,
  };
};

const buildSourceCursorClause = (alias, sourceKind, cursor) => {
  if (!cursor?.time) return { sql: "", params: [] };
  const mysqlTime = cursor.time.toISOString().slice(0, 19).replace("T", " ");
  if (cursor.kind === sourceKind && cursor.sourceId > 0) {
    return {
      sql: ` AND (${alias}.created_at < ? OR (${alias}.created_at = ? AND ${alias}.id < ?))`,
      params: [mysqlTime, mysqlTime, cursor.sourceId],
    };
  }
  return {
    sql: ` AND ${alias}.created_at <= ?`,
    params: [mysqlTime],
  };
};

const isNewsUserRow = (row = {}) => {
  const username = String(row?.username || "").trim().toLowerCase();
  const displayName = String(row?.display_name || "").trim().toLowerCase();
  const badgeType = String(row?.badge_type || "").trim().toLowerCase();
  return (
    username === "vine_news" ||
    username === "vine news" ||
    displayName === "vine news" ||
    badgeType === "news"
  );
};

const isArcadeUserRow = (row = {}) => {
  const username = String(row?.username || "").trim().toLowerCase();
  const displayName = String(row?.display_name || "").trim().toLowerCase();
  const badgeType = String(row?.badge_type || "").trim().toLowerCase();
  return (
    username === "vine_arcade" ||
    username === "vine arcade" ||
    displayName === "vine arcade" ||
    badgeType === "arcade"
  );
};

const buildFeedCursorToken = (item = {}) => ({
  time: item?.sort_time ? new Date(item.sort_time).toISOString() : "",
  feedId: String(item?.feed_id || ""),
});

const compareFeedCandidatesDesc = (a, b) => {
  const aTime = new Date(a?.sort_time || 0).getTime();
  const bTime = new Date(b?.sort_time || 0).getTime();
  if (aTime !== bTime) return bTime - aTime;
  return String(b?.feed_id || "").localeCompare(String(a?.feed_id || ""));
};

const isCandidateBeforeCursor = (item, cursor) => {
  if (!cursor?.time || !cursor?.feedId) return true;
  const itemTime = new Date(item?.sort_time || 0).getTime();
  const cursorTime = cursor.time.getTime();
  if (itemTime !== cursorTime) return itemTime < cursorTime;
  return String(item?.feed_id || "") < String(cursor.feedId);
};

const loadViewerFeedState = async (viewerId, perfCtx = null) => {
  const safeViewerId = Number(viewerId || 0);
  if (!safeViewerId) {
    return {
      followedIds: new Set(),
      blockedIds: new Set(),
      mutedIds: new Set(),
    };
  }

  const [[followRows], [blockRows], [muteRows]] = await Promise.all([
    timedVineQuery(
      perfCtx,
      "feed.viewer-follows",
      "SELECT following_id FROM vine_follows WHERE follower_id = ?",
      [safeViewerId]
    ),
    timedVineQuery(
      perfCtx,
      "feed.viewer-blocks",
      `
      SELECT blocker_id, blocked_id
      FROM vine_blocks
      WHERE blocker_id = ? OR blocked_id = ?
      `,
      [safeViewerId, safeViewerId]
    ),
    timedVineQuery(
      perfCtx,
      "feed.viewer-mutes",
      "SELECT muted_id FROM vine_mutes WHERE muter_id = ?",
      [safeViewerId]
    ),
  ]);

  const followedIds = new Set((followRows || []).map((row) => Number(row.following_id)).filter(Boolean));
  const blockedIds = new Set();
  for (const row of blockRows || []) {
    const blockerId = Number(row.blocker_id || 0);
    const blockedId = Number(row.blocked_id || 0);
    if (blockerId === safeViewerId && blockedId > 0) blockedIds.add(blockedId);
    if (blockedId === safeViewerId && blockerId > 0) blockedIds.add(blockerId);
  }
  const mutedIds = new Set((muteRows || []).map((row) => Number(row.muted_id)).filter(Boolean));

  return { followedIds, blockedIds, mutedIds };
};

const getFeedPageData = async ({ viewerId, feedTag = "", feedTab = "for-you", cursor }, perfCtx = null) => {
  await ensureVinePerformanceSchema();
  const safeViewerId = Number(viewerId || 0);
  const normalizedTag = String(feedTag || "").trim().toLowerCase();
  const viewerState = await loadViewerFeedState(safeViewerId, perfCtx);
  const followTargets = safeViewerId
    ? [safeViewerId, ...viewerState.followedIds].filter((value, idx, arr) => value > 0 && arr.indexOf(value) === idx)
    : [];

  const followedCursor = buildSourceCursorClause("p", "post", cursor);
  const publicCursor = buildSourceCursorClause("p", "post", cursor);
  const revineCursor = buildSourceCursorClause("r", "revine", cursor);

  const sourceQueries = [];

  if (feedTab !== "news" && followTargets.length) {
    const placeholders = followTargets.map(() => "?").join(", ");
    sourceQueries.push(
      timedVineQuery(
        perfCtx,
        "feed.source.followed-posts",
        `
        SELECT
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.created_at
        FROM vine_posts p
        WHERE p.user_id IN (${placeholders})
          ${followedCursor.sql}
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT ?
        `,
        [...followTargets, ...followedCursor.params, FEED_FOLLOWED_CANDIDATE_LIMIT]
      )
    );
  } else {
    sourceQueries.push(Promise.resolve([[]]));
  }

  if (feedTab === "news") {
    sourceQueries.push(
      timedVineQuery(
        perfCtx,
        "feed.source.news-posts",
        `
        SELECT
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.created_at
        FROM vine_posts p
        WHERE 1 = 1
          ${publicCursor.sql}
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT ?
        `,
        [...publicCursor.params, FEED_NEWS_CANDIDATE_LIMIT]
      )
    );
  } else {
    sourceQueries.push(Promise.resolve([[]]));
  }

  if (feedTab !== "news" && followTargets.length) {
    const placeholders = followTargets.map(() => "?").join(", ");
    sourceQueries.push(
      timedVineQuery(
        perfCtx,
        "feed.source.followed-revines",
        `
        SELECT
          r.id,
          r.post_id,
          r.user_id,
          r.created_at,
          r.quote_content
        FROM vine_revines r
        WHERE r.user_id IN (${placeholders})
          ${revineCursor.sql}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ?
        `,
        [...followTargets, ...revineCursor.params, FEED_REVINE_CANDIDATE_LIMIT]
      )
    );
  } else {
    sourceQueries.push(Promise.resolve([[]]));
  }

  // Official Vine Arcade posts are public discovery content. They are added
  // to every normal feed even when the viewer does not follow the bot, while
  // personal blocks and mutes still apply below.
  if (feedTab !== "news") {
    sourceQueries.push(
      timedVineQuery(
        perfCtx,
        "feed.source.arcade-posts",
        `
        SELECT
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.created_at
        FROM vine_posts p
        JOIN vine_users u ON u.id = p.user_id
        WHERE (
          LOWER(COALESCE(u.username, '')) IN ('vine_arcade', 'vine arcade')
          OR LOWER(COALESCE(u.display_name, '')) = 'vine arcade'
          OR LOWER(COALESCE(u.badge_type, '')) = 'arcade'
        )
          ${publicCursor.sql}
        ORDER BY p.created_at DESC, p.id DESC
        LIMIT ?
        `,
        [...publicCursor.params, FEED_ARCADE_CANDIDATE_LIMIT]
      )
    );
  } else {
    sourceQueries.push(Promise.resolve([[]]));
  }

  const [
    [followedRows],
    [recentPostRows],
    [revineRows],
    [arcadeRows],
  ] = await Promise.all(sourceQueries);

  const revinePostIds = [...new Set((revineRows || []).map((row) => Number(row.post_id || 0)).filter(Boolean))];
  let revinePostMetaRows = [];
  if (revinePostIds.length) {
    const placeholders = revinePostIds.map(() => "?").join(", ");
    [revinePostMetaRows] = await timedVineQuery(
      perfCtx,
      "feed.source.revine-post-meta",
      `
      SELECT
        p.id,
        p.user_id,
        p.community_id,
        p.topic_tag,
        p.content
      FROM vine_posts p
      WHERE p.id IN (${placeholders})
      `,
      revinePostIds
    );
  }

  const revinePostMap = new Map(
    (revinePostMetaRows || []).map((row) => [Number(row.id), row])
  );

  const userIds = new Set();
  for (const row of followedRows || []) userIds.add(Number(row.user_id || 0));
  for (const row of recentPostRows || []) userIds.add(Number(row.user_id || 0));
  for (const row of arcadeRows || []) userIds.add(Number(row.user_id || 0));
  for (const row of revineRows || []) {
    const revineRow = revinePostMap.get(Number(row.post_id || 0));
    userIds.add(Number(revineRow?.user_id || 0));
    userIds.add(Number(row.user_id || 0));
  }

  let userRows = [];
  const normalizedUserIds = [...userIds].filter(Boolean);
  if (normalizedUserIds.length) {
    const placeholders = normalizedUserIds.map(() => "?").join(", ");
    [userRows] = await timedVineQuery(
      perfCtx,
      "feed.source.users",
      `
      SELECT
        id,
        username,
        display_name,
        is_private,
        badge_type
      FROM vine_users
      WHERE id IN (${placeholders})
      `,
      normalizedUserIds
    );
  }

  const userMap = new Map((userRows || []).map((row) => [Number(row.id), row]));
  const postCandidateMap = new Map();

  const matchesTag = (row) => {
    if (!normalizedTag) return true;
    const topicTag = String(row?.topic_tag || "").trim().toLowerCase();
    if (topicTag === normalizedTag) return true;
    const content = String(row?.content || "").toLowerCase();
    return content.includes(`#${normalizedTag}`);
  };

  const isAuthorVisible = (authorId, authorRow) => {
    const safeAuthorId = Number(authorId || 0);
    if (!safeAuthorId || !authorRow) return false;
    if (viewerState.blockedIds.has(safeAuthorId) || viewerState.mutedIds.has(safeAuthorId)) return false;
    if (feedTab === "news") return isNewsUserRow(authorRow) || isArcadeUserRow(authorRow);
    if (isNewsUserRow(authorRow)) return false;
    if (isArcadeUserRow(authorRow)) return true;
    if (!safeViewerId) return Number(authorRow.is_private || 0) === 0;
    if (safeAuthorId === safeViewerId) return true;
    if (viewerState.followedIds.has(safeAuthorId)) return true;
    return Number(authorRow.is_private || 0) === 0;
  };

  for (const row of followedRows || []) {
    const postId = Number(row.id || 0);
    if (!postId || postCandidateMap.has(postId)) continue;
    const authorRow = userMap.get(Number(row.user_id || 0));
    if (!isAuthorVisible(row.user_id, authorRow)) continue;
    if (!matchesTag(row)) continue;
    const candidate = {
      kind: "post",
      feed_id: `post-${postId}`,
      source_id: postId,
      id: postId,
      post_id: postId,
      post_user_id: Number(row.user_id || 0),
      revined_by: null,
      sort_time: row.created_at,
    };
    if (!isCandidateBeforeCursor(candidate, cursor)) continue;
    postCandidateMap.set(postId, candidate);
  }

  for (const row of recentPostRows || []) {
    const postId = Number(row.id || 0);
    if (!postId || postCandidateMap.has(postId)) continue;
    const authorRow = userMap.get(Number(row.user_id || 0));
    if (!isAuthorVisible(row.user_id, authorRow)) continue;
    if (!matchesTag(row)) continue;
    const candidate = {
      kind: "post",
      feed_id: `post-${postId}`,
      source_id: postId,
      id: postId,
      post_id: postId,
      post_user_id: Number(row.user_id || 0),
      revined_by: null,
      sort_time: row.created_at,
    };
    if (!isCandidateBeforeCursor(candidate, cursor)) continue;
    postCandidateMap.set(postId, candidate);
  }

  for (const row of arcadeRows || []) {
    const postId = Number(row.id || 0);
    if (!postId || postCandidateMap.has(postId)) continue;
    const authorRow = userMap.get(Number(row.user_id || 0));
    if (!isAuthorVisible(row.user_id, authorRow)) continue;
    if (!matchesTag(row)) continue;
    const candidate = {
      kind: "post",
      feed_id: `post-${postId}`,
      source_id: postId,
      id: postId,
      post_id: postId,
      post_user_id: Number(row.user_id || 0),
      revined_by: null,
      sort_time: row.created_at,
    };
    if (!isCandidateBeforeCursor(candidate, cursor)) continue;
    postCandidateMap.set(postId, candidate);
  }

  const feedCandidates = [...postCandidateMap.values()];

  for (const row of revineRows || []) {
    const sourceId = Number(row.id || 0);
    const postRow = revinePostMap.get(Number(row.post_id || 0));
    if (!sourceId || !postRow) continue;
    const authorRow = userMap.get(Number(postRow.user_id || 0));
    // A revine is authored by the reviner in followers' feeds. Do not let
    // the original author's News badge suppress a follower's share.
    const revinerRow = userMap.get(Number(row.user_id || 0));
    if (feedTab === "news" ? !isAuthorVisible(postRow.user_id, authorRow) : !isAuthorVisible(row.user_id, revinerRow)) continue;
    if (!matchesTag(postRow)) continue;
    const candidate = {
      kind: "revine",
      feed_id: `revine-${sourceId}`,
      source_id: sourceId,
      id: Number(postRow.id || 0),
      post_id: Number(postRow.id || 0),
      post_user_id: Number(postRow.user_id || 0),
      revined_by: Number(row.user_id || 0),
      revine_note: row.quote_content || null,
      sort_time: row.created_at,
    };
    if (!isCandidateBeforeCursor(candidate, cursor)) continue;
    feedCandidates.push(candidate);
  }

  feedCandidates.sort(compareFeedCandidatesDesc);
  const finalCandidates = feedCandidates.slice(0, FEED_PAGE_SIZE);
  const nextCursor = finalCandidates.length === FEED_PAGE_SIZE
    ? buildFeedCursorToken(finalCandidates[finalCandidates.length - 1])
    : null;

  if (!finalCandidates.length) {
    return { items: [], nextCursor: null };
  }

  const postIds = [...new Set(finalCandidates.map((row) => Number(row.post_id || row.id || 0)).filter(Boolean))];
  const postPlaceholders = postIds.map(() => "?").join(", ");
  const [hydratedRows] = await timedVineQuery(
    perfCtx,
    "feed.hydrate.posts",
    `
    SELECT
      p.id,
      p.user_id,
      p.community_id,
      p.topic_tag,
      p.is_community_pinned,
      c.name AS community_name,
      c.slug AS community_slug,
      p.content,
      p.image_url,
      p.link_preview,
      p.post_source_label,
      p.created_at,
      u.username,
      u.display_name,
      u.avatar_url,
      u.is_verified,
      u.badge_type,
      u.hide_like_counts
    FROM vine_posts p
    JOIN vine_users u ON p.user_id = u.id
    LEFT JOIN vine_communities c ON c.id = p.community_id
    WHERE p.id IN (${postPlaceholders})
    `,
    postIds
  );

  const hydratedPostMap = new Map((hydratedRows || []).map((row) => [Number(row.id), row]));
  const revinerIds = [...new Set(finalCandidates.map((row) => Number(row.revined_by || 0)).filter(Boolean))];
  let revinerRows = [];
  if (revinerIds.length) {
    const placeholders = revinerIds.map(() => "?").join(", ");
    [revinerRows] = await timedVineQuery(
      perfCtx,
      "feed.hydrate.reviners",
      `SELECT id, username, display_name, avatar_url, is_verified, badge_type FROM vine_users WHERE id IN (${placeholders})`,
      revinerIds
    );
  }
  const revinerMap = new Map((revinerRows || []).map((row) => [Number(row.id), row]));

  const orderedRows = finalCandidates
    .map((candidate) => {
      const postRow = hydratedPostMap.get(Number(candidate.post_id || candidate.id || 0));
      if (!postRow) return null;
      return {
        ...postRow,
        feed_id: candidate.feed_id,
        sort_time: candidate.sort_time,
        revined_by: candidate.revined_by || null,
        reviner_username: candidate.revined_by ? (revinerMap.get(Number(candidate.revined_by))?.username || null) : null,
        reviner_display_name: candidate.revined_by ? (revinerMap.get(Number(candidate.revined_by))?.display_name || null) : null,
        reviner_avatar_url: candidate.revined_by ? (revinerMap.get(Number(candidate.revined_by))?.avatar_url || null) : null,
        revine_note: candidate.revine_note || null,
      };
    })
    .filter(Boolean);

  if (feedTab === "news") {
    await backfillNewsLinkPreviews(orderedRows);
  }

  const enrichedItems = await enrichVinePostRows(orderedRows, viewerId, perfCtx);
  return { items: enrichedItems, nextCursor };
};

const getLatestNetworkPostRows = async ({ viewerId, limit }, perfCtx = null) => {
  await ensureVinePostSourceSchema();
  await ensureVineRevineQuoteSchema();
  const safeViewerId = Number(viewerId || 0);
  const safeLimit = Math.max(1, Math.min(Number(limit || 10) || 10, 20));
  const candidateLimit = Math.max(safeLimit * 8, 80);
  const viewerState = await loadViewerFeedState(safeViewerId, perfCtx);

  const [candidateRows] = await timedVineQuery(
    perfCtx,
    "latest-posts.source.candidates",
    `
    SELECT
      p.id,
      p.user_id,
      p.community_id,
      p.content,
      p.image_url,
      p.link_preview,
      p.post_source_label,
      p.created_at
    FROM vine_posts p
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT ?
    `,
    [Math.min(candidateLimit, TRENDING_POST_CANDIDATE_LIMIT)]
  );

  const [revineCandidateRows] = await timedVineQuery(
    perfCtx,
    "latest-posts.source.revines",
    `
    SELECT
      r.id AS revine_id,
      r.post_id,
      r.user_id AS reviner_id,
      r.quote_content,
      r.created_at AS revine_created_at,
      p.id,
      p.user_id,
      p.community_id,
      p.content,
      p.image_url,
      p.link_preview,
      p.post_source_label,
      p.created_at
    FROM vine_revines r
    JOIN vine_posts p ON p.id = r.post_id
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT ?
    `,
    [Math.min(candidateLimit, TRENDING_POST_CANDIDATE_LIMIT)]
  );

  if ((!Array.isArray(candidateRows) || !candidateRows.length) &&
      (!Array.isArray(revineCandidateRows) || !revineCandidateRows.length)) {
    return [];
  }

  const authorIds = [...new Set([
    ...(candidateRows || []).map((row) => Number(row.user_id || 0)),
    ...(revineCandidateRows || []).flatMap((row) => [Number(row.user_id || 0), Number(row.reviner_id || 0)]),
  ].filter(Boolean))];
  let authorRows = [];
  if (authorIds.length) {
    const placeholders = authorIds.map(() => "?").join(", ");
    [authorRows] = await timedVineQuery(
      perfCtx,
      "latest-posts.source.authors",
      `
      SELECT
        id,
        username,
        display_name,
        avatar_url,
        is_verified,
        is_private,
        badge_type,
        hide_like_counts
      FROM vine_users
      WHERE id IN (${placeholders})
      `,
      authorIds
    );
  }

  const authorMap = new Map((authorRows || []).map((row) => [Number(row.id), row]));
  const isAuthorVisible = (authorId, authorRow) => {
    const safeAuthorId = Number(authorId || 0);
    if (!safeAuthorId || !authorRow) return false;
    if (isNewsUserRow(authorRow)) return false;
    if (viewerState.blockedIds.has(safeAuthorId) || viewerState.mutedIds.has(safeAuthorId)) return false;
    if (!safeViewerId) return Number(authorRow.is_private || 0) === 0;
    if (safeAuthorId === safeViewerId) return true;
    if (viewerState.followedIds.has(safeAuthorId)) return true;
    return Number(authorRow.is_private || 0) === 0;
  };
  const visiblePostRows = (candidateRows || []).filter((row) =>
    isAuthorVisible(row.user_id, authorMap.get(Number(row.user_id || 0)))
  );
  const visibleRevineRows = (revineCandidateRows || []).filter((row) =>
    // The rail is authored by the reviner; a News-badged original should not
    // suppress a legitimate share from the visible network.
    isAuthorVisible(row.reviner_id, authorMap.get(Number(row.reviner_id || 0))) &&
    !viewerState.blockedIds.has(Number(row.user_id || 0)) &&
    !viewerState.mutedIds.has(Number(row.user_id || 0))
  );
  const activities = [
    ...visiblePostRows.map((row) => ({ ...row, activity_kind: "post", activity_time: row.created_at })),
    ...visibleRevineRows.map((row) => ({ ...row, activity_kind: "revine", activity_time: row.revine_created_at })),
  ]
    .sort((a, b) => {
      const bTime = new Date(b.activity_time || 0).getTime();
      const aTime = new Date(a.activity_time || 0).getTime();
      if (aTime !== bTime) return bTime - aTime;
      return Number(b.revine_id || b.id || 0) - Number(a.revine_id || a.id || 0);
    })
    .slice(0, safeLimit);

  if (!activities.length) return [];

  const baseRows = activities.map((row) => {
    const authorRow = authorMap.get(Number(row.user_id || 0)) || {};
    const revinerRow = authorMap.get(Number(row.reviner_id || 0)) || {};
    const isRevine = row.activity_kind === "revine";
    return {
      feed_id: isRevine ? `revine-${row.revine_id}` : `post-${row.id}`,
      id: Number(row.id || 0),
      post_id: Number(row.id || 0),
      user_id: Number(row.user_id || 0),
      community_id: Number(row.community_id || 0),
      content: row.content || "",
      image_url: row.image_url || "",
      link_preview: row.link_preview || null,
      post_source_label: row.post_source_label || null,
      created_at: row.created_at,
      sort_time: row.activity_time,
      username: authorRow.username || "",
      display_name: authorRow.display_name || authorRow.username || "",
      avatar_url: authorRow.avatar_url || "",
      is_verified: Number(authorRow.is_verified || 0),
      badge_type: authorRow.badge_type || null,
      hide_like_counts: Number(authorRow.hide_like_counts || 0),
      revined_by: isRevine ? Number(row.reviner_id || 0) : null,
      reviner_username: isRevine ? revinerRow.username || null : null,
      reviner_display_name: isRevine ? revinerRow.display_name || revinerRow.username || null : null,
      reviner_avatar_url: isRevine ? revinerRow.avatar_url || null : null,
      reviner_is_verified: isRevine ? Number(revinerRow.is_verified || 0) : 0,
      reviner_badge_type: isRevine ? revinerRow.badge_type || null : null,
      revine_note: isRevine ? row.quote_content || null : null,
    };
  });

  const enrichedRows = await enrichVinePostRows(baseRows, safeViewerId, perfCtx);
  return enrichedRows
    .sort((a, b) => {
      const aTime = new Date(a.sort_time || a.created_at || 0).getTime();
      const bTime = new Date(b.sort_time || b.created_at || 0).getTime();
      if (aTime !== bTime) return bTime - aTime;
      return String(b.feed_id || b.id || "").localeCompare(String(a.feed_id || a.id || ""));
    })
    .slice(0, safeLimit)
    .map((row) => ({
      ...row,
      like_count: Number(row.likes || 0),
      comment_count: Number(row.comments || 0),
    }));
};

const getGuardianRecipientIds = async () => {
  const [rows] = await db.query(
    `
    SELECT id
    FROM vine_users
    WHERE is_admin = 1
       OR LOWER(COALESCE(role, '')) = 'moderator'
       OR LOWER(username) IN ('vine guardian', 'vine_guardian')
    `
  );
  return rows.map((r) => Number(r.id)).filter(Boolean);
};

const notifyGuardians = async ({ actorId, type, postId = null, commentId = null, meta = null }) => {
  const guardianIds = await getGuardianRecipientIds();
  if (!guardianIds.length) return;
  const dbName = await getDbName();
  const canStoreMeta = dbName
    ? await hasColumn(dbName, "vine_notifications", "meta_json")
    : false;
  for (const guardianId of guardianIds) {
    if (Number(guardianId) === Number(actorId)) continue;
    if (canStoreMeta) {
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id, meta_json)
        VALUES (?, ?, ?, ?, ?, ?)
        `,
        [guardianId, actorId, type, postId, commentId, meta ? JSON.stringify(meta) : null]
      );
    } else {
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
        VALUES (?, ?, ?, ?, ?)
        `,
        [guardianId, actorId, type, postId, commentId]
      );
    }
    io.to(`user-${guardianId}`).emit("notification");
  }
  clearVineReadCache("notifications", "notifications-unread", "notifications-unseen");
};

const notifyUser = async ({ userId, actorId, type, postId = null, commentId = null, meta = null }) => {
  const targetId = Number(userId);
  const sourceId = Number(actorId || 0);
  if (!targetId || !type) return;
  const dbName = await getDbName();
  const canStoreMeta = dbName
    ? await hasColumn(dbName, "vine_notifications", "meta_json")
    : false;

  if (canStoreMeta) {
    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id, meta_json)
      VALUES (?, ?, ?, ?, ?, ?)
      `,
      [targetId, sourceId || null, type, postId, commentId, meta ? JSON.stringify(meta) : null]
    );
  } else {
    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
      VALUES (?, ?, ?, ?, ?)
      `,
      [targetId, sourceId || null, type, postId, commentId]
    );
  }

  io.to(`user-${targetId}`).emit("notification");
  clearVineReadCache("notifications", "notifications-unread", "notifications-unseen");
};

const notifyUsersBulk = async ({ userIds = [], actorId, type, postId = null, commentId = null, meta = null }) => {
  const recipients = Array.from(
    new Set(
      (Array.isArray(userIds) ? userIds : [])
        .map((value) => Number(value))
        .filter(Boolean)
    )
  );
  const sourceId = Number(actorId || 0);
  if (!recipients.length || !type) return 0;

  const dbName = await getDbName();
  const canStoreMeta = dbName
    ? await hasColumn(dbName, "vine_notifications", "meta_json")
    : false;

  for (const targetId of recipients) {
    if (canStoreMeta) {
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id, meta_json)
        VALUES (?, ?, ?, ?, ?, ?)
        `,
        [targetId, sourceId || null, type, postId, commentId, meta ? JSON.stringify(meta) : null]
      );
    } else {
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
        VALUES (?, ?, ?, ?, ?)
        `,
        [targetId, sourceId || null, type, postId, commentId]
      );
    }
    io.to(`user-${targetId}`).emit("notification");
  }

  clearVineReadCache("notifications", "notifications-unread", "notifications-unseen");
  return recipients.length;
};

// Game progress is persisted by the delight router.  Keep the announcement
// hook as a declaration here so that the router can receive it during module
// initialisation; the implementation below is invoked only after a request has
// completed and all automation helpers have been initialised.
async function handleArcadeProgressEvent(payload = {}) {
  try {
    await publishArcadeProgressAnnouncement(payload);
  } catch (err) {
    console.warn("Vine Arcade progress announcement skipped:", err?.message || err);
  }
}

async function handleArcadeOpenEvent(payload = {}) {
  try {
    await publishArcadeWelcomeAnnouncement(payload);
  } catch (err) {
    console.warn("Vine Arcade welcome announcement skipped:", err?.message || err);
  }
}

let vineDelightRouter = null;
let vineMultiplayerRouter = null;
router.use((req, res, next) => {
  if (!vineMultiplayerRouter) vineMultiplayerRouter = createVineMultiplayerRouter({ db, authenticate, notifyUser });
  return vineMultiplayerRouter(req, res, next);
});
router.use((req, res, next) => {
  if (!vineDelightRouter) {
    vineDelightRouter = createVineDelightRouter({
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
      onArcadeProgress: handleArcadeProgressEvent,
      onArcadeOpened: handleArcadeOpenEvent,
    });
  }
  return vineDelightRouter(req, res, next);
});

let vineProfileMediaRouter = null;
router.use((req, res, next) => {
  if (!vineProfileMediaRouter) {
    vineProfileMediaRouter = createVineProfileMediaRouter({
      db,
      authenticate,
      authOptional,
      isUserBlocked,
      isModeratorAccount,
      notifyUser,
    });
  }
  return vineProfileMediaRouter(req, res, next);
});

const buildVineAuthUser = (user) => ({
  id: user.id,
  username: user.username,
  display_name: user.display_name,
  email: user.email || null,
  is_admin: user.is_admin,
  role: user.role || "user",
  badge_type: user.badge_type || null,
  delete_requested_at: user.delete_requested_at || null,
  deactivated_at: user.deactivated_at || null,
  deletion_due_at: user.delete_requested_at
    ? getAccountDeletionDueAt(user.delete_requested_at)?.toISOString() || null
    : null,
});

const signVineSessionToken = (user, sessionJti, sessionMode = "browser_session") =>
  jwt.sign(
    {
      id: user.id,
      username: user.username,
      is_admin: user.is_admin,
      role: user.role || "user",
      badge_type: user.badge_type || null,
      jti: sessionJti,
      session_mode: sessionMode,
    },
    JWT_SECRET,
    { expiresIn: getSessionExpiry(sessionMode, VINE_JWT_EXPIRES_IN) }
  );

const getActiveInteractionSuspension = (userId) => getActiveVineSuspension(db, userId);

const requireUnrestrictedVineAccess = async (req, res, next) => {
  try {
    const suspension = await getActiveInteractionSuspension(req.user?.id);
    if (suspension) {
      return res.status(403).json(buildSuspensionResponse(suspension));
    }
    return next();
  } catch (error) {
    console.error("Verify Vine suspension error:", error);
    return res.status(500).json({ message: "Could not verify Vine access" });
  }
};

let eulaSchemaReady = false;
const ensureEulaSchema = async () => {
  if (eulaSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  const hasAcceptedAt = await hasColumn(dbName, "vine_users", "eula_accepted_at");
  if (!hasAcceptedAt) {
    await db.query("ALTER TABLE vine_users ADD COLUMN eula_accepted_at DATETIME NULL");
  }

  const hasVersion = await hasColumn(dbName, "vine_users", "eula_version");
  if (!hasVersion) {
    await db.query("ALTER TABLE vine_users ADD COLUMN eula_version VARCHAR(20) NULL");
  }

  eulaSchemaReady = true;
};

let profileAboutSchemaReady = false;
const ensureProfileAboutSchema = async () => {
  if (profileAboutSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  const addIfMissing = async (column, definition) => {
    const exists = await hasColumn(dbName, "vine_users", column);
    if (!exists) {
      await db.query(`ALTER TABLE vine_users ADD COLUMN ${column} ${definition}`);
    }
  };

  await addIfMissing("hobbies", "TEXT NULL");
  await addIfMissing("date_of_birth", "DATE NULL");
  await addIfMissing("birthday_on_profile", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("birthday_on_profile_mode", "VARCHAR(20) NOT NULL DEFAULT 'month_day'");
  await addIfMissing("favorite_movies", "TEXT NULL");
  await addIfMissing("favorite_songs", "TEXT NULL");
  await addIfMissing("favorite_musicians", "TEXT NULL");
  await addIfMissing("favorite_books", "TEXT NULL");
  await addIfMissing("movie_genres", "TEXT NULL");
  await addIfMissing("gender", "VARCHAR(50) NULL");
  await addIfMissing("contact_email", "VARCHAR(120) NULL");
  await addIfMissing("phone_number", "VARCHAR(40) NULL");
  await addIfMissing("tiktok_username", "VARCHAR(100) NULL");
  await addIfMissing("instagram_username", "VARCHAR(100) NULL");
  await addIfMissing("twitter_username", "VARCHAR(100) NULL");
  await addIfMissing("about_privacy", "VARCHAR(20) NOT NULL DEFAULT 'everyone'");
  await addIfMissing("profile_theme", "VARCHAR(20) NOT NULL DEFAULT 'forest'");

  profileAboutSchemaReady = true;
};

let advancedSettingsSchemaReady = false;
const ensureAdvancedSettingsSchema = async () => {
  if (advancedSettingsSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  const addIfMissing = async (column, definition) => {
    const exists = await hasColumn(dbName, "vine_users", column);
    if (!exists) {
      await db.query(`ALTER TABLE vine_users ADD COLUMN ${column} ${definition}`);
    }
  };

  await addIfMissing("two_factor_email", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("mentions_privacy", "VARCHAR(20) NOT NULL DEFAULT 'everyone'");
  await addIfMissing("tags_privacy", "VARCHAR(20) NOT NULL DEFAULT 'everyone'");
  await addIfMissing("hide_from_search", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("notif_inapp_likes", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_inapp_comments", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_inapp_mentions", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_inapp_messages", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_inapp_reports", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_email_likes", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("notif_email_comments", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("notif_email_mentions", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("notif_email_messages", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("notif_email_reports", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("quiet_hours_enabled", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("quiet_hours_start", "VARCHAR(5) NOT NULL DEFAULT '22:00'");
  await addIfMissing("quiet_hours_end", "VARCHAR(5) NOT NULL DEFAULT '07:00'");
  await addIfMissing("notif_digest", "VARCHAR(20) NOT NULL DEFAULT 'instant'");
  await addIfMissing("muted_words", "TEXT NULL");
  await addIfMissing("autoplay_media", "TINYINT(1) NOT NULL DEFAULT 1");
  await addIfMissing("blur_sensitive_media", "TINYINT(1) NOT NULL DEFAULT 0");
  await addIfMissing("last_seen_notice_version", "VARCHAR(80) NULL");
  await addIfMissing("deactivated_at", "DATETIME NULL");
  await addIfMissing("delete_requested_at", "DATETIME NULL");

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_user_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      session_jti VARCHAR(64) NOT NULL UNIQUE,
      device_info VARCHAR(255) NULL,
      ip_address VARCHAR(64) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revoked_at DATETIME NULL,
      INDEX idx_vus_user (user_id),
      INDEX idx_vus_revoked (revoked_at)
    )
  `);

  advancedSettingsSchemaReady = true;
};

let lifecycleAnalyticsSchemaReady = false;
const ensureLifecycleAnalyticsSchema = async () => {
  if (lifecycleAnalyticsSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  await ensureAdvancedSettingsSchema();

  const addColumnIfMissing = async (tableName, columnName, definition) => {
    if (!(await hasTable(dbName, tableName))) return;
    if (await hasColumn(dbName, tableName, columnName)) return;
    await db.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  };

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_login_events (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_vine_login_events_created (created_at),
      INDEX idx_vine_login_events_user_created (user_id, created_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_user_events (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      event_value VARCHAR(80) NULL,
      session_jti VARCHAR(64) NULL,
      metadata JSON NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await addColumnIfMissing("vine_login_events", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
  await addColumnIfMissing("vine_user_events", "event_value", "VARCHAR(80) NULL");
  await addColumnIfMissing("vine_user_events", "session_jti", "VARCHAR(64) NULL");
  await addColumnIfMissing("vine_user_events", "metadata", "JSON NULL");
  await addColumnIfMissing("vine_user_events", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
  await addColumnIfMissing("vine_user_sessions", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
  await addColumnIfMissing("vine_user_sessions", "last_seen_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
  await addColumnIfMissing("vine_user_sessions", "revoked_at", "DATETIME NULL");

  await ensureUniqueIndexExists(
    dbName,
    "vine_user_events",
    "uniq_vine_user_events_session_scope",
    ["user_id", "session_jti", "event_type", "event_value"]
  );
  await ensureIndexExists(
    dbName,
    "vine_user_events",
    "idx_vine_user_events_type_created",
    ["event_type", "created_at"]
  );
  await ensureIndexExists(
    dbName,
    "vine_user_events",
    "idx_vine_user_events_user_created",
    ["user_id", "created_at"]
  );
  await ensureIndexExists(
    dbName,
    "vine_user_sessions",
    "idx_vine_user_sessions_created",
    ["created_at"]
  );

  lifecycleAnalyticsSchemaReady = true;
};

const recordVineUserEvent = async ({
  userId,
  sessionJti,
  eventType,
  eventValue = null,
  metadata = null,
} = {}) => {
  const numericUserId = Number(userId || 0);
  const normalizedType = String(eventType || "").trim().toLowerCase().slice(0, 40);
  if (!numericUserId || !normalizedType) return;
  await ensureLifecycleAnalyticsSchema();
  const normalizedSessionJti = String(sessionJti || "").trim().slice(0, 64) || null;
  const normalizedValue = String(eventValue || "").trim().slice(0, 80) || null;
  let metadataJson = null;
  if (metadata && typeof metadata === "object") {
    try {
      metadataJson = JSON.stringify(metadata);
    } catch {
      metadataJson = null;
    }
  }

  await db.query(
    `
    INSERT INTO vine_user_events (user_id, event_type, event_value, session_jti, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE
      metadata = COALESCE(VALUES(metadata), metadata),
      created_at = created_at
    `,
    [numericUserId, normalizedType, normalizedValue, normalizedSessionJti, metadataJson]
  );
};

const dailyVineActivityCache = new Map();
const recordDailyVineActivity = async ({ userId, sessionJti, source }) => {
  const numericUserId = Number(userId || 0);
  if (!numericUserId) return;
  const dayKey = getAnalyticsDayKey();
  const cacheKey = `${numericUserId}:${String(sessionJti || "sessionless")}`;
  if (dailyVineActivityCache.get(cacheKey) === dayKey) return;

  await recordVineUserEvent({
    userId: numericUserId,
    sessionJti,
    eventType: "daily_active",
    eventValue: dayKey,
    metadata: { source: String(source || "authenticated").slice(0, 40) },
  });
  dailyVineActivityCache.set(cacheKey, dayKey);

  if (dailyVineActivityCache.size > 5000) {
    const oldestKey = dailyVineActivityCache.keys().next().value;
    if (oldestKey) dailyVineActivityCache.delete(oldestKey);
  }
};

let postTagSchemaReady = false;
const ensurePostTagSchema = async () => {
  if (postTagSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_post_tags (
      post_id INT NOT NULL,
      tagged_user_id INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (post_id, tagged_user_id),
      KEY idx_vine_post_tags_tagged_post (tagged_user_id, post_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `);

  postTagSchemaReady = true;
};

let systemNoticeSchemaReady = false;
let systemNoticeCache = null;
let systemNoticeLoadedAt = 0;
const SYSTEM_NOTICE_CACHE_MS = 60 * 1000;

const normalizeSystemNoticeSettings = (value = {}) => {
  const enabled =
    value.enabled === undefined || value.enabled === null
      ? VINE_SYSTEM_NOTICE_ENABLED
      : Number(value.enabled) === 1 || value.enabled === true;
  const version = String(value.version || VINE_SYSTEM_NOTICE_VERSION || "").trim();
  const title = String(
    value.title || VINE_SYSTEM_NOTICE_TITLE || "A quick Vine update"
  )
    .trim()
    .slice(0, 140);
  const message = String(
    value.message ||
      VINE_SYSTEM_NOTICE_MESSAGE ||
      "We have polished a few things across Vine to keep it lighter, cleaner, and easier to use. Tap okay to continue."
  )
    .trim()
    .slice(0, 4000);

  return {
    enabled,
    version,
    title: title || "A quick Vine update",
    message:
      message ||
      "We have polished a few things across Vine to keep it lighter, cleaner, and easier to use. Tap okay to continue.",
    updated_by: value.updated_by ? Number(value.updated_by) : null,
    updated_at: value.updated_at || null,
  };
};

const buildSystemNoticeVersion = () => `notice-${Date.now()}`;

const ensureSystemNoticeSchema = async () => {
  if (systemNoticeSchemaReady) return;
  await ensureAdvancedSettingsSchema();
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_system_notice_settings (
      id TINYINT PRIMARY KEY,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      version VARCHAR(80) NOT NULL,
      title VARCHAR(140) NOT NULL,
      message TEXT NOT NULL,
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  systemNoticeSchemaReady = true;
};

const getCurrentVineSystemNotice = async ({ force = false, includeDisabled = false } = {}) => {
  await ensureSystemNoticeSchema();
  if (!force && systemNoticeCache && Date.now() - systemNoticeLoadedAt < SYSTEM_NOTICE_CACHE_MS) {
    return includeDisabled || systemNoticeCache.enabled ? systemNoticeCache : null;
  }

  const [[row]] = await db.query(
    `
    SELECT enabled, version, title, message, updated_by, updated_at
    FROM vine_system_notice_settings
    WHERE id = 1
    LIMIT 1
    `
  );

  const next = normalizeSystemNoticeSettings(row || {});
  systemNoticeCache = next;
  systemNoticeLoadedAt = Date.now();
  return includeDisabled || next.enabled ? next : null;
};

const saveSystemNoticeSettings = async (payload = {}, updatedBy = null) => {
  await ensureSystemNoticeSchema();
  const current = await getCurrentVineSystemNotice({ force: true, includeDisabled: true });
  const merged = normalizeSystemNoticeSettings({
    ...current,
    enabled: payload.enabled,
    title: payload.title,
    message: payload.message,
  });

  if (!String(merged.message || "").trim()) {
    const err = new Error("Notice message cannot be empty");
    err.statusCode = 400;
    throw err;
  }

  const currentVersion = String(current?.version || VINE_SYSTEM_NOTICE_VERSION || "").trim();
  const changed =
    !current ||
    Boolean(current.enabled) !== Boolean(merged.enabled) ||
    String(current.title || "") !== String(merged.title || "") ||
    String(current.message || "") !== String(merged.message || "");

  const next = {
    ...merged,
    version: changed ? buildSystemNoticeVersion() : currentVersion || buildSystemNoticeVersion(),
    updated_by: updatedBy ? Number(updatedBy) : null,
  };

  await db.query(
    `
    INSERT INTO vine_system_notice_settings
      (id, enabled, version, title, message, updated_by, updated_at)
    VALUES
      (1, ?, ?, ?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE
      enabled = VALUES(enabled),
      version = VALUES(version),
      title = VALUES(title),
      message = VALUES(message),
      updated_by = VALUES(updated_by),
      updated_at = NOW()
    `,
    [next.enabled ? 1 : 0, next.version, next.title, next.message, next.updated_by]
  );

  const [[savedRow]] = await db.query(
    `
    SELECT enabled, version, title, message, updated_by, updated_at
    FROM vine_system_notice_settings
    WHERE id = 1
    LIMIT 1
    `
  );
  const saved = normalizeSystemNoticeSettings(savedRow || next);
  systemNoticeCache = saved;
  systemNoticeLoadedAt = Date.now();
  return saved;
};

let authThemeSchemaReady = false;
let authThemeCache = null;
let authThemeLoadedAt = 0;
const AUTH_THEME_CACHE_MS = 60 * 1000;

const normalizeVineAuthThemeSettings = (value = {}) => {
  const coverUrl = String(value.cover_url || VINE_AUTH_THEME_DEFAULT_COVER_URL || "").trim();
  const effectPresetRaw = String(value.effect_preset || "clean").trim().toLowerCase();
  const formAlignmentRaw = String(value.form_alignment || "right").trim().toLowerCase();

  return {
    cover_url: coverUrl || VINE_AUTH_THEME_DEFAULT_COVER_URL,
    effect_preset: VINE_AUTH_THEME_EFFECT_OPTIONS.has(effectPresetRaw) ? effectPresetRaw : "clean",
    form_alignment: VINE_AUTH_THEME_ALIGNMENT_OPTIONS.has(formAlignmentRaw)
      ? formAlignmentRaw
      : "right",
    updated_by: value.updated_by ? Number(value.updated_by) : null,
    updated_at: value.updated_at || null,
  };
};

const ensureAuthThemeSchema = async () => {
  if (authThemeSchemaReady) return;
  await ensureAdvancedSettingsSchema();
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_auth_theme_settings (
      id TINYINT PRIMARY KEY,
      cover_url VARCHAR(1000) NOT NULL,
      effect_preset VARCHAR(32) NOT NULL DEFAULT 'clean',
      form_alignment VARCHAR(16) NOT NULL DEFAULT 'right',
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  authThemeSchemaReady = true;
};

const getCurrentVineAuthTheme = async ({ force = false } = {}) => {
  await ensureAuthThemeSchema();
  if (!force && authThemeCache && Date.now() - authThemeLoadedAt < AUTH_THEME_CACHE_MS) {
    return authThemeCache;
  }

  const [[row]] = await db.query(
    `
    SELECT cover_url, effect_preset, form_alignment, updated_by, updated_at
    FROM vine_auth_theme_settings
    WHERE id = 1
    LIMIT 1
    `
  );

  const next = normalizeVineAuthThemeSettings(row || {});
  authThemeCache = next;
  authThemeLoadedAt = Date.now();
  return next;
};

const saveVineAuthThemeSettings = async (payload = {}, updatedBy = null) => {
  await ensureAuthThemeSchema();
  const current = await getCurrentVineAuthTheme({ force: true });
  const merged = normalizeVineAuthThemeSettings({
    ...current,
    cover_url: payload.cover_url,
    effect_preset: payload.effect_preset,
    form_alignment: payload.form_alignment,
  });

  await db.query(
    `
    INSERT INTO vine_auth_theme_settings
      (id, cover_url, effect_preset, form_alignment, updated_by, updated_at)
    VALUES
      (1, ?, ?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE
      cover_url = VALUES(cover_url),
      effect_preset = VALUES(effect_preset),
      form_alignment = VALUES(form_alignment),
      updated_by = VALUES(updated_by),
      updated_at = NOW()
    `,
    [merged.cover_url, merged.effect_preset, merged.form_alignment, updatedBy ? Number(updatedBy) : null]
  );

  const [[savedRow]] = await db.query(
    `
    SELECT cover_url, effect_preset, form_alignment, updated_by, updated_at
    FROM vine_auth_theme_settings
    WHERE id = 1
    LIMIT 1
    `
  );

  const saved = normalizeVineAuthThemeSettings(savedRow || merged);
  authThemeCache = saved;
  authThemeLoadedAt = Date.now();
  return saved;
};

let siteVisualSettingsSchemaReady = false;
let siteVisualSettingsCache = null;
let siteVisualSettingsLoadedAt = 0;
const SITE_VISUAL_SETTINGS_CACHE_MS = 60 * 1000;
const SITE_VISUALS_TIMEZONE = "Africa/Kampala";
const SPESS_NEWS_MAX_WORDS = 400;

const countWords = (value) =>
  String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

const getSiteVisualsDateStamp = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: SITE_VISUALS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

const normalizeSiteVisualDateStamp = (value) => {
  if (!value) return null;
  const directMatch = String(value).match(/\b\d{4}-\d{2}-\d{2}\b/);
  if (directMatch) return directMatch[0];

  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : getSiteVisualsDateStamp(parsed);
};

const cleanHomepageText = (value, fallback = "", maxLength = 500) =>
  String(value ?? fallback).trim().slice(0, maxLength) || String(fallback || "").trim();

const normalizeHomepageContent = (rawValue = {}) => {
  let value = rawValue;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) value = {};

  const defaults = VINE_SITE_VISUAL_DEFAULT_HOMEPAGE_CONTENT;
  const whySource = value.why_spess && typeof value.why_spess === "object" ? value.why_spess : {};
  const whyCards = Array.isArray(whySource.cards) ? whySource.cards : [];
  const pathwaySource = value.academic_pathways && typeof value.academic_pathways === "object"
    ? value.academic_pathways
    : {};
  const pathwayItems = Array.isArray(pathwaySource.items) ? pathwaySource.items : [];
  const platformSource = value.digital_platforms && typeof value.digital_platforms === "object"
    ? value.digital_platforms
    : {};
  const platformItems = Array.isArray(platformSource.items) ? platformSource.items : [];
  const headteacherSource = value.headteacher && typeof value.headteacher === "object"
    ? value.headteacher
    : {};

  const faqs = (Array.isArray(value.faqs) ? value.faqs : defaults.faqs)
    .slice(0, 8)
    .map((item, index) => ({
      question: cleanHomepageText(item?.question, defaults.faqs[index]?.question || "Question", 180),
      answer: cleanHomepageText(item?.answer, defaults.faqs[index]?.answer || "Answer coming soon.", 800),
    }))
    .filter((item) => item.question && item.answer);

  return {
    why_spess: {
      eyebrow: cleanHomepageText(whySource.eyebrow, defaults.why_spess.eyebrow, 80),
      title: cleanHomepageText(whySource.title, defaults.why_spess.title, 180),
      intro: cleanHomepageText(whySource.intro, defaults.why_spess.intro, 500),
      cards: defaults.why_spess.cards.map((fallback, index) => ({
        title: cleanHomepageText(whyCards[index]?.title, fallback.title, 100),
        body: cleanHomepageText(whyCards[index]?.body, fallback.body, 400),
      })),
    },
    academic_pathways: {
      eyebrow: cleanHomepageText(pathwaySource.eyebrow, defaults.academic_pathways.eyebrow, 80),
      title: cleanHomepageText(pathwaySource.title, defaults.academic_pathways.title, 180),
      intro: cleanHomepageText(pathwaySource.intro, defaults.academic_pathways.intro, 500),
      items: defaults.academic_pathways.items.map((fallback, index) => {
        const item = pathwayItems[index] || {};
        const highlights = (Array.isArray(item.highlights) ? item.highlights : fallback.highlights)
          .map((entry) => cleanHomepageText(entry, "", 100))
          .filter(Boolean)
          .slice(0, 5);
        return {
          label: cleanHomepageText(item.label, fallback.label, 60),
          title: cleanHomepageText(item.title, fallback.title, 140),
          body: cleanHomepageText(item.body, fallback.body, 600),
          highlights: highlights.length ? highlights : fallback.highlights,
        };
      }),
    },
    digital_platforms: {
      eyebrow: cleanHomepageText(platformSource.eyebrow, defaults.digital_platforms.eyebrow, 80),
      title: cleanHomepageText(platformSource.title, defaults.digital_platforms.title, 180),
      intro: cleanHomepageText(platformSource.intro, defaults.digital_platforms.intro, 500),
      items: defaults.digital_platforms.items.map((fallback, index) => ({
        key: fallback.key,
        title: cleanHomepageText(platformItems[index]?.title, fallback.title, 100),
        body: cleanHomepageText(platformItems[index]?.body, fallback.body, 500),
        cta: cleanHomepageText(platformItems[index]?.cta, fallback.cta, 50),
        href: fallback.href,
      })),
    },
    headteacher: {
      eyebrow: cleanHomepageText(headteacherSource.eyebrow, defaults.headteacher.eyebrow, 100),
      title: cleanHomepageText(headteacherSource.title, defaults.headteacher.title, 180),
      name: cleanHomepageText(headteacherSource.name, defaults.headteacher.name, 120),
      role: cleanHomepageText(headteacherSource.role, defaults.headteacher.role, 120),
      message: cleanHomepageText(headteacherSource.message, defaults.headteacher.message, 1500),
      image_url: String(headteacherSource.image_url || "").trim().slice(0, 1000),
    },
    faqs: faqs.length ? faqs : defaults.faqs,
    quick_actions: defaults.quick_actions.map((fallback, index) => ({
      key: fallback.key,
      label: cleanHomepageText(value.quick_actions?.[index]?.label, fallback.label, 30),
      href: fallback.href,
    })),
  };
};

const normalizeSiteVisualSettings = (value = {}) => {
  const homeHeroUrl = String(
    value.home_hero_url || VINE_SITE_VISUAL_DEFAULT_HOME_HERO_URL || ""
  ).trim();
  const boardingLoginUrl = String(
    value.boarding_login_url || VINE_SITE_VISUAL_DEFAULT_BOARDING_LOGIN_URL || ""
  ).trim();
  const activitiesBannerUrl = String(
    value.activities_banner_url || VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_BANNER_URL || ""
  ).trim();
  const contactHeroUrl = String(
    value.contact_hero_url || VINE_SITE_VISUAL_DEFAULT_CONTACT_HERO_URL || ""
  ).trim();
  let arkAuthSlides = value.ark_auth_slides;
  if (typeof arkAuthSlides === "string") {
    try {
      arkAuthSlides = JSON.parse(arkAuthSlides);
    } catch {
      arkAuthSlides = [];
    }
  }
  if (!Array.isArray(arkAuthSlides)) {
    arkAuthSlides = [];
  }
  const cleanedSlides = arkAuthSlides
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .slice(0, 12);
  let activitiesGallery = value.activities_gallery;
  if (typeof activitiesGallery === "string") {
    try {
      activitiesGallery = JSON.parse(activitiesGallery);
    } catch {
      activitiesGallery = [];
    }
  }
  if (!Array.isArray(activitiesGallery)) {
    activitiesGallery = [];
  }
  const cleanedActivitiesGallery = activitiesGallery
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  let activitiesLatestBatch = value.activities_latest_batch;
  if (typeof activitiesLatestBatch === "string") {
    try {
      activitiesLatestBatch = JSON.parse(activitiesLatestBatch);
    } catch {
      activitiesLatestBatch = [];
    }
  }
  if (!Array.isArray(activitiesLatestBatch)) {
    activitiesLatestBatch = [];
  }
  const cleanedActivitiesLatestBatch = activitiesLatestBatch
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .filter((url, index, array) => array.indexOf(url) === index)
    .filter((url) => cleanedActivitiesGallery.includes(url));
  const activitiesLatestDay = String(value.activities_latest_day || "").trim();
  const createCommunityEnabled = value.create_community_enabled === undefined || value.create_community_enabled === null
    ? true
    : Number(value.create_community_enabled) === 1 || value.create_community_enabled === true;
  const spessNewsPublished = value.spess_news_published === undefined || value.spess_news_published === null
    ? false
    : Number(value.spess_news_published) === 1 || value.spess_news_published === true;
  const spessNewsPostedOn =
    normalizeSiteVisualDateStamp(value.spess_news_posted_on) ||
    (spessNewsPublished ? normalizeSiteVisualDateStamp(value.updated_at) : null);

  return {
    home_hero_url: homeHeroUrl || VINE_SITE_VISUAL_DEFAULT_HOME_HERO_URL,
    boarding_login_url:
      boardingLoginUrl || VINE_SITE_VISUAL_DEFAULT_BOARDING_LOGIN_URL,
    ark_auth_slides: cleanedSlides.length ? cleanedSlides : [...VINE_SITE_VISUAL_DEFAULT_ARK_AUTH_SLIDES],
    activities_banner_url:
      activitiesBannerUrl || VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_BANNER_URL,
    contact_hero_url:
      contactHeroUrl || VINE_SITE_VISUAL_DEFAULT_CONTACT_HERO_URL,
    activities_gallery:
      cleanedActivitiesGallery.length
        ? cleanedActivitiesGallery
        : [...VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_GALLERY],
    activities_latest_batch:
      cleanedActivitiesLatestBatch.length
        ? cleanedActivitiesLatestBatch
        : (cleanedActivitiesGallery.length
            ? cleanedActivitiesGallery.slice(0, 6)
            : [...VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_LATEST_BATCH]),
    activities_latest_day: activitiesLatestDay || null,
    create_community_enabled: createCommunityEnabled,
    spess_news_heading: String(value.spess_news_heading || "").trim().slice(0, 180),
    spess_news_body: String(value.spess_news_body || "").trim(),
    spess_news_posted_on: spessNewsPostedOn,
    spess_news_image_url: String(value.spess_news_image_url || "").trim(),
    spess_news_published: spessNewsPublished,
    homepage_content: normalizeHomepageContent(value.homepage_content),
    updated_by: value.updated_by ? Number(value.updated_by) : null,
    updated_at: value.updated_at || null,
  };
};

const ensureSiteVisualSettingsSchema = async () => {
  if (siteVisualSettingsSchemaReady) return;
  await ensureAdvancedSettingsSchema();
  const dbName = await getDbName();
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_site_visual_settings (
      id TINYINT PRIMARY KEY,
      home_hero_url VARCHAR(1000) NOT NULL,
      boarding_login_url VARCHAR(1000) NOT NULL,
      ark_auth_slides_json LONGTEXT NOT NULL,
      activities_banner_url VARCHAR(1000) NOT NULL,
      contact_hero_url VARCHAR(1000) NOT NULL,
      activities_gallery_json LONGTEXT NULL,
      activities_latest_batch_json LONGTEXT NULL,
      activities_latest_day VARCHAR(10) NULL,
      create_community_enabled TINYINT NOT NULL DEFAULT 1,
      spess_news_heading VARCHAR(180) NULL,
      spess_news_body LONGTEXT NULL,
      spess_news_posted_on DATE NULL,
      spess_news_image_url VARCHAR(1000) NULL,
      spess_news_published TINYINT NOT NULL DEFAULT 0,
      homepage_content_json LONGTEXT NULL,
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "boarding_login_url",
    `VARCHAR(1000) NOT NULL DEFAULT '${VINE_SITE_VISUAL_DEFAULT_BOARDING_LOGIN_URL.replace(/'/g, "''")}'`
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "activities_banner_url",
    `VARCHAR(1000) NOT NULL DEFAULT '${VINE_SITE_VISUAL_DEFAULT_ACTIVITIES_BANNER_URL.replace(/'/g, "''")}'`
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "contact_hero_url",
    `VARCHAR(1000) NOT NULL DEFAULT '${VINE_SITE_VISUAL_DEFAULT_CONTACT_HERO_URL.replace(/'/g, "''")}'`
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "activities_gallery_json",
    "LONGTEXT NULL"
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "activities_latest_batch_json",
    "LONGTEXT NULL"
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "activities_latest_day",
    "VARCHAR(10) NULL"
  );
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "create_community_enabled",
    "TINYINT NOT NULL DEFAULT 1"
  );
  await ensureColumnExists(dbName, "vine_site_visual_settings", "spess_news_heading", "VARCHAR(180) NULL");
  await ensureColumnExists(dbName, "vine_site_visual_settings", "spess_news_body", "LONGTEXT NULL");
  await ensureColumnExists(dbName, "vine_site_visual_settings", "spess_news_posted_on", "DATE NULL");
  await ensureColumnExists(dbName, "vine_site_visual_settings", "spess_news_image_url", "VARCHAR(1000) NULL");
  await ensureColumnExists(
    dbName,
    "vine_site_visual_settings",
    "spess_news_published",
    "TINYINT NOT NULL DEFAULT 0"
  );
  await ensureColumnExists(dbName, "vine_site_visual_settings", "homepage_content_json", "LONGTEXT NULL");
  siteVisualSettingsSchemaReady = true;
};

const getCurrentSiteVisualSettings = async ({ force = false } = {}) => {
  await ensureSiteVisualSettingsSchema();
  if (
    !force &&
    siteVisualSettingsCache &&
    Date.now() - siteVisualSettingsLoadedAt < SITE_VISUAL_SETTINGS_CACHE_MS
  ) {
    return siteVisualSettingsCache;
  }

  const [[row]] = await db.query(
    `
    SELECT home_hero_url, boarding_login_url, ark_auth_slides_json AS ark_auth_slides,
           activities_banner_url, contact_hero_url, activities_gallery_json AS activities_gallery,
           activities_latest_batch_json AS activities_latest_batch, activities_latest_day,
           create_community_enabled, spess_news_heading, spess_news_body,
           spess_news_posted_on, spess_news_image_url, spess_news_published,
           homepage_content_json AS homepage_content,
           updated_by, updated_at
    FROM vine_site_visual_settings
    WHERE id = 1
    LIMIT 1
    `
  );

  const next = normalizeSiteVisualSettings(row || {});
  siteVisualSettingsCache = next;
  siteVisualSettingsLoadedAt = Date.now();
  return next;
};

const saveSiteVisualSettings = async (payload = {}, updatedBy = null) => {
  await ensureSiteVisualSettingsSchema();
  const current = await getCurrentSiteVisualSettings({ force: true });
  const merged = normalizeSiteVisualSettings({
    ...current,
    home_hero_url: payload.home_hero_url === undefined ? current.home_hero_url : payload.home_hero_url,
    boarding_login_url: payload.boarding_login_url === undefined ? current.boarding_login_url : payload.boarding_login_url,
    ark_auth_slides: payload.ark_auth_slides === undefined ? current.ark_auth_slides : payload.ark_auth_slides,
    activities_banner_url: payload.activities_banner_url === undefined ? current.activities_banner_url : payload.activities_banner_url,
    contact_hero_url: payload.contact_hero_url === undefined ? current.contact_hero_url : payload.contact_hero_url,
    activities_gallery: payload.activities_gallery === undefined ? current.activities_gallery : payload.activities_gallery,
    activities_latest_batch: payload.activities_latest_batch === undefined ? current.activities_latest_batch : payload.activities_latest_batch,
    activities_latest_day: payload.activities_latest_day === undefined ? current.activities_latest_day : payload.activities_latest_day,
    create_community_enabled: payload.create_community_enabled === undefined ? current.create_community_enabled : payload.create_community_enabled,
    spess_news_heading: payload.spess_news_heading === undefined ? current.spess_news_heading : payload.spess_news_heading,
    spess_news_body: payload.spess_news_body === undefined ? current.spess_news_body : payload.spess_news_body,
    spess_news_posted_on: payload.spess_news_posted_on === undefined ? current.spess_news_posted_on : payload.spess_news_posted_on,
    spess_news_image_url: payload.spess_news_image_url === undefined ? current.spess_news_image_url : payload.spess_news_image_url,
    spess_news_published: payload.spess_news_published === undefined ? current.spess_news_published : payload.spess_news_published,
    homepage_content: payload.homepage_content === undefined ? current.homepage_content : payload.homepage_content,
  });

  await db.query(
    `
    INSERT INTO vine_site_visual_settings
      (id, home_hero_url, boarding_login_url, ark_auth_slides_json, activities_banner_url,
       contact_hero_url, activities_gallery_json, activities_latest_batch_json,
       activities_latest_day, create_community_enabled, spess_news_heading,
       spess_news_body, spess_news_posted_on, spess_news_image_url,
       spess_news_published, homepage_content_json, updated_by, updated_at)
    VALUES
      (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE
      home_hero_url = VALUES(home_hero_url),
      boarding_login_url = VALUES(boarding_login_url),
      ark_auth_slides_json = VALUES(ark_auth_slides_json),
      activities_banner_url = VALUES(activities_banner_url),
      contact_hero_url = VALUES(contact_hero_url),
      activities_gallery_json = VALUES(activities_gallery_json),
      activities_latest_batch_json = VALUES(activities_latest_batch_json),
      activities_latest_day = VALUES(activities_latest_day),
      create_community_enabled = VALUES(create_community_enabled),
      spess_news_heading = VALUES(spess_news_heading),
      spess_news_body = VALUES(spess_news_body),
      spess_news_posted_on = VALUES(spess_news_posted_on),
      spess_news_image_url = VALUES(spess_news_image_url),
      spess_news_published = VALUES(spess_news_published),
      homepage_content_json = VALUES(homepage_content_json),
      updated_by = VALUES(updated_by),
      updated_at = NOW()
    `,
    [
      merged.home_hero_url,
      merged.boarding_login_url,
      JSON.stringify(merged.ark_auth_slides),
      merged.activities_banner_url,
      merged.contact_hero_url,
      JSON.stringify(merged.activities_gallery),
      JSON.stringify(merged.activities_latest_batch),
      merged.activities_latest_day,
      merged.create_community_enabled ? 1 : 0,
      merged.spess_news_heading || null,
      merged.spess_news_body || null,
      merged.spess_news_posted_on || null,
      merged.spess_news_image_url || null,
      merged.spess_news_published ? 1 : 0,
      JSON.stringify(merged.homepage_content),
      updatedBy ? Number(updatedBy) : null,
    ]
  );

  const [[savedRow]] = await db.query(
    `
    SELECT home_hero_url, boarding_login_url, ark_auth_slides_json AS ark_auth_slides,
           activities_banner_url, contact_hero_url, activities_gallery_json AS activities_gallery,
           activities_latest_batch_json AS activities_latest_batch, activities_latest_day,
           create_community_enabled, spess_news_heading, spess_news_body,
           spess_news_posted_on, spess_news_image_url, spess_news_published,
           homepage_content_json AS homepage_content,
           updated_by, updated_at
    FROM vine_site_visual_settings
    WHERE id = 1
    LIMIT 1
    `
  );

  const saved = normalizeSiteVisualSettings(savedRow || merged);
  siteVisualSettingsCache = saved;
  siteVisualSettingsLoadedAt = Date.now();
  return saved;
};

let followRequestSchemaReady = false;
const ensureFollowRequestSchema = async () => {
  if (followRequestSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_follow_requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      requester_id INT NOT NULL,
      target_id INT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME NULL,
      reviewed_by INT NULL,
      UNIQUE KEY uniq_follow_request_pair (requester_id, target_id),
      INDEX idx_follow_request_target_status (target_id, status),
      INDEX idx_follow_request_requester_status (requester_id, status)
    )
  `);
  followRequestSchemaReady = true;
};

let pokeSchemaReady = false;
const ensurePokeSchema = async () => {
  if (pokeSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_pokes (
      user_low_id INT NOT NULL,
      user_high_id INT NOT NULL,
      last_poker_id INT NOT NULL,
      last_poked_id INT NOT NULL,
      poked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_low_id, user_high_id),
      INDEX idx_vine_pokes_recipient (last_poked_id, poked_at),
      INDEX idx_vine_pokes_sender (last_poker_id, poked_at)
    )
  `);
  pokeSchemaReady = true;
};

const ACCOUNT_DELETE_GRACE_DAYS = 10;
const ACCOUNT_DELETE_SWEEP_MS = 60 * 60 * 1000;

const getAccountDeletionDueAt = (deleteRequestedAt) => {
  if (!deleteRequestedAt) return null;
  const dt = new Date(deleteRequestedAt);
  if (Number.isNaN(dt.getTime())) return null;
  dt.setDate(dt.getDate() + ACCOUNT_DELETE_GRACE_DAYS);
  return dt;
};

const collectJsonUrls = (raw) => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter(Boolean);
    return parsed ? [parsed] : [];
  } catch {
    return [raw];
  }
};

const purgeUserAccount = async (userId) => {
  const numericUserId = Number(userId);
  if (!numericUserId) return false;

  const [[user]] = await db.query(
    "SELECT id, avatar_url, banner_url FROM vine_users WHERE id = ? LIMIT 1",
    [numericUserId]
  );
  if (!user) return false;

  const [posts] = await db.query(
    "SELECT id, image_url FROM vine_posts WHERE user_id = ?",
    [numericUserId]
  );
  const [statuses] = await db.query(
    "SELECT media_url FROM vine_statuses WHERE user_id = ?",
    [numericUserId]
  );
  const [submissionFiles] = await db.query(
    `
    SELECT f.file_url
    FROM vine_community_submission_files f
    JOIN vine_community_submissions s ON s.id = f.submission_id
    WHERE s.user_id = ?
    `,
    [numericUserId]
  );
  const [assignmentFiles] = await db.query(
    "SELECT attachment_url FROM vine_community_assignments WHERE creator_id = ? AND attachment_url IS NOT NULL AND attachment_url != ''",
    [numericUserId]
  );
  const [ownedCommunities] = await db.query(
    "SELECT id, avatar_url, banner_url FROM vine_communities WHERE creator_id = ?",
    [numericUserId]
  );

  const urlsToDelete = [
    ...posts.flatMap((row) => collectJsonUrls(row.image_url)),
    ...statuses.map((row) => row.media_url).filter(Boolean),
    ...submissionFiles.map((row) => row.file_url).filter(Boolean),
    ...assignmentFiles.map((row) => row.attachment_url).filter(Boolean),
    ...ownedCommunities.flatMap((row) => [row.avatar_url, row.banner_url].filter(Boolean)),
    ...[user.avatar_url, user.banner_url].filter(Boolean),
  ];
  await Promise.allSettled(Array.from(new Set(urlsToDelete)).map((url) => deleteCloudinaryByUrl(url)));

  const communityIds = ownedCommunities.map((row) => Number(row.id)).filter(Boolean);
  if (communityIds.length) {
    const placeholders = communityIds.map(() => "?").join(", ");
    await db.query(`DELETE FROM vine_community_grade_history WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_assignment_reminders WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_submission_files WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_submission_drafts WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_submissions WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_assignments WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_attendance WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_sessions WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_reports WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_events WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_join_questions WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_rules WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_join_requests WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_community_members WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_scheduled_posts WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_post_tags WHERE post_id IN (SELECT id FROM vine_posts WHERE community_id IN (${placeholders}))`, communityIds).catch(() => {});
    await db.query(`DELETE FROM vine_posts WHERE community_id IN (${placeholders})`, communityIds);
    await db.query(`DELETE FROM vine_communities WHERE id IN (${placeholders})`, communityIds);
  }

  await db.query("DELETE FROM vine_community_grade_history WHERE learner_id = ? OR graded_by = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_assignment_reminders WHERE sent_by = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_submission_files WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_submission_drafts WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_submissions WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_members WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_join_requests WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_sessions WHERE created_by = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_attendance WHERE user_id = ? OR marked_by = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_community_assignments WHERE creator_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_status_views WHERE viewer_id = ? OR user_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_statuses WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query(
    `DELETE FROM vine_profile_media_comments
     WHERE owner_user_id = ?
        OR user_id = ?
        OR parent_comment_id IN (
          SELECT id FROM (
            SELECT id FROM vine_profile_media_comments WHERE owner_user_id = ? OR user_id = ?
          ) AS removed_profile_media_comments
        )`,
    [numericUserId, numericUserId, numericUserId, numericUserId]
  ).catch(() => {});
  await db.query("DELETE FROM vine_comment_likes WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_comments WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_bookmarks WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_likes WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_revines WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_post_tags WHERE tagged_user_id = ? OR post_id IN (SELECT id FROM vine_posts WHERE user_id = ?)", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_posts WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_notifications WHERE user_id = ? OR actor_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_reports WHERE reporter_id = ? OR reported_user_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_user_suspensions WHERE user_id = ? OR created_by = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_blocks WHERE blocker_id = ? OR blocked_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_mutes WHERE muter_id = ? OR muted_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_follows WHERE follower_id = ? OR following_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_follow_requests WHERE requester_id = ? OR target_id = ? OR reviewed_by = ?", [numericUserId, numericUserId, numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_pokes WHERE user_low_id = ? OR user_high_id = ?", [numericUserId, numericUserId]).catch(() => {});
  await db.query(
    `
    DELETE receipt
    FROM vine_message_read_receipts receipt
    JOIN vine_messages message ON message.id = receipt.message_id
    WHERE message.sender_id = ?
    `,
    [numericUserId]
  ).catch(() => {});
  await db.query("DELETE FROM vine_message_read_receipts WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_messages WHERE sender_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_conversation_deletes WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query(
    `
    UPDATE vine_conversation_members promoted
    JOIN (
      SELECT owner_row.conversation_id, MIN(candidate.user_id) AS next_owner_id
      FROM vine_conversation_members owner_row
      JOIN vine_conversation_members candidate
        ON candidate.conversation_id = owner_row.conversation_id
       AND candidate.user_id != owner_row.user_id
       AND candidate.status = 'active'
      WHERE owner_row.user_id = ?
        AND owner_row.role = 'owner'
        AND owner_row.status = 'active'
      GROUP BY owner_row.conversation_id
    ) next_owner
      ON next_owner.conversation_id = promoted.conversation_id
     AND next_owner.next_owner_id = promoted.user_id
    SET promoted.role = 'owner'
    `,
    [numericUserId]
  ).catch(() => {});
  await db.query("DELETE FROM vine_conversation_members WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query(
    `
    DELETE FROM vine_conversations
    WHERE COALESCE(conversation_type, 'direct') = 'direct'
      AND (user1_id = ? OR user2_id = ?)
    `,
    [numericUserId, numericUserId]
  ).catch(() => {});
  await db.query("DELETE FROM vine_user_sessions WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_login_events WHERE user_id = ?", [numericUserId]).catch(() => {});
  await db.query("DELETE FROM vine_users WHERE id = ?", [numericUserId]).catch(() => {});
  return true;
};

const sweepExpiredAccountDeletions = async () => {
  await ensureAdvancedSettingsSchema();
  const [rows] = await db.query(
    `
    SELECT id, delete_requested_at
    FROM vine_users
    WHERE delete_requested_at IS NOT NULL
    `
  );
  for (const row of rows) {
    const dueAt = getAccountDeletionDueAt(row.delete_requested_at);
    if (dueAt && dueAt <= new Date()) {
      await purgeUserAccount(row.id);
    }
  }
};

let communitySchemaReady = false;
const slugifyCommunityName = (value = "") =>
  String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

const ensureCommunitySchema = async () => {
  if (communitySchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  await ensureVinePostSourceSchema();

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_communities (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      slug VARCHAR(80) NOT NULL UNIQUE,
      description VARCHAR(280) NULL,
      avatar_url VARCHAR(500) NULL,
      banner_url VARCHAR(500) NULL,
      banner_offset_y INT NOT NULL DEFAULT 0,
      join_policy VARCHAR(20) NOT NULL DEFAULT 'open',
      post_permission VARCHAR(20) NOT NULL DEFAULT 'mods_only',
      auto_welcome_enabled TINYINT(1) NOT NULL DEFAULT 1,
      welcome_message VARCHAR(280) NULL,
      is_private TINYINT(1) NOT NULL DEFAULT 0,
      creator_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_members (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'member',
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_community_member (community_id, user_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_join_requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      answers_json TEXT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME NULL,
      reviewed_by INT NULL,
      UNIQUE KEY uniq_community_request (community_id, user_id)
    )
  `);

  await ensureScopedCommunityMembershipIndex(dbName, "vine_community_members", "uniq_community_member");
  await ensureScopedCommunityMembershipIndex(
    dbName,
    "vine_community_join_requests",
    "uniq_community_request"
  );

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_rules (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      rule_text VARCHAR(240) NOT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_join_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      question_text VARCHAR(240) NOT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      creator_id INT NOT NULL,
      title VARCHAR(140) NOT NULL,
      description TEXT NULL,
      starts_at DATETIME NOT NULL,
      location VARCHAR(180) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      title VARCHAR(180) NOT NULL,
      starts_at DATETIME NOT NULL,
      ends_at DATETIME NULL,
      notes TEXT NULL,
      created_by INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_sessions_community_time (community_id, starts_at),
      INDEX idx_sessions_creator (created_by)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_attendance (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id INT NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'absent',
      marked_by INT NOT NULL,
      marked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_session_user_attendance (session_id, user_id),
      INDEX idx_attendance_session (session_id),
      INDEX idx_attendance_community_user (community_id, user_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_reports (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      reporter_id INT NOT NULL,
      post_id INT NULL,
      comment_id INT NULL,
      reason VARCHAR(280) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      reviewed_by INT NULL,
      reviewed_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_scheduled_posts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      content TEXT NULL,
      image_url LONGTEXT NULL,
      link_preview LONGTEXT NULL,
      topic_tag VARCHAR(50) NULL,
      run_at DATETIME NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  if (!(await hasIndexNamed(dbName, "vine_scheduled_posts", "idx_vine_scheduled_posts_status_run"))) {
    await db.query(
      "ALTER TABLE vine_scheduled_posts ADD INDEX idx_vine_scheduled_posts_status_run (status, run_at, id)"
    );
  }

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_assignments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      creator_id INT NOT NULL,
      title VARCHAR(160) NOT NULL,
      instructions TEXT NULL,
      assignment_type VARCHAR(20) NOT NULL DEFAULT 'theory',
      attachment_url TEXT NULL,
      attachment_name VARCHAR(255) NULL,
      attachment_mime VARCHAR(120) NULL,
      due_at DATETIME NULL,
      points DECIMAL(8,2) NOT NULL DEFAULT 100.00,
      rubric TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NULL,
      INDEX idx_assignment_community_due (community_id, due_at),
      INDEX idx_assignment_creator (creator_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_submissions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      assignment_id INT NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      content TEXT NULL,
      attachment_url TEXT NULL,
      attachment_name VARCHAR(255) NULL,
      attachment_mime VARCHAR(120) NULL,
      attempt_count INT NOT NULL DEFAULT 1,
      status VARCHAR(20) NOT NULL DEFAULT 'submitted',
      score DECIMAL(6,2) NULL,
      feedback TEXT NULL,
      submitted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      graded_at DATETIME NULL,
      graded_by INT NULL,
      updated_at DATETIME NULL,
      UNIQUE KEY uniq_assignment_submission (assignment_id, user_id),
      INDEX idx_submission_assignment (assignment_id, submitted_at),
      INDEX idx_submission_community_user (community_id, user_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_submission_drafts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      assignment_id INT NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      content TEXT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_assignment_draft_user (assignment_id, user_id),
      INDEX idx_assignment_draft_community_user (community_id, user_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_submission_files (
      id INT AUTO_INCREMENT PRIMARY KEY,
      submission_id INT NOT NULL,
      assignment_id INT NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      file_url TEXT NOT NULL,
      file_name VARCHAR(255) NULL,
      file_mime VARCHAR(120) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_submission_files_submission (submission_id, created_at),
      INDEX idx_submission_files_assignment (assignment_id, community_id),
      INDEX idx_submission_files_user (user_id, created_at)
    )
  `);

  // Grade changes are append-only so owners can always reconstruct who changed
  // a result, what changed, and when it happened.
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_grade_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      assignment_id INT NOT NULL,
      submission_id INT NOT NULL,
      learner_id INT NOT NULL,
      graded_by INT NOT NULL,
      previous_score DECIMAL(6,2) NULL,
      previous_status VARCHAR(20) NULL,
      previous_feedback TEXT NULL,
      new_score DECIMAL(6,2) NULL,
      new_status VARCHAR(20) NOT NULL,
      new_feedback TEXT NULL,
      changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_grade_history_submission (submission_id, changed_at, id),
      INDEX idx_grade_history_assignment (assignment_id, community_id, changed_at),
      INDEX idx_grade_history_learner (learner_id, changed_at)
    )
  `);

  // Existing finalized grades predate the audit table. Preserve their current
  // state as an initial snapshot so the history panel is useful immediately.
  await db.query(`
    INSERT INTO vine_community_grade_history
    (
      community_id, assignment_id, submission_id, learner_id, graded_by,
      previous_score, previous_status, previous_feedback,
      new_score, new_status, new_feedback, changed_at
    )
    SELECT
      s.community_id,
      s.assignment_id,
      s.id,
      s.user_id,
      COALESCE(s.graded_by, a.creator_id),
      NULL,
      'submitted',
      NULL,
      s.score,
      CASE
        WHEN LOWER(COALESCE(s.status, '')) IN ('graded', 'needs_revision', 'missing')
          THEN LOWER(s.status)
        ELSE 'graded'
      END,
      s.feedback,
      COALESCE(s.graded_at, s.updated_at, s.submitted_at, NOW())
    FROM vine_community_submissions s
    JOIN vine_community_assignments a ON a.id = s.assignment_id
    WHERE (
      s.graded_at IS NOT NULL
      OR s.score IS NOT NULL
      OR LOWER(COALESCE(s.status, '')) IN ('graded', 'needs_revision', 'missing')
    )
      AND NOT EXISTS (
        SELECT 1
        FROM vine_community_grade_history h
        WHERE h.submission_id = s.id
      )
  `);

  // One row represents one owner-triggered reminder batch. Besides providing an
  // audit trail, the latest row enforces a short anti-spam cooldown.
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_assignment_reminders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      assignment_id INT NOT NULL,
      sent_by INT NOT NULL,
      recipient_count INT NOT NULL DEFAULT 0,
      sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_assignment_reminder_latest (assignment_id, community_id, sent_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_library (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      uploader_id INT NOT NULL,
      title VARCHAR(180) NOT NULL,
      pdf_url TEXT NOT NULL,
      file_name VARCHAR(255) NULL,
      file_mime VARCHAR(120) NULL,
      folder_path VARCHAR(500) NOT NULL DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_library_community_created (community_id, created_at),
      INDEX idx_library_uploader (uploader_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_library_support_files (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      uploader_id INT NOT NULL,
      title VARCHAR(180) NOT NULL,
      file_url TEXT NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      file_mime VARCHAR(120) NOT NULL,
      file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_library_support_community_created (community_id, created_at),
      INDEX idx_library_support_uploader (uploader_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_library_videos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      uploader_id INT NOT NULL,
      title VARCHAR(180) NOT NULL,
      video_url TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_library_video_community_created (community_id, created_at),
      INDEX idx_library_video_uploader (uploader_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_community_library_video_comments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      video_id INT NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      content VARCHAR(1000) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_library_video_comments_video_created (video_id, created_at),
      INDEX idx_library_video_comments_community_created (community_id, created_at),
      INDEX idx_library_video_comments_user_created (user_id, created_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_eclass_sessions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      community_id INT NOT NULL,
      host_user_id INT NOT NULL,
      title VARCHAR(180) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'live',
      active_slot TINYINT NULL DEFAULT 1,
      started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at DATETIME NULL,
      ended_by INT NULL,
      UNIQUE KEY uniq_vine_eclass_live_community (community_id, active_slot),
      INDEX idx_vine_eclass_community_started (community_id, started_at),
      INDEX idx_vine_eclass_host (host_user_id, started_at),
      INDEX idx_vine_eclass_live_reaper (status, active_slot, started_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_eclass_participants (
      session_id BIGINT UNSIGNED NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      left_at DATETIME NULL,
      is_self_muted TINYINT(1) NOT NULL DEFAULT 1,
      is_muted_by_host TINYINT(1) NOT NULL DEFAULT 0,
      hand_raised TINYINT(1) NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, user_id),
      INDEX idx_vine_eclass_participants_community (community_id, session_id),
      INDEX idx_vine_eclass_participants_user (user_id, joined_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_eclass_messages (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      session_id BIGINT UNSIGNED NOT NULL,
      community_id INT NOT NULL,
      user_id INT NOT NULL,
      content VARCHAR(1200) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_vine_eclass_messages_session (session_id, id),
      INDEX idx_vine_eclass_messages_community (community_id, created_at)
    )
  `);

  const hasCommunityId = await hasColumn(dbName, "vine_posts", "community_id");
  if (!hasCommunityId) {
    await db.query("ALTER TABLE vine_posts ADD COLUMN community_id INT NULL");
  }

  const hasJoinPolicy = await hasColumn(dbName, "vine_communities", "join_policy");
  if (!hasJoinPolicy) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN join_policy VARCHAR(20) NOT NULL DEFAULT 'open'");
  }
  const hasCommunityAvatar = await hasColumn(dbName, "vine_communities", "avatar_url");
  if (!hasCommunityAvatar) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN avatar_url VARCHAR(500) NULL");
  }
  const hasCommunityBanner = await hasColumn(dbName, "vine_communities", "banner_url");
  if (!hasCommunityBanner) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN banner_url VARCHAR(500) NULL");
  }
  const hasCommunityBannerOffset = await hasColumn(dbName, "vine_communities", "banner_offset_y");
  if (!hasCommunityBannerOffset) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN banner_offset_y INT NOT NULL DEFAULT 0");
  }
  const hasPostPermission = await hasColumn(dbName, "vine_communities", "post_permission");
  if (!hasPostPermission) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN post_permission VARCHAR(20) NOT NULL DEFAULT 'mods_only'");
  }
  await db.query("UPDATE vine_communities SET post_permission = 'mods_only'");
  const hasAutoWelcome = await hasColumn(dbName, "vine_communities", "auto_welcome_enabled");
  if (!hasAutoWelcome) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN auto_welcome_enabled TINYINT(1) NOT NULL DEFAULT 1");
  }
  const hasWelcomeMessage = await hasColumn(dbName, "vine_communities", "welcome_message");
  if (!hasWelcomeMessage) {
    await db.query("ALTER TABLE vine_communities ADD COLUMN welcome_message VARCHAR(280) NULL");
  }
  const hasAnswersJson = await hasColumn(dbName, "vine_community_join_requests", "answers_json");
  if (!hasAnswersJson) {
    await db.query("ALTER TABLE vine_community_join_requests ADD COLUMN answers_json TEXT NULL");
  }
  const hasPinned = await hasColumn(dbName, "vine_posts", "is_community_pinned");
  if (!hasPinned) {
    await db.query("ALTER TABLE vine_posts ADD COLUMN is_community_pinned TINYINT(1) NOT NULL DEFAULT 0");
  }
  const hasPinnedAt = await hasColumn(dbName, "vine_posts", "community_pinned_at");
  if (!hasPinnedAt) {
    await db.query("ALTER TABLE vine_posts ADD COLUMN community_pinned_at DATETIME NULL");
  }
  const hasPinnedBy = await hasColumn(dbName, "vine_posts", "community_pinned_by");
  if (!hasPinnedBy) {
    await db.query("ALTER TABLE vine_posts ADD COLUMN community_pinned_by INT NULL");
  }
  const hasTopicTag = await hasColumn(dbName, "vine_posts", "topic_tag");
  if (!hasTopicTag) {
    await db.query("ALTER TABLE vine_posts ADD COLUMN topic_tag VARCHAR(50) NULL");
  }

  await ensureColumnExists(dbName, "vine_community_assignments", "rubric", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_community_assignments", "attachment_url", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_community_assignments", "attachment_name", "VARCHAR(255) NULL");
  await ensureColumnExists(dbName, "vine_community_assignments", "attachment_mime", "VARCHAR(120) NULL");
  await ensureColumnExists(dbName, "vine_community_assignments", "assignment_type", "VARCHAR(20) NOT NULL DEFAULT 'theory'");
  await ensureColumnExists(dbName, "vine_community_library", "file_name", "VARCHAR(255) NULL");
  await ensureColumnExists(dbName, "vine_community_library", "file_mime", "VARCHAR(120) NULL");
  await ensureColumnExists(dbName, "vine_community_library", "folder_path", "VARCHAR(500) NOT NULL DEFAULT ''");
  try {
    await db.query(
      "ALTER TABLE vine_community_assignments MODIFY COLUMN points DECIMAL(8,2) NOT NULL DEFAULT 100.00"
    );
  } catch (err) {
    console.warn("Community assignments points type migration skipped:", err?.message || err);
  }
  await ensureColumnExists(dbName, "vine_community_submissions", "status", "VARCHAR(20) NOT NULL DEFAULT 'submitted'");
  await ensureColumnExists(dbName, "vine_community_submissions", "attempt_count", "INT NOT NULL DEFAULT 1");
  await ensureColumnExists(dbName, "vine_community_submissions", "score", "DECIMAL(6,2) NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "feedback", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "graded_at", "DATETIME NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "graded_by", "INT NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "attachment_url", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "attachment_name", "VARCHAR(255) NULL");
  await ensureColumnExists(dbName, "vine_community_submissions", "attachment_mime", "VARCHAR(120) NULL");

  const communityIndexes = [
    ["vine_eclass_sessions", "idx_vine_eclass_live_reaper", ["status", "active_slot", "started_at"]],
    ["vine_community_members", "idx_comm_members_community_role_user", ["community_id", "role", "user_id"]],
    ["vine_community_sessions", "idx_comm_sessions_community_start_end", ["community_id", "starts_at", "ends_at"]],
    ["vine_community_attendance", "idx_comm_attendance_session_status", ["session_id", "status"]],
    ["vine_community_attendance", "idx_comm_attendance_community_user_status", ["community_id", "user_id", "status"]],
    ["vine_community_assignments", "idx_comm_assignments_community_created", ["community_id", "created_at"]],
    ["vine_community_assignments", "idx_comm_assignments_community_type_due", ["community_id", "assignment_type", "due_at"]],
    ["vine_community_submissions", "idx_comm_submissions_community_assignment_submitted", ["community_id", "assignment_id", "submitted_at"]],
    ["vine_community_submissions", "idx_comm_submissions_user_assignment", ["user_id", "assignment_id"]],
    ["vine_community_submissions", "idx_comm_submissions_community_graded", ["community_id", "graded_at"]],
    ["vine_community_submission_drafts", "idx_comm_submission_drafts_community_assignment_user", ["community_id", "assignment_id", "user_id"]],
    ["vine_community_submission_files", "idx_comm_submission_files_assignment_submission_created", ["assignment_id", "submission_id", "created_at"]],
    ["vine_community_library", "idx_comm_library_community_created_id", ["community_id", "created_at", "id"]],
    ["vine_community_library_videos", "idx_comm_library_videos_community_created_id", ["community_id", "created_at", "id"]],
    ["vine_community_library_video_comments", "idx_comm_library_video_comments_video_created_id", ["video_id", "created_at", "id"]],
  ];
  for (const [tableName, indexName, columns] of communityIndexes) {
    try {
      await ensureIndexExists(dbName, tableName, indexName, columns);
    } catch (err) {
      console.warn(`Community index ensure skipped for ${tableName}.${indexName}:`, err?.message || err);
    }
  }

  communitySchemaReady = true;
};

let moderationSchemaReady = false;
const ensureColumnExists = async (dbName, tableName, columnName, definitionSql) => {
  const exists = await hasColumn(dbName, tableName, columnName);
  if (exists) return;
  await db.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql}`);
};

const ensureModerationSchema = async () => {
  if (moderationSchemaReady) return;

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_reports (
      id INT AUTO_INCREMENT PRIMARY KEY,
      reporter_id INT NOT NULL,
      reported_user_id INT NULL,
      post_id INT NULL,
      comment_id INT NULL,
      reason TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      reviewed_by INT NULL,
      reviewed_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_reports_status_created (status, created_at),
      INDEX idx_reports_post (post_id),
      INDEX idx_reports_comment (comment_id),
      INDEX idx_reports_reported_user (reported_user_id)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_user_suspensions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      scope VARCHAR(30) NOT NULL DEFAULT 'all',
      reason TEXT NULL,
      starts_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ends_at DATETIME NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_susp_user_active (user_id, is_active, starts_at, ends_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_appeals (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      message TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      reviewed_by INT NULL,
      reviewed_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_appeals_status_created (status, created_at),
      INDEX idx_appeals_user (user_id)
    )
  `);

  const dbName = await getDbName();
  if (dbName) {
    // Backfill missing columns for pre-existing moderation tables.
    await ensureColumnExists(dbName, "vine_reports", "reporter_id", "INT NOT NULL");
    await ensureColumnExists(dbName, "vine_reports", "reported_user_id", "INT NULL");
    await ensureColumnExists(dbName, "vine_reports", "post_id", "INT NULL");
    await ensureColumnExists(dbName, "vine_reports", "comment_id", "INT NULL");
    await ensureColumnExists(dbName, "vine_reports", "reason", "TEXT NOT NULL");
    await ensureColumnExists(dbName, "vine_reports", "status", "VARCHAR(20) NOT NULL DEFAULT 'open'");
    await ensureColumnExists(dbName, "vine_reports", "reviewed_by", "INT NULL");
    await ensureColumnExists(dbName, "vine_reports", "reviewed_at", "DATETIME NULL");
    await ensureColumnExists(dbName, "vine_reports", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

    await ensureColumnExists(dbName, "vine_user_suspensions", "user_id", "INT NOT NULL");
    await ensureColumnExists(dbName, "vine_user_suspensions", "scope", "VARCHAR(30) NOT NULL DEFAULT 'all'");
    await ensureColumnExists(dbName, "vine_user_suspensions", "reason", "TEXT NULL");
    await ensureColumnExists(dbName, "vine_user_suspensions", "starts_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
    await ensureColumnExists(dbName, "vine_user_suspensions", "ends_at", "DATETIME NULL");
    await ensureColumnExists(dbName, "vine_user_suspensions", "is_active", "TINYINT(1) NOT NULL DEFAULT 1");
    await ensureColumnExists(dbName, "vine_user_suspensions", "created_by", "INT NOT NULL");
    await ensureColumnExists(dbName, "vine_user_suspensions", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

    await ensureColumnExists(dbName, "vine_appeals", "user_id", "INT NOT NULL");
    await ensureColumnExists(dbName, "vine_appeals", "message", "TEXT NOT NULL");
    await ensureColumnExists(dbName, "vine_appeals", "status", "VARCHAR(20) NOT NULL DEFAULT 'open'");
    await ensureColumnExists(dbName, "vine_appeals", "reviewed_by", "INT NULL");
    await ensureColumnExists(dbName, "vine_appeals", "reviewed_at", "DATETIME NULL");
    await ensureColumnExists(dbName, "vine_appeals", "created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

    await ensureColumnExists(dbName, "vine_notifications", "meta_json", "LONGTEXT NULL");
  }

  moderationSchemaReady = true;
};

let pollSchemaReady = false;
const ensurePollSchema = async () => {
  if (pollSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_polls (
      id INT AUTO_INCREMENT PRIMARY KEY,
      post_id INT NOT NULL UNIQUE,
      question VARCHAR(240) NOT NULL,
      expires_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_poll_post (post_id)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_poll_options (
      id INT AUTO_INCREMENT PRIMARY KEY,
      poll_id INT NOT NULL,
      option_text VARCHAR(180) NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_poll_option_poll (poll_id, position)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_poll_votes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      poll_id INT NOT NULL,
      option_id INT NOT NULL,
      user_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_poll_vote_user (poll_id, user_id),
      INDEX idx_poll_vote_poll_option (poll_id, option_id),
      INDEX idx_poll_vote_user (user_id)
    )
  `);
  pollSchemaReady = true;
};

let postReactionSchemaReady = false;
const normalizePostReaction = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (["love", "happy", "sad", "care", "like"].includes(normalized)) return normalized;
  return "like";
};

const ensurePostReactionSchema = async () => {
  if (postReactionSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  await ensureColumnExists(
    dbName,
    "vine_likes",
    "reaction",
    "VARCHAR(20) NOT NULL DEFAULT 'like'"
  );
  postReactionSchemaReady = true;
};

let commentReactionSchemaReady = false;
const normalizeCommentReaction = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (["love", "happy", "sad", "care", "like"].includes(normalized)) return normalized;
  return "like";
};

const ensureCommentReactionSchema = async () => {
  if (commentReactionSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;
  await ensureColumnExists(
    dbName,
    "vine_comment_likes",
    "reaction",
    "VARCHAR(20) NOT NULL DEFAULT 'like'"
  );
  commentReactionSchemaReady = true;
};

let statusSchemaReady = false;
const ensureStatusSchema = async () => {
  if (statusSchemaReady) return;
  const dbName = await getDbName();
  if (!dbName) return;

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_statuses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      text_content VARCHAR(500) NOT NULL,
      media_url TEXT NULL,
      media_type VARCHAR(20) NULL,
      bg_color VARCHAR(30) NOT NULL DEFAULT '#0f766e',
      is_deleted TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      INDEX idx_status_user_created (user_id, created_at),
      INDEX idx_status_expires (expires_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_status_views (
      id INT AUTO_INCREMENT PRIMARY KEY,
      status_id INT NOT NULL,
      viewer_id INT NOT NULL,
      viewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_status_view (status_id, viewer_id),
      INDEX idx_status_viewer (viewer_id, viewed_at)
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_status_reactions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      status_id INT NOT NULL,
      user_id INT NOT NULL,
      reaction VARCHAR(20) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_status_reaction (status_id, user_id),
      INDEX idx_status_reactions_status (status_id, reaction)
    )
  `);

  await ensureColumnExists(dbName, "vine_statuses", "media_url", "TEXT NULL");
  await ensureColumnExists(dbName, "vine_statuses", "media_type", "VARCHAR(20) NULL");

  statusSchemaReady = true;
};

let newsSchemaReady = false;
const ensureNewsSchema = async () => {
  if (newsSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_news_ingest (
      id INT AUTO_INCREMENT PRIMARY KEY,
      source VARCHAR(80) NOT NULL,
      external_id CHAR(64) NOT NULL,
      title VARCHAR(280) NOT NULL,
      article_url TEXT NOT NULL,
      published_at DATETIME NULL,
      post_id INT NULL,
      ingested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_news_external (external_id),
      INDEX idx_news_ingested (ingested_at),
      INDEX idx_news_source (source, ingested_at)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_news_settings (
      id TINYINT PRIMARY KEY,
      timezone VARCHAR(80) NOT NULL,
      daily_hour TINYINT NOT NULL DEFAULT 12,
      daily_minute TINYINT NOT NULL DEFAULT 0,
      allowed_weekdays VARCHAR(64) NULL,
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  newsSchemaReady = true;
};

// Vine Arcade automation is deliberately separate from Vine News.  Guardian
// remains a moderation identity, News remains editorial, and Arcade owns game
// milestones and lightweight product/community promos.
const ARCADE_PROMO_TEMPLATES = [
  {
    key: "games",
    text: "🎮 Vine Games are live. Slice fruit, dodge bombs, build a garden, and climb the arcade leaderboard. Play now at /vine/games",
    bgColor: "#124b38",
    imageUrl: "/public/vine-arcade-promo.svg",
  },
  {
    key: "communities",
    text: "🌱 Find your people in Vine Communities. Join a class, club, or conversation and keep the good energy moving across Vine.",
    bgColor: "#155e4b",
  },
  {
    key: "conversations",
    text: "💬 Start a conversation on Vine. Message a friend, open a community chat, and share what you are building together.",
    bgColor: "#1e4d68",
  },
  {
    key: "shop",
    text: "🛍️ Your arcade progress can become Vine Cash. Open Vine Games → Vine Shop to see power-ups, cosmetics, and new ways to play.",
    bgColor: "#5a3d72",
  },
];
const ARCADE_PROMO_INTERVAL_MINUTES = Math.max(
  30,
  Number.parseInt(process.env.VINE_ARCADE_PROMO_INTERVAL_MINUTES || "360", 10) || 360
);
const ARCADE_GAME_LABELS = {
  word: "Vine Word",
  memory: "Memory Garden",
  runner: "Vine Runner",
  merge: "Vine Merge",
  scramble: "Word Scramble",
  warfare: "Vine Warfare",
  garden: "Garden Builder",
  slice: "Fruit Slice",
  survival: "SPESS Survival",
  stack: "Vine Stack",
  hoops: "Vine Hoops",
  blocks: "Vine Blocks",
};
let arcadeAutomationSchemaReady = false;
let arcadePromoInFlight = false;
let arcadePromoLastRunAt = 0;

const ensureArcadeAutomationSchema = async () => {
  if (arcadeAutomationSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_arcade_broadcasts (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_key VARCHAR(190) NOT NULL,
      event_type VARCHAR(30) NOT NULL,
      channel VARCHAR(20) NOT NULL DEFAULT 'status',
      content VARCHAR(500) NOT NULL,
      source_user_id INT NULL,
      source_game VARCHAR(30) NULL,
      source_score BIGINT NULL,
      status_id INT NULL,
      post_id INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_vine_arcade_broadcast (event_key, channel),
      INDEX idx_vine_arcade_broadcast_type_created (event_type, created_at),
      INDEX idx_vine_arcade_broadcast_user_game (source_user_id, source_game, created_at)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_arcade_rank_snapshots (
      place INT PRIMARY KEY,
      user_id INT NOT NULL,
      username VARCHAR(80) NOT NULL,
      display_name VARCHAR(160) NULL,
      score BIGINT NOT NULL DEFAULT 0,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const dbName = await getDbName();
  await ensureColumnExists(dbName, "vine_arcade_broadcasts", "post_id", "INT NULL");
  await ensureColumnExists(dbName, "vine_arcade_broadcasts", "image_url", "VARCHAR(1000) NULL");
  await ensureColumnExists(dbName, "vine_arcade_broadcasts", "mentions_notified_at", "DATETIME NULL");
  arcadeAutomationSchemaReady = true;
};

const getOrCreateArcadeBotUserId = async () => {
  const botUsername = (process.env.VINE_ARCADE_BOT_USERNAME || "vine_arcade").trim().toLowerCase();
  const [[existing]] = await db.query(
    "SELECT id FROM vine_users WHERE username = ? LIMIT 1",
    [botUsername]
  );
  if (existing?.id) {
    // Backfill the gold Arcade badge for accounts created before this badge
    // type was introduced.
    await db.query(
      "UPDATE vine_users SET display_name = 'Vine Arcade', is_verified = 1, badge_type = 'arcade' WHERE id = ?",
      [existing.id]
    );
    return Number(existing.id);
  }

  // Do not commit a production password to source. Set VINE_ARCADE_BOT_PASSWORD
  // in Railway (or another secret manager) if the account should be loginable;
  // otherwise it receives a random password and remains automation-only.
  const configuredPassword = String(process.env.VINE_ARCADE_BOT_PASSWORD || "").trim();
  const passwordSeed = configuredPassword || `vine-arcade-${crypto.randomBytes(32).toString("hex")}`;
  const hash = await bcrypt.hash(passwordSeed, 10);
  const [inserted] = await db.query(
    `
    INSERT INTO vine_users (username, display_name, password_hash, bio, is_verified, badge_type, is_admin)
    VALUES (?, 'Vine Arcade', ?, 'Automated Vine Games announcements, milestones, and community promos.', 1, 'arcade', 0)
    `,
    [botUsername, hash]
  );
  return Number(inserted.insertId);
};

const deliverArcadePostMentions = async ({ postId, botUserId, content }) => {
  const safePostId = Number(postId || 0);
  const postContent = String(content || "").slice(0, 1900);
  const mentions = extractMentions(postContent);
  if (!safePostId || !botUserId || !mentions.length) {
    return { succeeded: true, notifiedCount: 0 };
  }

  // Tag indexing and notification delivery are intentionally independent. A
  // tag-table migration issue must not prevent the notification inbox from
  // receiving a mention, and vice versa.
  try {
    await syncPostTagLinks({ postId: safePostId, actorId: botUserId, content: postContent });
  } catch (tagErr) {
    console.warn("Vine Arcade tag indexing skipped:", tagErr?.message || tagErr);
  }

  try {
    const notifiedCount = await notifyMentions({
      mentions,
      actorId: botUserId,
      postId: safePostId,
      commentId: null,
      type: "mention_post",
      // Boot backfills can revisit a broadcast after a deploy. Never duplicate
      // the same bot mention in a player's inbox.
      dedupe: true,
    });
    return { succeeded: true, notifiedCount };
  } catch (notificationErr) {
    console.warn("Vine Arcade mention notifications skipped:", notificationErr?.message || notificationErr);
    return { succeeded: false, notifiedCount: 0 };
  }
};

const formatArcadeAnnouncementScore = (value) =>
  Math.max(0, Number(value || 0)).toLocaleString("en-US");

const loadPublicArcadeLeaderboard = async (limit = 20) => {
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 20));
  const scoreSelectWithId = ARCADE_SCORE_SELECT.replace("SELECT u.username", "SELECT u.id, u.username");
  const [rows] = await db.query(`
    ${scoreSelectWithId}
    WHERE ${ARCADE_TOTAL_SQL} > 0
      AND COALESCE(u.is_private, 0) = 0
      AND COALESCE(u.hide_from_search, 0) = 0
      AND u.deactivated_at IS NULL
    ORDER BY score DESC, u.id ASC
    LIMIT ${safeLimit}
  `);
  return (rows || []).map((row, index) => ({
    place: index + 1,
    user_id: Number(row.id || 0),
    username: String(row.username || "").trim().slice(0, 80),
    display_name: String(row.display_name || row.username || "Vine player").trim().slice(0, 160),
    score: Number(row.score || 0),
  }));
};

const getArcadeWeekKey = (date = new Date()) => {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = monday.getUTCDay();
  monday.setUTCDate(monday.getUTCDate() + (day === 0 ? -6 : 1 - day));
  return monday.toISOString().slice(0, 10);
};

const refreshArcadeRankSnapshot = async (leaderboard) => {
  await db.query("DELETE FROM vine_arcade_rank_snapshots");
  if (!leaderboard.length) return;
  await db.query(
    `INSERT INTO vine_arcade_rank_snapshots (place, user_id, username, display_name, score, updated_at) VALUES ?`,
    [leaderboard.map((row) => [row.place, row.user_id, row.username, row.display_name, row.score, new Date()])]
  );
};

const announceArcadeLeaderboardOvertake = async ({ userId, displayName, username } = {}) => {
  const numericUserId = Number(userId || 0);
  if (!numericUserId) return;
  const leaderboard = await loadPublicArcadeLeaderboard(20);
  const current = leaderboard.find((row) => row.user_id === numericUserId);
  const [previousRows] = await db.query(
    "SELECT place, user_id, username, display_name, score FROM vine_arcade_rank_snapshots ORDER BY place ASC"
  );
  const previous = (previousRows || []).find((row) => Number(row.user_id) === numericUserId);
  if (current && previous && current.place < Number(previous.place)) {
    const passed = (previousRows || []).find(
      (row) => Number(row.place) === current.place && Number(row.user_id) !== numericUserId
    );
    if (passed?.username) {
      await publishArcadeStatus({
        eventKey: `arcade-overtake:${numericUserId}:${current.place}:${passed.user_id}:${current.score}`,
        eventType: "overtake",
        content: `🚀 ${displayName} (@${username}) has overtaken ${passed.display_name || passed.username} (@${passed.username}) for #${current.place} on the Vine Arcade leaderboard!`,
        bgColor: "#263b69",
      });
    }
  }
  await refreshArcadeRankSnapshot(leaderboard);
};

const announceArcadeApproachingLevel = async ({
  userId,
  displayName,
  username,
  game,
  gameLabel,
  level,
  score,
} = {}) => {
  const numericUserId = Number(userId || 0);
  const numericLevel = Number(level || 0);
  if (!numericUserId || !game || !Number.isSafeInteger(numericLevel) || numericLevel < 2) return;

  // The saved checkpoint is the level the player has reached. Celebrate the
  // next level once, so repeated autosaves do not flood the feed.
  const nextLevel = numericLevel + 1;
  await publishArcadeStatus({
    eventKey: `arcade-approaching-level:${numericUserId}:${game}:${nextLevel}`,
    eventType: "approaching_level",
    content: `🔥 ${displayName} (@${username}) is about to reach Level ${nextLevel} in ${gameLabel}!`,
    bgColor: "#155e4b",
    sourceUserId: numericUserId,
    sourceGame: game,
    sourceScore: Number(score || 0),
  });
};

const triggerArcadeWeeklyLeaderboardIfDue = async () => {
  const now = new Date();
  if (now.getUTCDay() !== 1) return;
  await ensureArcadeAutomationSchema();
  const previousWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const weekKey = getArcadeWeekKey(previousWeek);
  const leaderboard = await loadPublicArcadeLeaderboard(10);
  if (!leaderboard.length) return;
  const lines = leaderboard.map(
    // Keep all ten tagged handles inside the existing 500-character status
    // limit while preserving a readable name beside each one.
    (row) => `${row.place}. ${row.display_name.slice(0, 14)} (@${row.username.slice(0, 20)})`
  );
  await publishArcadeStatus({
    eventKey: `arcade-weekly-leaderboard:${weekKey}`,
    eventType: "weekly_leaderboard",
    content: `🏆 Vine Arcade weekly leaderboard\n${lines.join("\n")}`.slice(0, 500),
    bgColor: "#4b3b16",
  });
};

const publishArcadeStatus = async ({
  eventKey,
  eventType,
  content,
  bgColor = "#124b38",
  imageUrl = null,
  sourceUserId = null,
  sourceGame = null,
  sourceScore = null,
}) => {
  if (!eventKey || !content) return null;
  await ensureStatusSchema();
  await ensureArcadeAutomationSchema();
  const botUserId = await getOrCreateArcadeBotUserId();
  const [claim] = await db.query(
    `
    INSERT IGNORE INTO vine_arcade_broadcasts
      (event_key, event_type, channel, content, image_url, source_user_id, source_game, source_score)
    VALUES (?, ?, 'status', ?, ?, ?, ?, ?)
    `,
    [eventKey, eventType || "promo", String(content).slice(0, 500), imageUrl || null, sourceUserId, sourceGame, sourceScore]
  );
  if (!Number(claim?.affectedRows || 0)) return null;

  let statusId = null;
  let postId = null;
  try {
    const [statusResult] = await db.query(
      `
      INSERT INTO vine_statuses (user_id, text_content, media_url, media_type, bg_color, expires_at)
      VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))
      `,
      [
        botUserId,
        String(content).slice(0, 500),
        imageUrl || null,
        imageUrl ? "image" : null,
        String(bgColor || "#124b38").slice(0, 30),
      ]
    );
    statusId = Number(statusResult.insertId || 0);
    const [postResult] = await db.query(
      `
      INSERT INTO vine_posts (user_id, content, image_url)
      VALUES (?, ?, ?)
      `,
      [botUserId, String(content).slice(0, 1900), imageUrl ? JSON.stringify([imageUrl]) : null]
    );
    postId = Number(postResult.insertId || 0);
    await db.query(
      "UPDATE vine_arcade_broadcasts SET status_id = ?, post_id = ? WHERE event_key = ? AND channel = 'status'",
      [statusId, postId, eventKey]
    );
    const mentionDelivery = await deliverArcadePostMentions({ postId, botUserId, content });
    if (mentionDelivery.succeeded) {
      await db.query(
        "UPDATE vine_arcade_broadcasts SET mentions_notified_at = NOW() WHERE event_key = ? AND channel = 'status'",
        [eventKey]
      );
    }
    emitVineStatusUpdated({ type: "created", statusId, userId: botUserId });
    emitVineFeedUpdated({ type: "post_created", postId, authorId: botUserId });
    return statusId;
  } catch (err) {
    if (statusId) await db.query("DELETE FROM vine_statuses WHERE id = ?", [statusId]).catch(() => {});
    if (postId) await db.query("DELETE FROM vine_posts WHERE id = ?", [postId]).catch(() => {});
    await db.query(
      "DELETE FROM vine_arcade_broadcasts WHERE event_key = ? AND channel = 'status' AND status_id IS NULL",
      [eventKey]
    ).catch(() => {});
    throw err;
  }
};

const publishArcadeWelcomeAnnouncement = async ({ userId } = {}) => {
  const numericUserId = Number(userId || 0);
  if (!numericUserId) return;
  await ensureArcadeAutomationSchema();
  const [[user]] = await db.query(
    `
    SELECT username, display_name, is_private, hide_from_search, show_last_active, deactivated_at
    FROM vine_users
    WHERE id = ?
    LIMIT 1
    `,
    [numericUserId]
  );
  if (
    !user ||
    user.deactivated_at ||
    Number(user.is_private || 0) ||
    Number(user.hide_from_search || 0) ||
    Number(user.show_last_active ?? 1) === 0
  ) return;

  const displayName = String(user.display_name || user.username || "Vine player").trim();
  const username = String(user.username || "").trim();
  await publishArcadeStatus({
    eventKey: `arcade-welcome:${numericUserId}`,
    eventType: "welcome",
    content: `🌿 Welcome to Vine Games, ${displayName} (@${username})! Your Arcade journey starts here. Play a game, earn points, and climb the leaderboard.`,
    bgColor: "#155e4b",
    sourceUserId: numericUserId,
  });
};

const publishArcadeProgressAnnouncement = async ({ userId, game, score, level } = {}) => {
  const numericUserId = Number(userId || 0);
  if (!numericUserId) return;
  await ensureArcadeAutomationSchema();
  let resolvedLevel = Number.isSafeInteger(level) && level > 0 ? level : null;
  if (!resolvedLevel && game === "slice") {
    const [[progressRow]] = await db.query(
      "SELECT game_state FROM vine_game_arcade_progress WHERE user_id = ? AND game = 'slice' LIMIT 1",
      [numericUserId]
    );
    try {
      const savedLevel = Number(JSON.parse(progressRow?.game_state || "{}").level || 0);
      if (Number.isSafeInteger(savedLevel) && savedLevel > 0) resolvedLevel = savedLevel;
    } catch {
      resolvedLevel = null;
    }
  }
  const [[user]] = await db.query(
    `
    SELECT username, display_name, is_private, hide_from_search, show_last_active, deactivated_at
    FROM vine_users
    WHERE id = ?
    LIMIT 1
    `,
    [numericUserId]
  );
  if (
    !user ||
    user.deactivated_at ||
    Number(user.is_private || 0) ||
    Number(user.hide_from_search || 0) ||
    Number(user.show_last_active ?? 1) === 0
  ) return;

  const [[totalRow]] = await db.query(
    "SELECT COALESCE(SUM(points), 0) AS total FROM vine_arcade_totals WHERE user_id = ?",
    [numericUserId]
  );
  const total = Number(totalRow?.total || 0);
  const displayName = String(user.display_name || user.username || "A Vine player").trim();
  const username = String(user.username || "").trim();
  const gameLabel = ARCADE_GAME_LABELS[game] || "Vine Games";
  const numericScore = Number(score || 0);
  const levelText = resolvedLevel ? ` at Level ${resolvedLevel}` : "";

  await announceArcadeLeaderboardOvertake({ userId: numericUserId, displayName, username });
  await announceArcadeApproachingLevel({
    userId: numericUserId,
    displayName,
    username,
    game,
    gameLabel,
    level: resolvedLevel,
    score: numericScore,
  });

  // Celebrate a meaningful personal score without posting every incremental
  // save. A player can earn another announcement after a 250-point jump and a
  // six-hour cooldown for the same game.
  if (numericScore >= 100 && game) {
    const [[lastHigh]] = await db.query(
      `
      SELECT source_score, created_at
      FROM vine_arcade_broadcasts
      WHERE event_type = 'high_score'
        AND source_user_id = ?
        AND source_game = ?
      ORDER BY id DESC
      LIMIT 1
      `,
      [numericUserId, game]
    );
    const lastScore = Number(lastHigh?.source_score || 0);
    const ageMs = lastHigh?.created_at ? Date.now() - new Date(lastHigh.created_at).getTime() : Infinity;
    if (!lastHigh || (numericScore >= lastScore + 250 && ageMs >= 6 * 60 * 60 * 1000)) {
      await publishArcadeStatus({
        eventKey: `high-score:${numericUserId}:${game}:${numericScore}`,
        eventType: "high_score",
        content: `🏆 ${displayName} (@${username}) just scored ${formatArcadeAnnouncementScore(numericScore)} in ${gameLabel}${levelText}. Keep grinding in Vine Games!`,
        bgColor: "#4b3b16",
        sourceUserId: numericUserId,
        sourceGame: game,
        sourceScore: numericScore,
      });
    }
  }

  // The first public milestone is 10,000 lifetime arcade points. If a player
  // jumps across multiple milestones in one save, announce the latest one only.
  const milestone = Math.floor(total / 10_000) * 10_000;
  if (milestone >= 10_000) {
    await publishArcadeStatus({
      eventKey: `arcade-milestone:${numericUserId}:${milestone}`,
      eventType: "milestone",
      content: `🎉 ${displayName} (@${username}) reached ${formatArcadeAnnouncementScore(milestone)} lifetime Vine Arcade points!`,
      bgColor: "#3f2f63",
      sourceUserId: numericUserId,
      sourceGame: game || null,
      sourceScore: total,
    });
  }
};

const triggerArcadePromoIfDue = async ({ force = false } = {}) => {
  if (!force && arcadePromoInFlight) return;
  const now = Date.now();
  const intervalMs = ARCADE_PROMO_INTERVAL_MINUTES * 60 * 1000;
  if (!force && now - arcadePromoLastRunAt < intervalMs) return;
  arcadePromoInFlight = true;
  arcadePromoLastRunAt = now;
  try {
    await ensureArcadeAutomationSchema();
    const [[last]] = await db.query(
      `
      SELECT created_at
      FROM vine_arcade_broadcasts
      WHERE event_type = 'promo' AND channel = 'status'
      ORDER BY id DESC
      LIMIT 1
      `
    );
    // The database check survives process restarts. `force` bypasses only the
    // in-memory ticker guard; it must not create a duplicate status after every
    // deployment.
    if (last?.created_at && now - new Date(last.created_at).getTime() < intervalMs) return;
    const [[countRow]] = await db.query(
      "SELECT COUNT(*) AS total FROM vine_arcade_broadcasts WHERE event_type = 'promo' AND channel = 'status'"
    );
    const promo = ARCADE_PROMO_TEMPLATES[Number(countRow?.total || 0) % ARCADE_PROMO_TEMPLATES.length];
    const slot = Math.floor(now / intervalMs);
    await publishArcadeStatus({
      eventKey: `arcade-promo:${slot}:${promo.key}`,
      eventType: "promo",
      content: promo.text,
      bgColor: promo.bgColor,
      imageUrl: promo.imageUrl || null,
    });
  } catch (err) {
    console.error("Vine Arcade promo sweep error:", err?.message || err);
  } finally {
    arcadePromoInFlight = false;
  }
};

const backfillArcadeFeedPosts = async () => {
  await ensureArcadeAutomationSchema();
  // Give earlier game-promo posts the same poster as new broadcasts after the
  // image column is introduced. This keeps the feed visually consistent.
  await db.query(
    `
    UPDATE vine_arcade_broadcasts
    SET image_url = ?
    WHERE event_type = 'promo'
      AND content LIKE ?
      AND (
        image_url IS NULL
        OR image_url = ''
        OR image_url LIKE '%/vine-arcade-promo.svg%'
      )
    `,
    ["/public/vine-arcade-promo.svg", "%Vine Games are live%"]
  );
  // Older broadcasts and their feed/status records used the frontend-only
  // path. Move them to the backend public asset so profile pages and feed
  // cards resolve the image through the API origin as well.
  await db.query(
    `
    UPDATE vine_posts
    SET image_url = REPLACE(image_url, ?, ?)
    WHERE image_url LIKE ?
    `,
    ["/vine-arcade-promo.svg", "/public/vine-arcade-promo.svg", "%/vine-arcade-promo.svg%"]
  );
  await db.query(
    `
    UPDATE vine_statuses
    SET media_url = REPLACE(media_url, ?, ?)
    WHERE media_url LIKE ?
    `,
    ["/vine-arcade-promo.svg", "/public/vine-arcade-promo.svg", "%/vine-arcade-promo.svg%"]
  );
  await db.query(
    `
    UPDATE vine_posts p
    INNER JOIN vine_arcade_broadcasts b ON b.post_id = p.id
    SET p.image_url = JSON_ARRAY(b.image_url)
    WHERE b.event_type = 'promo'
      AND b.image_url IS NOT NULL
      AND b.image_url != ''
      AND (p.image_url IS NULL OR p.image_url = '')
    `
  );
  const botUserId = await getOrCreateArcadeBotUserId();
  const [rows] = await db.query(
    `
    SELECT id, content, created_at, post_id
    FROM vine_arcade_broadcasts
    WHERE channel = 'status'
      AND status_id IS NOT NULL
      AND mentions_notified_at IS NULL
    ORDER BY id ASC
    LIMIT 100
    `
  );
  for (const row of rows || []) {
    try {
      let postId = Number(row.post_id || 0);
      if (!postId) {
        const [postResult] = await db.query(
          "INSERT INTO vine_posts (user_id, content, created_at) VALUES (?, ?, ?)",
          [botUserId, String(row.content || "").slice(0, 1900), row.created_at]
        );
        postId = Number(postResult.insertId || 0);
        await db.query(
          "UPDATE vine_arcade_broadcasts SET post_id = ? WHERE id = ? AND post_id IS NULL",
          [postId, row.id]
        );
        emitVineFeedUpdated({ type: "post_created", postId, authorId: botUserId });
      }

      const mentionDelivery = await deliverArcadePostMentions({
        postId,
        botUserId,
        content: row.content,
      });
      if (mentionDelivery.succeeded) {
        await db.query(
          "UPDATE vine_arcade_broadcasts SET mentions_notified_at = NOW() WHERE id = ? AND mentions_notified_at IS NULL",
          [row.id]
        );
      }
    } catch (err) {
      console.warn("Vine Arcade feed backfill skipped:", err?.message || err);
    }
  }
};

let birthdayBroadcastSchemaReady = false;
const ensureBirthdayBroadcastSchema = async () => {
  if (birthdayBroadcastSchemaReady) return;
  await ensureProfileAboutSchema();
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_birthday_notices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      birthday_user_id INT NOT NULL,
      day_key VARCHAR(10) NOT NULL,
      notified_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_vine_birthday_notice_user_day (birthday_user_id, day_key),
      INDEX idx_vine_birthday_notice_day (day_key, notified_at)
    )
  `);
  birthdayBroadcastSchemaReady = true;
};

let birthdayEditSchemaReady = false;
const ensureBirthdayEditSchema = async () => {
  if (birthdayEditSchemaReady) return;
  await ensureProfileAboutSchema();
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_birthday_edit_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      old_date_of_birth DATE NULL,
      new_date_of_birth DATE NOT NULL,
      edited_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_vine_birthday_edit_user_recent (user_id, edited_at)
    )
  `);
  birthdayEditSchemaReady = true;
};

let displayNameEditSchemaReady = false;
const ensureDisplayNameEditSchema = async () => {
  if (displayNameEditSchemaReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS vine_display_name_edit_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      old_display_name VARCHAR(100) NULL,
      new_display_name VARCHAR(100) NOT NULL,
      edited_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_vine_display_name_edit_user_recent (user_id, edited_at)
    )
  `);
  displayNameEditSchemaReady = true;
};

const getBirthdayEditState = async (executor, userId) => {
  await ensureBirthdayEditSchema();
  const [rows] = await executor.query(
    `
    SELECT edited_at
    FROM vine_birthday_edit_log
    WHERE user_id = ?
      AND edited_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${BIRTHDAY_EDIT_WINDOW_DAYS} DAY)
    ORDER BY edited_at DESC
    `,
    [userId]
  );
  return buildBirthdayEditState(rows);
};

const getDisplayNameEditState = async (executor, userId) => {
  await ensureDisplayNameEditSchema();
  const [rows] = await executor.query(
    `
    SELECT edited_at
    FROM vine_display_name_edit_log
    WHERE user_id = ?
      AND edited_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${BIRTHDAY_EDIT_WINDOW_DAYS} DAY)
    ORDER BY edited_at DESC
    `,
    [userId]
  );
  return buildDisplayNameEditState(rows);
};

const updateUserBirthday = async (executor, userId, rawValue) => {
  await ensureBirthdayEditSchema();
  const validation = validateBirthdayInput(rawValue);
  if (!validation.ok) {
    const err = new Error(validation.message);
    err.statusCode = 400;
    throw err;
  }

  const [[user]] = await executor.query(
    "SELECT date_of_birth FROM vine_users WHERE id = ? LIMIT 1",
    [userId]
  );

  if (!user) {
    const err = new Error("User not found");
    err.statusCode = 404;
    throw err;
  }

  const currentDate = normalizeBirthdayDateValue(user.date_of_birth);
  if (currentDate === validation.rawDate) {
    return {
      success: true,
      date_of_birth: validation.rawDate,
      changed: false,
      is_initial_set: !currentDate,
      ...await getBirthdayEditState(executor, userId),
    };
  }

  const isInitialSet = !currentDate;
  const currentState = await getBirthdayEditState(executor, userId);
  const isSecondEditAttempt =
    !isInitialSet && Number(currentState.birthday_edits_remaining || 0) === 1;

  if (!isInitialSet && Number(currentState.birthday_edits_remaining || 0) <= 0) {
    const err = new Error(
      currentState.birthday_next_edit_available_at
        ? `You can only change your birthday twice every 365 days. Your next edit opens on ${new Date(
            currentState.birthday_next_edit_available_at
          ).toLocaleDateString()}.`
        : "You can only change your birthday twice every 365 days."
    );
    err.statusCode = 400;
    err.code = "birthday_edit_limit";
    err.details = currentState;
    throw err;
  }

  await executor.query("UPDATE vine_users SET date_of_birth = ? WHERE id = ?", [
    validation.rawDate,
    userId,
  ]);

  if (!isInitialSet) {
    await executor.query(
      `
      INSERT INTO vine_birthday_edit_log (user_id, old_date_of_birth, new_date_of_birth, edited_at)
      VALUES (?, ?, ?, UTC_TIMESTAMP())
      `,
      [userId, currentDate, validation.rawDate]
    );
  }

  return {
    success: true,
    date_of_birth: validation.rawDate,
    changed: true,
    is_initial_set: isInitialSet,
    used_final_birthday_edit: isSecondEditAttempt,
    ...await getBirthdayEditState(executor, userId),
  };
};

const updateUserDisplayName = async (executor, userId, rawValue) => {
  await ensureDisplayNameEditSchema();
  const nextDisplayName = normalizeDisplayNameInput(rawValue);
  if (!nextDisplayName) {
    const err = new Error("Display name cannot be empty");
    err.statusCode = 400;
    throw err;
  }

  const [[user]] = await executor.query(
    "SELECT display_name, username FROM vine_users WHERE id = ? LIMIT 1",
    [userId]
  );

  if (!user) {
    const err = new Error("User not found");
    err.statusCode = 404;
    throw err;
  }

  const currentDisplayName = normalizeDisplayNameInput(user.display_name || "");
  if (currentDisplayName === nextDisplayName) {
    return {
      success: true,
      display_name: nextDisplayName,
      changed: false,
      is_initial_set: !currentDisplayName,
      ...await getDisplayNameEditState(executor, userId),
    };
  }

  const isInitialSet = !currentDisplayName;
  const currentState = await getDisplayNameEditState(executor, userId);
  const isSecondEditAttempt =
    !isInitialSet && Number(currentState.display_name_edits_remaining || 0) === 1;

  if (!isInitialSet && Number(currentState.display_name_edits_remaining || 0) <= 0) {
    const err = new Error(
      currentState.display_name_next_edit_available_at
        ? `You can only change your display name twice every 365 days. Your next edit opens on ${new Date(
            currentState.display_name_next_edit_available_at
          ).toLocaleDateString()}.`
        : "You can only change your display name twice every 365 days."
    );
    err.statusCode = 400;
    err.code = "display_name_edit_limit";
    err.details = currentState;
    throw err;
  }

  await executor.query("UPDATE vine_users SET display_name = ? WHERE id = ?", [
    nextDisplayName,
    userId,
  ]);

  if (!isInitialSet) {
    await executor.query(
      `
      INSERT INTO vine_display_name_edit_log (user_id, old_display_name, new_display_name, edited_at)
      VALUES (?, ?, ?, UTC_TIMESTAMP())
      `,
      [userId, currentDisplayName || null, nextDisplayName]
    );
  }

  return {
    success: true,
    display_name: nextDisplayName,
    changed: true,
    is_initial_set: isInitialSet,
    used_final_display_name_edit: isSecondEditAttempt,
    ...await getDisplayNameEditState(executor, userId),
  };
};

const toDateOrNull = (value) => {
  if (!value) return null;
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
};

const stripHtml = (raw) => String(raw || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

const pickFirst = (xml, regex) => {
  const m = String(xml || "").match(regex);
  return m?.[1] ? String(m[1]).trim() : "";
};

const parseRssItems = (xml, source) => {
  const xmlText = String(xml || "");
  const items = xmlText.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const rssRows = items
    .map((item) => {
      const title = pickFirst(item, /<title>([\s\S]*?)<\/title>/i).replace(/<!\[CDATA\[|\]\]>/g, "");
      const url = pickFirst(item, /<link>([\s\S]*?)<\/link>/i).replace(/<!\[CDATA\[|\]\]>/g, "");
      const pub = pickFirst(item, /<pubDate>([\s\S]*?)<\/pubDate>/i);
      const descriptionRaw = pickFirst(item, /<description>([\s\S]*?)<\/description>/i).replace(/<!\[CDATA\[|\]\]>/g, "");
      const description = stripHtml(descriptionRaw);
      const mediaUrl =
        pickFirst(item, /<media:content[^>]*url=["']([^"']+)["']/i) ||
        pickFirst(item, /<enclosure[^>]*url=["']([^"']+)["'][^>]*type=["']image\//i);
      if (!title || !url) return null;
      return {
        source,
        title: title.slice(0, 280),
        url,
        publishedAt: toDateOrNull(pub),
        summary: description.slice(0, 240),
        image: mediaUrl || null,
      };
    })
    .filter(Boolean);

  const entries = xmlText.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  const atomRows = entries
    .map((entry) => {
      const title = pickFirst(entry, /<title[^>]*>([\s\S]*?)<\/title>/i).replace(/<!\[CDATA\[|\]\]>/g, "");
      const url =
        pickFirst(entry, /<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i) ||
        pickFirst(entry, /<id>([\s\S]*?)<\/id>/i);
      const pub =
        pickFirst(entry, /<published[^>]*>([\s\S]*?)<\/published>/i) ||
        pickFirst(entry, /<updated[^>]*>([\s\S]*?)<\/updated>/i);
      const summaryRaw =
        pickFirst(entry, /<summary[^>]*>([\s\S]*?)<\/summary>/i) ||
        pickFirst(entry, /<content[^>]*>([\s\S]*?)<\/content>/i);
      const description = stripHtml(summaryRaw);
      const mediaUrl =
        pickFirst(entry, /<media:content[^>]*url=["']([^"']+)["']/i) ||
        pickFirst(entry, /<link[^>]*rel=["']enclosure["'][^>]*href=["']([^"']+)["']/i);
      if (!title || !url) return null;
      return {
        source,
        title: title.slice(0, 280),
        url: url.trim(),
        publishedAt: toDateOrNull(pub),
        summary: description.slice(0, 240),
        image: mediaUrl || null,
      };
    })
    .filter(Boolean);

  return [...rssRows, ...atomRows];
};

const fetchRssNews = async () => {
  const rssFeeds = (process.env.NEWS_RSS_FEEDS || "").trim();
  const feeds = rssFeeds
    ? rssFeeds.split(",").map((s) => s.trim()).filter(Boolean)
    : [
        "https://feeds.bbci.co.uk/news/world/rss.xml",
        "https://rss.nytimes.com/services/xml/rss/nyt/World.xml",
        "https://www.reuters.com/world/rss",
      ];
  const all = [];
  for (const feed of feeds.slice(0, 20)) {
    const startedAt = new Date().toISOString();
    const prev = newsFeedRuntimeStats.get(feed);
    updateNewsFeedStat(feed, {
      attempts: Number(prev?.attempts || 0) + 1,
      last_checked_at: startedAt,
      last_error: null,
    });
    try {
      const res = await fetch(feed, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
          "Cache-Control": "no-cache",
          Pragma: "no-cache",
        },
      });
      if (!res.ok) {
        const cur = newsFeedRuntimeStats.get(feed);
        updateNewsFeedStat(feed, {
          last_status: Number(res.status || 0),
          failures: Number(cur?.failures || 0) + 1,
          consecutive_failures: Number(cur?.consecutive_failures || 0) + 1,
          last_error: `HTTP ${res.status}`,
          last_parsed_items: 0,
        });
        continue;
      }
      const xml = await res.text();
      const parsed = parseRssItems(xml, new URL(feed).hostname.replace(/^www\./, ""));
      if (parsed.length === 0) {
        // Some publishers block non-browser clients on first pass; retry once.
        const retry = await fetch(feed, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
            Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
        });
        if (retry.ok) {
          const retryXml = await retry.text();
          const retryParsed = parseRssItems(retryXml, new URL(feed).hostname.replace(/^www\./, ""));
          if (retryParsed.length > 0) {
            all.push(...retryParsed);
            const cur = newsFeedRuntimeStats.get(feed);
            updateNewsFeedStat(feed, {
              last_status: Number(retry.status || 200),
              successes: Number(cur?.successes || 0) + 1,
              consecutive_failures: 0,
              last_ok_at: new Date().toISOString(),
              last_error: null,
              last_parsed_items: retryParsed.length,
            });
            continue;
          }
        }
      }
      all.push(...parsed);
      const cur = newsFeedRuntimeStats.get(feed);
      updateNewsFeedStat(feed, {
        last_status: Number(res.status || 200),
        successes: Number(cur?.successes || 0) + 1,
        consecutive_failures: 0,
        last_ok_at: new Date().toISOString(),
        last_error: null,
        last_parsed_items: parsed.length,
      });
    } catch (err) {
      const cur = newsFeedRuntimeStats.get(feed);
      updateNewsFeedStat(feed, {
        failures: Number(cur?.failures || 0) + 1,
        consecutive_failures: Number(cur?.consecutive_failures || 0) + 1,
        last_error: String(err?.message || "Fetch failed"),
        last_parsed_items: 0,
      });
    }
  }
  return all;
};

const fetchGdeltNews = async () => {
  const query = encodeURIComponent('(news OR "breaking news") lang:English');
  const endpoint = `https://api.gdeltproject.org/api/v2/doc/doc?query=${query}&mode=ArtList&maxrecords=25&format=json&sort=datedesc`;
  try {
    const res = await fetch(endpoint, { headers: { "User-Agent": "VineNewsBot/1.0" } });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const rows = Array.isArray(data?.articles) ? data.articles : [];
    return rows
      .map((a) => {
        const title = String(a?.title || "").trim();
        const url = String(a?.url || "").trim();
        if (!title || !url) return null;
        return {
          source: String(a?.sourceCommonName || a?.domain || "gdelt").slice(0, 80),
          title: title.slice(0, 280),
          url,
          publishedAt: toDateOrNull(a?.seendate || a?.socialimage || a?.date),
          summary: stripHtml(a?.snippet || "").slice(0, 240),
          image: String(a?.socialimage || "").trim() || null,
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
};

const getOrCreateNewsBotUserId = async () => {
  const botUsername = (process.env.VINE_NEWS_BOT_USERNAME || "vine_news").trim().toLowerCase();
  const [[existing]] = await db.query("SELECT id FROM vine_users WHERE username = ? LIMIT 1", [botUsername]);
  if (existing?.id) return Number(existing.id);
  const hash = await bcrypt.hash(`vine-news-${Date.now()}`, 10);
  const [inserted] = await db.query(
    `
    INSERT INTO vine_users (username, display_name, password_hash, bio, is_verified, is_admin)
    VALUES (?, 'Vine News', ?, 'Automated news feed (RSS + GDELT).', 1, 0)
    `,
    [botUsername, hash]
  );
  return Number(inserted.insertId);
};

let newsIngestInFlight = false;
let lastNewsIngestAt = 0;
let lastNewsIngestDayKey = "";
const NEWS_INGEST_TIMEZONE =
  String(process.env.NEWS_INGEST_TIMEZONE || "Africa/Kampala").trim() ||
  "Africa/Kampala";
const NEWS_WEEKDAY_INDEX = new Map([
  ["sun", 0],
  ["sunday", 0],
  ["mon", 1],
  ["monday", 1],
  ["tue", 2],
  ["tues", 2],
  ["tuesday", 2],
  ["wed", 3],
  ["wednesday", 3],
  ["thu", 4],
  ["thur", 4],
  ["thurs", 4],
  ["thursday", 4],
  ["fri", 5],
  ["friday", 5],
  ["sat", 6],
  ["saturday", 6],
]);
const parseNewsAllowedWeekdays = (value) =>
  Array.from(
    new Set(
      String(value || "")
        .split(",")
        .map((entry) => String(entry || "").trim().toLowerCase())
        .map((entry) =>
          /^\d+$/.test(entry) ? Number.parseInt(entry, 10) : NEWS_WEEKDAY_INDEX.get(entry)
        )
        .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 6)
    )
  ).sort((a, b) => a - b);

const DEFAULT_NEWS_ALLOWED_WEEKDAYS = parseNewsAllowedWeekdays(
  process.env.NEWS_ALLOWED_WEEKDAYS || ""
);
const NEWS_DAILY_HOUR = Math.min(
  23,
  Math.max(0, Number.parseInt(process.env.NEWS_DAILY_HOUR || "12", 10) || 12)
);
const NEWS_DAILY_MINUTE = Math.min(
  59,
  Math.max(0, Number.parseInt(process.env.NEWS_DAILY_MINUTE || "0", 10) || 0)
);
const NEWS_BACKGROUND_TICK_MS = 5 * 60 * 1000;
const SCHEDULED_POST_SWEEP_MS = 60 * 1000;
const BIRTHDAY_NOTIFICATION_TIMEZONE =
  String(process.env.VINE_BIRTHDAY_TIMEZONE || NEWS_INGEST_TIMEZONE).trim() ||
  NEWS_INGEST_TIMEZONE;
const BIRTHDAY_BACKGROUND_TICK_MS = 15 * 60 * 1000;
const newsFeedRuntimeStats = new Map();
let newsBootIngestScheduled = false;
let scheduledPostSweepInFlight = false;
let lastScheduledPostSweepAt = 0;
let newsSettingsCache = null;
let newsSettingsLoadedAt = 0;
const NEWS_SETTINGS_CACHE_MS = 60 * 1000;

const normalizeNewsScheduleSettings = (value = {}) => {
  const dailyHour = Math.min(
    23,
    Math.max(0, Number.parseInt(value.daily_hour ?? value.dailyHour ?? NEWS_DAILY_HOUR, 10) || NEWS_DAILY_HOUR)
  );
  const dailyMinute = Math.min(
    59,
    Math.max(
      0,
      Number.parseInt(value.daily_minute ?? value.dailyMinute ?? NEWS_DAILY_MINUTE, 10) || NEWS_DAILY_MINUTE
    )
  );
  const timezone = String(value.timezone || NEWS_INGEST_TIMEZONE).trim() || NEWS_INGEST_TIMEZONE;
  const allowedWeekdays = parseNewsAllowedWeekdays(
    Array.isArray(value.allowed_weekdays ?? value.allowedWeekdays)
      ? (value.allowed_weekdays ?? value.allowedWeekdays).join(",")
      : value.allowed_weekdays ?? value.allowedWeekdays ?? DEFAULT_NEWS_ALLOWED_WEEKDAYS.join(",")
  );
  return {
    timezone,
    daily_hour: dailyHour,
    daily_minute: dailyMinute,
    allowed_weekdays: allowedWeekdays,
  };
};

const getNewsScheduleSettings = async ({ force = false } = {}) => {
  await ensureNewsSchema();
  if (!force && newsSettingsCache && Date.now() - newsSettingsLoadedAt < NEWS_SETTINGS_CACHE_MS) {
    return newsSettingsCache;
  }
  const [[row]] = await db.query(
    `
    SELECT timezone, daily_hour, daily_minute, allowed_weekdays
    FROM vine_news_settings
    WHERE id = 1
    LIMIT 1
    `
  );
  const next = normalizeNewsScheduleSettings(row || {});
  newsSettingsCache = next;
  newsSettingsLoadedAt = Date.now();
  return next;
};

const saveNewsScheduleSettings = async (payload = {}, updatedBy = null) => {
  await ensureNewsSchema();
  const current = await getNewsScheduleSettings({ force: true });
  const next = normalizeNewsScheduleSettings({ ...current, ...payload });
  await db.query(
    `
    INSERT INTO vine_news_settings
      (id, timezone, daily_hour, daily_minute, allowed_weekdays, updated_by, updated_at)
    VALUES
      (1, ?, ?, ?, ?, ?, NOW())
    ON DUPLICATE KEY UPDATE
      timezone = VALUES(timezone),
      daily_hour = VALUES(daily_hour),
      daily_minute = VALUES(daily_minute),
      allowed_weekdays = VALUES(allowed_weekdays),
      updated_by = VALUES(updated_by),
      updated_at = NOW()
    `,
    [
      next.timezone,
      next.daily_hour,
      next.daily_minute,
      next.allowed_weekdays.join(","),
      updatedBy ? Number(updatedBy) : null,
    ]
  );
  newsSettingsCache = next;
  newsSettingsLoadedAt = Date.now();
  return next;
};

const getNewsZonedParts = (timeZone = NEWS_INGEST_TIMEZONE) => {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const year = Number(map.year || 0);
  const month = Number(map.month || 0);
  const day = Number(map.day || 0);
  const hour = Number(map.hour || 0);
  const minute = Number(map.minute || 0);
  const weekdayLabel = String(map.weekday || "").trim().toLowerCase();
  const weekdayIndex = NEWS_WEEKDAY_INDEX.get(weekdayLabel);
  return {
    year,
    month,
    day,
    dayKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(
      2,
      "0"
    )}`,
    minutesOfDay: hour * 60 + minute,
    weekdayIndex: Number.isInteger(weekdayIndex) ? weekdayIndex : null,
    weekdayLabel,
  };
};

const getNewsDueWindow = async () => {
  const settings = await getNewsScheduleSettings();
  const now = getNewsZonedParts(settings.timezone);
  const targetMinutes = settings.daily_hour * 60 + settings.daily_minute;
  const dayAllowed =
    settings.allowed_weekdays.length === 0 ||
    (Number.isInteger(now.weekdayIndex) && settings.allowed_weekdays.includes(now.weekdayIndex));
  const due =
    dayAllowed &&
    now.minutesOfDay >= targetMinutes &&
    lastNewsIngestDayKey !== now.dayKey;
  return { ...now, targetMinutes, dayAllowed, due, settings };
};

const isBirthdayTodayForZonedParts = (dateOfBirth, zonedParts) => {
  const monthDay = extractBirthdayMonthDay(dateOfBirth);
  if (!monthDay || !zonedParts?.year || !zonedParts?.month || !zonedParts?.day) {
    return false;
  }
  const normalizedDate = buildBirthdayDateForYear(zonedParts.year, monthDay.month, monthDay.day);
  if (!normalizedDate) return false;
  return (
    normalizedDate.getMonth() + 1 === Number(zonedParts.month) &&
    normalizedDate.getDate() === Number(zonedParts.day)
  );
};

const updateNewsFeedStat = (feed, patch = {}) => {
  const key = String(feed || "").trim();
  if (!key) return;
  const prev = newsFeedRuntimeStats.get(key) || {
    feed: key,
    attempts: 0,
    successes: 0,
    failures: 0,
    consecutive_failures: 0,
    last_status: null,
    last_ok_at: null,
    last_error: null,
    last_checked_at: null,
    last_parsed_items: 0,
  };
  const next = { ...prev, ...patch };
  newsFeedRuntimeStats.set(key, next);
};

const ingestExternalNews = async () => {
  await ensureNewsSchema();
  const botUserId = await getOrCreateNewsBotUserId();
  const [rss, gdelt] = await Promise.all([fetchRssNews(), fetchGdeltNews()]);
  const merged = [...rss, ...gdelt]
    .filter((row) => row?.url && row?.title)
    .slice(0, 60);

  for (const item of merged) {
    const externalId = crypto
      .createHash("sha256")
      .update(String(item.url).trim().toLowerCase())
      .digest("hex");
    const [[exists]] = await db.query(
      "SELECT id FROM vine_news_ingest WHERE external_id = ? LIMIT 1",
      [externalId]
    );
    if (exists) continue;

    const textParts = [
      item.title,
      item.summary ? item.summary : "",
      item.url,
      "#news",
    ].filter(Boolean);
    const content = textParts.join("\n\n").slice(0, 1900);
    const imageUrl = item.image ? JSON.stringify([item.image]) : null;
    let linkPreview = {
      url: item.url,
      title: item.title,
      description: item.summary || null,
      image: item.image || null,
      site_name: item.source || null,
      domain: (() => {
        try {
          return new URL(item.url).hostname.replace(/^www\./i, "");
        } catch {
          return null;
        }
      })(),
    };
    if (!linkPreview.description || !linkPreview.image) {
      const scraped = await fetchLinkPreview(item.url);
      if (scraped) {
        linkPreview = {
          ...linkPreview,
          title: scraped.title || linkPreview.title,
          description: scraped.description || linkPreview.description,
          image: scraped.image || linkPreview.image,
          site_name: scraped.site_name || linkPreview.site_name,
          domain: scraped.domain || linkPreview.domain,
        };
      }
    }

    const [postResult] = await db.query(
      `
      INSERT INTO vine_posts (user_id, content, image_url, link_preview, created_at)
      VALUES (?, ?, ?, ?, ?)
      `,
      [botUserId, content, imageUrl, JSON.stringify(linkPreview), item.publishedAt || new Date()]
    );

    await db.query(
      `
      INSERT INTO vine_news_ingest (source, external_id, title, article_url, published_at, post_id)
      VALUES (?, ?, ?, ?, ?, ?)
      `,
      [item.source || "news", externalId, item.title, item.url, item.publishedAt, postResult.insertId]
    );
  }
};

const triggerNewsIngestIfDue = async () => {
  if (newsIngestInFlight) return;
  const dueWindow = await getNewsDueWindow();
  if (!dueWindow.due) return;
  newsIngestInFlight = true;
  lastNewsIngestAt = Date.now();
  lastNewsIngestDayKey = dueWindow.dayKey;
  ingestExternalNews()
    .catch((err) => console.error("News ingest error:", err?.message || err))
    .finally(() => {
      newsIngestInFlight = false;
      lastNewsIngestAt = Date.now();
    });
};

let birthdayBroadcastInFlight = false;
let birthdayNotificationsRetired = false;
const retireBirthdayNotifications = async () => {
  if (birthdayNotificationsRetired) return;
  try {
    const [result] = await db.query(
      `
      DELETE FROM vine_notifications
      WHERE type = 'birthday'
      `
    );
    if (Number(result?.affectedRows || 0)) {
      clearVineReadCache("notifications", "notifications-unread", "notifications-unseen");
    }
    birthdayNotificationsRetired = true;
  } catch (err) {
    birthdayNotificationsRetired = false;
    throw err;
  }
};

const triggerBirthdayNotificationsIfDue = async () => {
  if (birthdayBroadcastInFlight) return;
  birthdayBroadcastInFlight = true;

  try {
    // Birthday discovery now lives only in the dedicated feed panel.
    // We retire legacy birthday notifications and skip any network-wide broadcast.
    await retireBirthdayNotifications();
  } catch (err) {
    console.error("Birthday notification sweep error:", err?.message || err);
  } finally {
    birthdayBroadcastInFlight = false;
  }
};

const scheduleNewsIngestOnBoot = () => {
  if (newsBootIngestScheduled) return;
  newsBootIngestScheduled = true;
  setTimeout(() => {
    void triggerNewsIngestIfDue();
  }, 12_000);
  const ticker = setInterval(() => {
    void triggerNewsIngestIfDue();
  }, NEWS_BACKGROUND_TICK_MS);
  if (typeof ticker.unref === "function") ticker.unref();
};

scheduleNewsIngestOnBoot();

const scheduleArcadePromosOnBoot = () => {
  setTimeout(() => {
    // Force the first sweep so production creates the verified Vine Arcade
    // account on boot, backfills older statuses into the feed, and publishes
    // the first rotating promo status when the database cooldown allows it.
    void backfillArcadeFeedPosts()
      .then(() => triggerArcadePromoIfDue({ force: true }))
      .catch((err) => console.error("Vine Arcade boot sweep error:", err?.message || err));
    void triggerArcadeWeeklyLeaderboardIfDue().catch((err) =>
      console.error("Vine Arcade weekly leaderboard sweep error:", err?.message || err)
    );
  }, 14_000);
  const ticker = setInterval(() => {
    void triggerArcadePromoIfDue();
    void triggerArcadeWeeklyLeaderboardIfDue().catch((err) =>
      console.error("Vine Arcade weekly leaderboard sweep error:", err?.message || err)
    );
  }, 5 * 60 * 1000);
  if (typeof ticker.unref === "function") ticker.unref();
};

scheduleArcadePromosOnBoot();

setTimeout(() => {
  void triggerScheduledPostPublishIfDue({ force: true });
}, 18_000);
const scheduledPostTicker = setInterval(() => {
  void triggerScheduledPostPublishIfDue();
}, SCHEDULED_POST_SWEEP_MS);
if (typeof scheduledPostTicker.unref === "function") scheduledPostTicker.unref();

setTimeout(() => {
  void triggerBirthdayNotificationsIfDue();
}, 20_000);
const birthdayTicker = setInterval(() => {
  void triggerBirthdayNotificationsIfDue();
}, BIRTHDAY_BACKGROUND_TICK_MS);
if (typeof birthdayTicker.unref === "function") birthdayTicker.unref();

setTimeout(() => {
  sweepExpiredAccountDeletions().catch((err) =>
    console.error("Account deletion sweep error:", err?.message || err)
  );
}, 15_000);
const accountDeletionTicker = setInterval(() => {
  sweepExpiredAccountDeletions().catch((err) =>
    console.error("Account deletion sweep error:", err?.message || err)
  );
}, ACCOUNT_DELETE_SWEEP_MS);
if (typeof accountDeletionTicker.unref === "function") accountDeletionTicker.unref();

const isHeicFile = (file) => {
  const name = file?.originalname || "";
  const type = file?.mimetype || "";
  return (
    /heic|heif/i.test(type) ||
    /\.heic$/i.test(name) ||
    /\.heif$/i.test(name)
  );
};

const isVideoFile = (file) => {
  const type = String(file?.mimetype || "").toLowerCase();
  const name = String(file?.originalname || "").toLowerCase();
  if (type.startsWith("video/")) return true;
  return /\.(mp4|mov|webm|m4v|avi|mkv|ogv)$/i.test(name);
};

const isPdfFile = (file) => {
  const type = String(file?.mimetype || "").toLowerCase();
  const name = String(file?.originalname || "").toLowerCase();
  return type === "application/pdf" || /\.pdf$/i.test(name);
};

const isPracticalSubmissionFile = (file) => {
  const type = String(file?.mimetype || "").toLowerCase();
  const name = String(file?.originalname || "").toLowerCase();
  const allowedByExt = /\.(ppt|pptx|xls|xlsx|doc|docx|mdb|accdb|pub|pdf)$/i.test(name);
  const allowedMimes = new Set([
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/x-msaccess",
    "application/msaccess",
    "application/vnd.ms-access",
    "application/vnd.ms-publisher",
    "application/pdf",
  ]);
  return allowedByExt || allowedMimes.has(type);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const asyncMapLimit = async (items, limit, mapper) => {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = new Array(Math.max(1, Math.min(limit, items.length))).fill(null).map(async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      out[idx] = await mapper(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
};

const shouldRetryCloudinaryUpload = (err) => {
  const name = String(err?.name || "").toLowerCase();
  const code = Number(err?.http_code || 0);
  return name.includes("timeout") || code === 499 || code === 500 || code === 503;
};

const inferExtAndMime = (options = {}) => {
  const format = String(options?.format || "").trim().toLowerCase();
  const providedMime = String(options?.content_type || options?.mime_type || "").trim().toLowerCase();
  const resourceType = String(options?.resource_type || "image").toLowerCase();
  if (format) {
    if (format === "pdf") return { ext: "pdf", mime: providedMime || "application/pdf" };
    if (format === "webp") return { ext: "webp", mime: providedMime || "image/webp" };
    if (format === "png") return { ext: "png", mime: providedMime || "image/png" };
    if (format === "jpg" || format === "jpeg")
      return { ext: "jpg", mime: providedMime || "image/jpeg" };
    return { ext: format, mime: providedMime || "application/octet-stream" };
  }
  if (resourceType === "video") return { ext: "mp4", mime: providedMime || "video/mp4" };
  if (resourceType === "raw") return { ext: "bin", mime: providedMime || "application/octet-stream" };
  return { ext: "jpg", mime: providedMime || "image/jpeg" };
};

const buildR2ObjectKey = (options = {}) => {
  const folder = String(options?.folder || "vine").replace(/^\/+|\/+$/g, "");
  const publicIdRaw = String(options?.public_id || "").trim();
  const { ext } = inferExtAndMime(options);
  const seed = `${Date.now()}-${crypto.randomUUID()}`;
  const publicIdBase = publicIdRaw
    ? publicIdRaw.replace(/^\/+|\/+$/g, "").replace(/\.[a-z0-9]+$/i, "")
    : seed;
  return `${folder}/${publicIdBase}.${ext}`;
};

const uploadBufferToR2 = async (buffer, options = {}) => {
  if (!r2Client || !r2Ready) {
    throw new Error("R2 is not configured");
  }
  const key = buildR2ObjectKey(options);
  const { mime } = inferExtAndMime(options);
  await r2Client.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: mime,
      ContentDisposition: options.content_disposition || undefined,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );
  const url = `${R2_PUBLIC_BASE_URL}/${key}`;
  return {
    secure_url: url,
    url,
    public_id: key,
    provider: "r2",
  };
};

const uploadBufferToCloudinaryOnce = (buffer, options = {}) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { timeout: 180000, ...options },
      (err, result) => {
        if (err) return reject(err);
        resolve(result);
      }
    );
    stream.end(buffer);
  });

const uploadBufferToCloudinary = async (buffer, options = {}) => {
  if (USE_R2_UPLOADS && r2Ready) {
    return uploadBufferToR2(buffer, options);
  }
  const cloudinaryOptions = { ...options };
  delete cloudinaryOptions.content_disposition;
  let attempt = 0;
  let lastErr = null;
  while (attempt < 3) {
    try {
      return await uploadBufferToCloudinaryOnce(buffer, cloudinaryOptions);
    } catch (err) {
      lastErr = err;
      attempt += 1;
      if (attempt >= 3 || !shouldRetryCloudinaryUpload(err)) break;
      await sleep(500 * attempt);
    }
  }
  throw lastErr;
};

// Text status (24h) - create
router.post("/statuses", requireVineAuth, requireUnrestrictedVineAccess, uploadPostCloudinary.single("media"), async (req, res) => {
  try {
    await ensureStatusSchema();
    const userId = req.user.id;
    const text = String(req.body?.text || "").trim();
    const bg = String(req.body?.bg_color || "#0f766e").trim().slice(0, 30);
    const file = req.file || null;
    if (!text && !file) return res.status(400).json({ message: "Status text or media required" });
    if (text.length > 500) return res.status(400).json({ message: "Status too long" });

    let mediaUrl = null;
    let mediaType = null;

    if (file) {
      if (isVideoFile(file)) {
        const uploaded = await uploadBufferToCloudinary(file.buffer, {
          folder: "vine/statuses",
          resource_type: "video",
        });
        mediaUrl = uploaded.secure_url;
        mediaType = "video";
      } else {
        const normalized = await normalizeImageBuffer(file);
        const uploaded = await uploadBufferToCloudinary(normalized.buffer, {
          folder: "vine/statuses",
          resource_type: "image",
        });
        mediaUrl = uploaded.secure_url;
        mediaType = "image";
      }
    }

    const [result] = await db.query(
      `
      INSERT INTO vine_statuses (user_id, text_content, media_url, media_type, bg_color, expires_at)
      VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))
      `,
      [userId, text || "", mediaUrl, mediaType, bg || "#0f766e"]
    );

    const [[row]] = await db.query(
      `
      SELECT id, user_id, text_content, media_url, media_type, bg_color, created_at, expires_at
      FROM vine_statuses
      WHERE id = ?
      LIMIT 1
      `,
      [result.insertId]
    );
    emitVineStatusUpdated({ type: "created", statusId: result.insertId, userId });
    res.json(row);
  } catch (err) {
    console.error("Create status error:", err);
    res.status(500).json({ message: "Failed to create status" });
  }
});

// Status rail for feed
router.get("/statuses/rail", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    await ensureVinePerformanceSchema();
    const viewerId = req.user.id;

    const [rows] = await db.query(
      `
      SELECT
        s.user_id,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        u.badge_type,
        MAX(s.created_at) AS latest_created_at,
        COUNT(*) AS status_count,
        SUM(
          CASE
            WHEN s.user_id = ? THEN 0
            WHEN EXISTS (
              SELECT 1
              FROM vine_status_views sv
              WHERE sv.status_id = s.id
                AND sv.viewer_id = ?
            ) THEN 0 ELSE 1
          END
        ) AS unseen_count
      FROM vine_statuses s
      JOIN vine_users u ON u.id = s.user_id
      WHERE s.is_deleted = 0
        AND s.expires_at > NOW()
        AND NOT EXISTS (
          SELECT 1
          FROM vine_blocks b
          WHERE (b.blocker_id = s.user_id AND b.blocked_id = ?)
             OR (b.blocker_id = ? AND b.blocked_id = s.user_id)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM vine_mutes m
          WHERE m.muter_id = ?
            AND m.muted_id = s.user_id
        )
      GROUP BY s.user_id, u.username, u.display_name, u.avatar_url, u.is_verified, u.badge_type
      ORDER BY (s.user_id = ?) DESC, latest_created_at DESC
      LIMIT 100
      `,
      [viewerId, viewerId, viewerId, viewerId, viewerId, viewerId]
    );

    res.json(rows);
  } catch (err) {
    console.error("Status rail error:", err);
    res.status(500).json([]);
  }
});

// Active statuses for one user
router.get("/statuses/user/:userId", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    await ensureVinePerformanceSchema();
    const viewerId = req.user.id;
    const userId = Number(req.params.userId);
    if (!userId) return res.status(400).json([]);

    const [[targetUser]] = await db.query(
      "SELECT id, is_private FROM vine_users WHERE id = ? LIMIT 1",
      [userId]
    );
    if (!targetUser) return res.status(404).json([]);

    const [rows] = await db.query(
      `
      SELECT
        s.id,
        s.user_id,
        s.text_content,
        s.media_url,
        s.media_type,
        s.bg_color,
        s.created_at,
        s.expires_at,
        CASE
          WHEN s.user_id = ? THEN 1
          ELSE EXISTS (
            SELECT 1 FROM vine_status_views sv
            WHERE sv.status_id = s.id AND sv.viewer_id = ?
          )
        END AS seen_by_viewer,
        (
          SELECT sr.reaction
          FROM vine_status_reactions sr
          WHERE sr.status_id = s.id AND sr.user_id = ?
          LIMIT 1
        ) AS viewer_reaction,
        (SELECT COUNT(*) FROM vine_status_reactions sr WHERE sr.status_id = s.id AND sr.reaction = 'like') AS reaction_like_count,
        (SELECT COUNT(*) FROM vine_status_reactions sr WHERE sr.status_id = s.id AND sr.reaction = 'love') AS reaction_love_count,
        (SELECT COUNT(*) FROM vine_status_reactions sr WHERE sr.status_id = s.id AND sr.reaction = 'laugh') AS reaction_laugh_count,
        (SELECT COUNT(*) FROM vine_status_reactions sr WHERE sr.status_id = s.id AND sr.reaction = 'sad') AS reaction_sad_count,
        (SELECT COUNT(*) FROM vine_status_reactions sr WHERE sr.status_id = s.id AND sr.reaction = 'fire') AS reaction_fire_count
      FROM vine_statuses s
      WHERE s.user_id = ?
        AND s.is_deleted = 0
        AND s.expires_at > NOW()
      ORDER BY s.created_at ASC
      `,
      [viewerId, viewerId, viewerId, userId]
    );

    res.json(rows);
  } catch (err) {
    console.error("Status user feed error:", err);
    res.status(500).json([]);
  }
});

// Mark status seen
router.post("/statuses/:id/view", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    const statusId = Number(req.params.id);
    const viewerId = Number(req.user.id);
    if (!statusId) return res.status(400).json({ success: false });

    const [[statusRow]] = await db.query(
      `
      SELECT user_id
      FROM vine_statuses
      WHERE id = ?
        AND is_deleted = 0
        AND expires_at > NOW()
      LIMIT 1
      `,
      [statusId]
    );
    if (!statusRow) {
      return res.status(404).json({ success: false, message: "Status not found" });
    }

    if (Number(statusRow.user_id) === viewerId) {
      await db.query(
        "DELETE FROM vine_status_views WHERE status_id = ? AND viewer_id = ?",
        [statusId, viewerId]
      );
      return res.json({ success: true, counted: false });
    }

    await db.query(
      `
      INSERT INTO vine_status_views (status_id, viewer_id, viewed_at)
      VALUES (?, ?, NOW())
      ON DUPLICATE KEY UPDATE viewed_at = VALUES(viewed_at)
      `,
      [statusId, viewerId]
    );

    res.json({ success: true, counted: true });
  } catch (err) {
    console.error("Status view error:", err);
    res.status(500).json({ success: false });
  }
});

// Delete own status
router.delete("/statuses/:id", requireVineAuth, async (req, res) => {
  try {
    await ensureStatusSchema();
    const statusId = Number(req.params.id);
    const userId = Number(req.user.id);
    if (!statusId) return res.status(400).json({ success: false, message: "Invalid status id" });

    const [[statusRow]] = await db.query(
      "SELECT media_url FROM vine_statuses WHERE id = ? AND user_id = ? LIMIT 1",
      [statusId, userId]
    );
    if (!statusRow) {
      return res.status(404).json({ success: false, message: "Status not found" });
    }

    const [result] = await db.query(
      `
      UPDATE vine_statuses
      SET is_deleted = 1, expires_at = NOW()
      WHERE id = ? AND user_id = ?
      LIMIT 1
      `,
      [statusId, userId]
    );

    if (!result?.affectedRows) return res.status(404).json({ success: false, message: "Status not found" });

    if (statusRow.media_url) {
      await deleteCloudinaryByUrl(statusRow.media_url);
    }

    emitVineStatusUpdated({ type: "deleted", statusId, userId });
    res.json({ success: true });
  } catch (err) {
    console.error("Status delete error:", err);
    res.status(500).json({ success: false, message: "Failed to delete status" });
  }
});

// Status viewers (owner only)
router.get("/statuses/:id/views", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    await ensureVinePerformanceSchema();
    const statusId = Number(req.params.id);
    const userId = Number(req.user.id);
    if (!statusId) return res.status(400).json([]);

    const [[statusRow]] = await db.query(
      `
      SELECT id, user_id
      FROM vine_statuses
      WHERE id = ? AND is_deleted = 0
      LIMIT 1
      `,
      [statusId]
    );
    if (!statusRow) return res.status(404).json([]);
    if (Number(statusRow.user_id) !== userId) return res.status(403).json([]);

    const [rows] = await db.query(
      `
      SELECT
        sv.viewer_id AS id,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        sv.viewed_at
      FROM vine_status_views sv
      JOIN vine_users u ON u.id = sv.viewer_id
      WHERE sv.status_id = ?
        AND sv.viewer_id <> ?
      ORDER BY sv.viewed_at DESC
      `,
      [statusId, statusRow.user_id]
    );

    res.json(rows);
  } catch (err) {
    console.error("Status views fetch error:", err);
    res.status(500).json([]);
  }
});

router.post("/statuses/:id/react", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    const statusId = Number(req.params.id);
    const userId = Number(req.user.id);
    const reaction = String(req.body?.reaction || "").trim().toLowerCase();
    const allowed = new Set(["like", "love", "laugh", "sad", "fire"]);
    if (!statusId) return res.status(400).json({ message: "Invalid status id" });
    if (!allowed.has(reaction)) return res.status(400).json({ message: "Invalid reaction" });

    const [[statusRow]] = await db.query(
      `
      SELECT id, user_id
      FROM vine_statuses
      WHERE id = ? AND is_deleted = 0 AND expires_at > NOW()
      LIMIT 1
      `,
      [statusId]
    );
    if (!statusRow) return res.status(404).json({ message: "Status not found" });

    if (await isUserBlocked(statusRow.user_id, userId)) {
      return res.status(403).json({ message: "You have been blocked" });
    }
    if (await isUserBlocked(userId, statusRow.user_id)) {
      return res.status(403).json({ message: "You have blocked this user" });
    }

    const [[existing]] = await db.query(
      "SELECT reaction FROM vine_status_reactions WHERE status_id = ? AND user_id = ? LIMIT 1",
      [statusId, userId]
    );

    let viewerReaction = reaction;
    if (existing && String(existing.reaction || "").toLowerCase() === reaction) {
      await db.query(
        "DELETE FROM vine_status_reactions WHERE status_id = ? AND user_id = ?",
        [statusId, userId]
      );
      viewerReaction = null;
    } else {
      await db.query(
        `
        INSERT INTO vine_status_reactions (status_id, user_id, reaction, created_at, updated_at)
        VALUES (?, ?, ?, NOW(), NOW())
        ON DUPLICATE KEY UPDATE reaction = VALUES(reaction), updated_at = NOW()
        `,
        [statusId, userId, reaction]
      );
    }

    const [countsRows] = await db.query(
      `
      SELECT reaction, COUNT(*) AS total
      FROM vine_status_reactions
      WHERE status_id = ?
      GROUP BY reaction
      `,
      [statusId]
    );
    const counts = { like: 0, love: 0, laugh: 0, sad: 0, fire: 0 };
    countsRows.forEach((r) => {
      const key = String(r.reaction || "").toLowerCase();
      if (counts[key] !== undefined) counts[key] = Number(r.total || 0);
    });

    res.json({ success: true, viewer_reaction: viewerReaction, counts });
  } catch (err) {
    console.error("Status react error:", err);
    res.status(500).json({ message: "Failed to react" });
  }
});

router.post("/statuses/:id/reply", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureStatusSchema();
    const statusId = Number(req.params.id);
    const senderId = Number(req.user.id);
    const text = String(req.body?.text || "").trim();
    if (!statusId) return res.status(400).json({ message: "Invalid status id" });
    if (!text) return res.status(400).json({ message: "Reply cannot be empty" });
    if (text.length > 1000) return res.status(400).json({ message: "Reply is too long" });

    const [[statusRow]] = await db.query(
      `
      SELECT s.id, s.user_id, u.username, u.display_name
      FROM vine_statuses s
      JOIN vine_users u ON u.id = s.user_id
      WHERE s.id = ? AND s.is_deleted = 0 AND s.expires_at > NOW()
      LIMIT 1
      `,
      [statusId]
    );
    if (!statusRow) return res.status(404).json({ message: "Status not found" });
    if (Number(statusRow.user_id) === senderId) {
      return res.status(400).json({ message: "Cannot reply to your own status" });
    }

    const receiverId = Number(statusRow.user_id);
    if (await isUserBlocked(receiverId, senderId)) {
      return res.status(403).json({ message: "You have been blocked" });
    }
    if (await isUserBlocked(senderId, receiverId)) {
      return res.status(403).json({ message: "You have blocked this user" });
    }
    if (await isUserMuted(receiverId, senderId)) {
      return res.status(403).json({ message: "User has muted you" });
    }

    let conversationId = null;
    let user1Id = senderId;
    let user2Id = receiverId;
    const [existingConvo] = await db.query(
      `
      SELECT id, user1_id, user2_id
      FROM vine_conversations
      WHERE COALESCE(conversation_type, 'direct') = 'direct'
        AND (
          (user1_id = ? AND user2_id = ?)
          OR (user1_id = ? AND user2_id = ?)
        )
      LIMIT 1
      `,
      [senderId, receiverId, receiverId, senderId]
    );
    if (existingConvo.length) {
      conversationId = Number(existingConvo[0].id);
      user1Id = Number(existingConvo[0].user1_id);
      user2Id = Number(existingConvo[0].user2_id);
    } else {
      const [createdConvo] = await db.query(
        "INSERT INTO vine_conversations (user1_id, user2_id) VALUES (?, ?)",
        [senderId, receiverId]
      );
      conversationId = Number(createdConvo.insertId);
      user1Id = senderId;
      user2Id = receiverId;
    }

    const dmContent = `[Status reply] ${text}`;
    const [insertedMsg] = await db.query(
      "INSERT INTO vine_messages (conversation_id, sender_id, content) VALUES (?, ?, ?)",
      [conversationId, senderId, dmContent]
    );
    await db.query(
      "DELETE FROM vine_conversation_deletes WHERE conversation_id = ? AND user_id IN (?, ?)",
      [conversationId, senderId, receiverId]
    );

    const [[fullMessage]] = await db.query(
      `
      SELECT
        m.id,
        m.conversation_id,
        m.sender_id,
        m.content,
        m.created_at,
        u.username,
        u.avatar_url,
        u.is_verified
      FROM vine_messages m
      JOIN vine_users u ON u.id = m.sender_id
      WHERE m.id = ?
      LIMIT 1
      `,
      [insertedMsg.insertId]
    );

    io.to(`conversation-${conversationId}`).emit("dm_received", fullMessage);
    io.to(`user-${user1Id}`).emit("dm_received", fullMessage);
    io.to(`user-${user2Id}`).emit("dm_received", fullMessage);
    io.to(`user-${user1Id}`).emit("inbox_updated");
    io.to(`user-${user2Id}`).emit("inbox_updated");
    io.to(`user-${user2Id}`).emit("notification");

    res.json({ success: true, conversationId, message: fullMessage });
  } catch (err) {
    console.error("Status reply error:", err);
    res.status(500).json({ message: "Failed to send status reply" });
  }
});

const normalizeImageBuffer = async (file) => {
  if (!file?.buffer) {
    return { buffer: Buffer.alloc(0), mimetype: "image/jpeg" };
  }
  if (isHeicFile(file)) {
    try {
      const buffer = await sharp(file.buffer)
        .jpeg({ quality: 90 })
        .toBuffer();
      return { buffer, mimetype: "image/jpeg" };
    } catch (err) {
      console.warn("HEIC decode failed, sending original file to Cloudinary", err);
      return { buffer: file.buffer, mimetype: file.mimetype || "image/heic" };
    }
  }
  const mime = String(file.mimetype || "").toLowerCase();
  if (mime.startsWith("image/")) {
    try {
      const buffer = await sharp(file.buffer)
        .rotate()
        .resize({ width: 2560, height: 2560, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 86, mozjpeg: true })
        .toBuffer();
      return { buffer, mimetype: "image/jpeg" };
    } catch {
      return { buffer: file.buffer, mimetype: file.mimetype || "image/jpeg" };
    }
  }
  return { buffer: file.buffer, mimetype: file.mimetype || "image/jpeg" };
};

const buildCommunityAvatarBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .resize(400, 400, { fit: "cover", position: sharp.strategy.attention })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildCommunityBannerBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .resize(1500, 500, { fit: "cover", position: sharp.strategy.attention })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildAuthThemeCoverBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildSiteHeroBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize({ width: 2600, height: 2600, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildSpessNewsImageBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize(1800, 1200, { fit: "cover", position: sharp.strategy.attention })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildHeadteacherPortraitBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize(1000, 1200, { fit: "cover", position: sharp.strategy.attention })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildSiteAuthSlideBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const buildBoardingLoginBuffer = async (buffer) => {
  const out = await sharp(buffer)
    .rotate()
    .resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mimetype: "image/jpeg" };
};

const extractFirstUrl = (text) => {
  if (!text) return null;
  const match = text.match(/https?:\/\/[^\s]+/i);
  if (!match) return null;
  return match[0].replace(/[)\].,!?]+$/g, "");
};

const extractMentions = (text) => {
  if (!text) return [];
  const matches = text.match(/@([a-zA-Z0-9._]{1,30})/g) || [];
  const names = matches.map((m) => m.slice(1));
  return Array.from(new Set(names.map((n) => n.toLowerCase())));
};

const resolveAtAllTargetIds = async ({ actorId, postId }) => {
  if (!actorId) return [];
  let communityId = null;
  if (postId) {
    const [[postRow]] = await db.query(
      "SELECT community_id FROM vine_posts WHERE id = ? LIMIT 1",
      [postId]
    );
    communityId = postRow?.community_id ?? null;
  }

  if (communityId) {
    const [communityMembers] = await db.query(
      "SELECT user_id FROM vine_community_members WHERE community_id = ?",
      [communityId]
    );
    return communityMembers.map((m) => Number(m.user_id)).filter((id) => Number.isFinite(id));
  }

  const [followers] = await db.query(
    "SELECT follower_id AS user_id FROM vine_follows WHERE following_id = ?",
    [actorId]
  );
  return followers.map((f) => Number(f.user_id)).filter((id) => Number.isFinite(id));
};

const notifyMentions = async ({ mentions, actorId, postId, commentId, type, dedupe = false }) => {
  if (!mentions?.length) return 0;
  await ensureAdvancedSettingsSchema();
  const mentionSet = new Set((mentions || []).map((m) => String(m || "").toLowerCase()).filter(Boolean));
  const hasAtAll = mentionSet.has("all");
  mentionSet.delete("all");

  const userRows = [];
  if (mentionSet.size > 0) {
    const explicitMentions = Array.from(mentionSet);
    const placeholders = explicitMentions.map(() => "?").join(", ");
    const [users] = await db.query(
      `SELECT id, username, mentions_privacy, tags_privacy FROM vine_users WHERE LOWER(username) IN (${placeholders})`,
      explicitMentions
    );
    userRows.push(...users);
  }

  if (hasAtAll) {
    const atAllIds = await resolveAtAllTargetIds({ actorId, postId });
    if (atAllIds.length > 0) {
      const placeholders = atAllIds.map(() => "?").join(", ");
      const [allUsers] = await db.query(
        `SELECT id, username, mentions_privacy, tags_privacy FROM vine_users WHERE id IN (${placeholders})`,
        atAllIds
      );
      userRows.push(...allUsers);
    }
  }

  const users = Array.from(
    new Map(userRows.map((u) => [Number(u.id), u])).values()
  );

  let notifiedCount = 0;
  for (const user of users) {
    if (Number(user.id) === Number(actorId)) continue;
    if (await isUserBlocked(user.id, actorId)) continue;
    if (await isUserBlocked(actorId, user.id)) continue;
    if (await isMutedBy(user.id, actorId)) continue;
    const privacyValue = String(
      type === "mention_post" || type === "mention_comment"
        ? user.mentions_privacy || "everyone"
        : user.tags_privacy || "everyone"
    ).toLowerCase();
    if (privacyValue === "no_one") continue;
    if (privacyValue === "followers") {
      const [[isFollower]] = await db.query(
        `
        SELECT 1 AS ok
        FROM vine_follows
        WHERE follower_id = ? AND following_id = ?
        LIMIT 1
        `,
        [actorId, user.id]
      );
      if (!isFollower?.ok) continue;
    }

    if (dedupe) {
      const [[existingNotification]] = await db.query(
        `
        SELECT id
        FROM vine_notifications
        WHERE user_id = ?
          AND actor_id = ?
          AND type = ?
          AND post_id <=> ?
          AND comment_id <=> ?
        LIMIT 1
        `,
        [user.id, actorId, type, postId || null, commentId || null]
      );
      if (existingNotification?.id) continue;
    }

    await db.query(
      `INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
       VALUES (?, ?, ?, ?, ?)`,
      [user.id, actorId, type, postId, commentId || null]
    );

    io.to(`user-${user.id}`).emit("notification");
    notifiedCount += 1;
  }

  if (notifiedCount > 0) {
    clearVineReadCache("notifications", "notifications-unread", "notifications-unseen");
  }
  return notifiedCount;
};

const resolveEligiblePostTagUserIds = async ({ mentions, actorId }) => {
  await ensureAdvancedSettingsSchema();
  const explicitMentions = Array.from(
    new Set(
      (mentions || [])
        .map((mention) => String(mention || "").trim().toLowerCase())
        .filter(Boolean)
    )
  ).filter((username) => username !== "all");

  if (!explicitMentions.length) return [];

  const placeholders = explicitMentions.map(() => "?").join(", ");
  const [users] = await db.query(
    `SELECT id, username, tags_privacy FROM vine_users WHERE LOWER(username) IN (${placeholders})`,
    explicitMentions
  );

  const taggedUserIds = [];
  for (const user of users || []) {
    const taggedUserId = Number(user.id || 0);
    if (!taggedUserId || taggedUserId === Number(actorId || 0)) continue;
    if (await isUserBlocked(taggedUserId, actorId)) continue;
    if (await isUserBlocked(actorId, taggedUserId)) continue;
    if (await isMutedBy(taggedUserId, actorId)) continue;

    const privacyValue = String(user.tags_privacy || "everyone").toLowerCase();
    if (privacyValue === "no_one") continue;
    if (privacyValue === "followers") {
      const [[isFollower]] = await db.query(
        `
        SELECT 1 AS ok
        FROM vine_follows
        WHERE follower_id = ? AND following_id = ?
        LIMIT 1
        `,
        [actorId, taggedUserId]
      );
      if (!isFollower?.ok) continue;
    }

    taggedUserIds.push(taggedUserId);
  }

  return taggedUserIds;
};

const syncPostTagLinks = async ({ postId, actorId, content }) => {
  const safePostId = Number(postId || 0);
  if (!safePostId) return;

  await ensurePostTagSchema();
  const mentions = extractMentions(String(content || ""));
  const taggedUserIds = await resolveEligiblePostTagUserIds({ mentions, actorId });

  await db.query("DELETE FROM vine_post_tags WHERE post_id = ?", [safePostId]);

  if (!taggedUserIds.length) return;

  const valuesSql = taggedUserIds.map(() => "(?, ?, NOW())").join(", ");
  const params = [];
  taggedUserIds.forEach((taggedUserId) => {
    params.push(safePostId, taggedUserId);
  });

  await db.query(
    `
    INSERT IGNORE INTO vine_post_tags (post_id, tagged_user_id, created_at)
    VALUES ${valuesSql}
    `,
    params
  );
};

const isPrivateHostname = (hostname) => {
  if (!hostname) return true;
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local")) return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
    const parts = h.split(".").map((n) => Number(n));
    if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  if (h === "::1" || h.startsWith("fe80") || h.startsWith("fc") || h.startsWith("fd")) {
    return true;
  }
  return false;
};

const isPublicAddress = (address) => {
  const value = String(address || "").toLowerCase();
  if (net.isIP(value) === 4) {
    const [a, b] = value.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0));
  }
  if (net.isIP(value) === 6) {
    return !(value === "::1" || value === "::" || value.startsWith("fc") || value.startsWith("fd") ||
      value.startsWith("fe80") || value.startsWith("::ffff:") || value.startsWith("2001:db8"));
  }
  return false;
};

const validatePreviewUrl = async (rawUrl) => {
  const parsed = new URL(rawUrl);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      (parsed.port && !["80", "443"].includes(parsed.port)) || isPrivateHostname(parsed.hostname)) {
    throw new Error("unsafe URL");
  }
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error("unsafe address");
  return parsed;
};

const fetchLinkPreview = async (url) => {
  try {
    const parsed = await validatePreviewUrl(url);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(parsed.href, {
      signal: controller.signal,
      // Redirects are deliberately not followed. A second request after a 3xx
      // response would need fresh DNS validation and a pinned destination.
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; VineBot/1.0)",
      },
    });
    clearTimeout(timeout);
    if (!res.ok || res.status >= 300) return null;

    const html = (await res.text()).slice(0, 1_000_000);
    const getMeta = (key) => {
      const escapedKey = String(key || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const attr = `(?:property|name)\\s*=\\s*[\"']${escapedKey}[\"']`;
      const content = `content\\s*=\\s*[\"']([^\"']+)[\"']`;
      const patterns = [
        new RegExp(`<meta[^>]+${attr}[^>]*${content}[^>]*>`, "i"),
        new RegExp(`<meta[^>]+${content}[^>]*${attr}[^>]*>`, "i"),
      ];
      for (const re of patterns) {
        const match = html.match(re);
        if (match?.[1]) {
          return match[1].trim().replace(/&amp;/gi, "&");
        }
      }
      return null;
    };
    const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = getMeta("og:title") || (titleTag ? titleTag[1].trim() : null) || parsed.hostname;
    const description = getMeta("og:description") || getMeta("description");
    const image =
      getMeta("og:image") ||
      getMeta("twitter:image") ||
      getMeta("twitter:image:src") ||
      (() => {
        const match = html.match(/<link[^>]+rel=[\"']image_src[\"'][^>]+href=[\"']([^\"']+)[\"'][^>]*>/i);
        return match?.[1] ? match[1].trim().replace(/&amp;/gi, "&") : null;
      })();
    const imageUrl = image ? new URL(image, parsed.href).href : null;
    const siteName = getMeta("og:site_name") || parsed.hostname;

    return {
      url: parsed.href,
      title,
      description,
      image: imageUrl,
      site_name: siteName,
      domain: parsed.hostname,
    };
  } catch (err) {
    return null;
  }
};

const backfillNewsLinkPreviews = async (rows = []) => {
  const candidates = rows
    .filter((row) => !row?.link_preview && row?.id)
    .map((row) => ({ row, url: extractFirstUrl(String(row.content || "")) }))
    .filter((item) => item.url)
    .slice(0, 8);

  if (!candidates.length) return rows;

  await asyncMapLimit(candidates, 3, async ({ row, url }) => {
    const preview = await fetchLinkPreview(url);
    if (!preview) return;
    row.link_preview = JSON.stringify(preview);
    try {
      await db.query("UPDATE vine_posts SET link_preview = ? WHERE id = ? AND (link_preview IS NULL OR link_preview = '')", [
        JSON.stringify(preview),
        Number(row.id),
      ]);
    } catch (error) {
      console.warn("Vine News preview backfill skipped:", error?.message || error);
    }
  });

  return rows;
};

router.post("/auth/register", async (req, res) => {
  try {
    const { username, display_name, email, password, accepted_eula, eula_version } = req.body;

    if (!username || !password) {
      return res.status(400).json({ message: "Username and password required" });
    }
    if (accepted_eula !== true) {
      return res.status(400).json({ message: "You must agree to Vine Terms before creating an account." });
    }
    await ensureEulaSchema();
    const agreedVersion = String(eula_version || "v1").slice(0, 20);

    // Check duplicate
    const [existing] = await db.query(
      "SELECT id FROM vine_users WHERE username = ? LIMIT 1",
      [username]
    );

    if (existing.length) {
      return res.status(400).json({ message: "Username already taken" });
    }

    const hash = await bcrypt.hash(password, 10);

    const [insertResult] = await db.query(
      `INSERT INTO vine_users (username, display_name, email, password_hash)
       VALUES (?, ?, ?, ?)`,
      [username, display_name || null, email || null, hash]
    );

    await db.query(
      "UPDATE vine_users SET eula_accepted_at = NOW(), eula_version = ? WHERE id = ?",
      [agreedVersion, insertResult.insertId]
    );

    // ✅ Send welcome email (non-blocking safe version)
    if (email) {
      sendVineWelcomeEmail(email, display_name || username)
        .then(() => console.log("📧 Vine welcome email sent"))
        .catch(err => console.warn("⚠️ Email failed but signup succeeded:", err.message));
    }

    res.json({ message: "Account created successfully" });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Registration failed" });
  }
});

router.post("/auth/login", async (req, res) => {
    try {
      await ensureLifecycleAnalyticsSchema();
      const { identifier, password } = req.body;
  
      if (!identifier || !password) {
        return res.status(400).json({ message: "Missing credentials" });
      }
  
      const [rows] = await db.query(
        "SELECT * FROM vine_users WHERE username = ? OR email = ? LIMIT 1",
        [identifier, identifier]
      );
  
      if (!rows.length) {
        return res.status(401).json({ message: "Invalid login" });
      }
  
      const user = rows[0];
      if (user?.delete_requested_at) {
        const dueAt = getAccountDeletionDueAt(user.delete_requested_at);
        if (dueAt && dueAt <= new Date()) {
          await purgeUserAccount(user.id);
          return res.status(403).json({ message: "Account deletion completed." });
        }
      }
  
      const ok = await bcrypt.compare(password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ message: "Invalid login" });
      }
  
      const sessionJti = crypto.randomBytes(16).toString("hex");
      const sessionMode = resolveRequestedSessionMode(req, req.body?.session_mode);
      const token = signVineSessionToken(user, sessionJti, sessionMode);

      // Optional analytics event: no-op if table does not exist
      try {
        await db.query(
          "INSERT INTO vine_login_events (user_id, created_at) VALUES (?, NOW())",
          [user.id]
        );
      } catch (_) {}
      try {
        await db.query(
          `
          INSERT INTO vine_user_sessions (user_id, session_jti, device_info, ip_address, created_at, last_seen_at)
          VALUES (?, ?, ?, ?, NOW(), NOW())
          `,
          [user.id, sessionJti, String(req.headers["user-agent"] || "").slice(0, 255), getClientIp(req)]
        );
      } catch (_) {}
  
      res.json({
        token,
        session_mode: sessionMode,
        user: buildVineAuthUser(user),
      });
  
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Login failed" });
    }
  });

router.get("/auth/session", authenticate, async (req, res) => {
  try {
    await recordDailyVineActivity({
      userId: req.user.id,
      sessionJti: req.user.jti,
      source: "session_check",
    }).catch((err) => {
      console.warn("Daily Vine activity record failed:", err?.message || err);
    });
    const [[user]] = await db.query(
      `
      SELECT id, username, display_name, email, is_admin, role, badge_type,
             delete_requested_at, deactivated_at
      FROM vine_users
      WHERE id = ?
      LIMIT 1
      `,
      [req.user.id]
    );

    if (!user) {
      return res.status(401).json({ message: "Session expired" });
    }

    const sessionMode = resolveRequestedSessionMode(
      req,
      req.get("x-spess-session-mode") || req.user?.session_mode
    );
    const token = signVineSessionToken(user, req.user.jti, sessionMode);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      authenticated: true,
      token,
      session_mode: sessionMode,
      user: buildVineAuthUser(user),
    });
  } catch (err) {
    console.error("Auth session check failed:", err);
    res.status(500).json({ message: "Failed to validate session" });
  }
});

router.post("/auth/renew", authenticate, async (req, res) => {
  try {
    await recordDailyVineActivity({
      userId: req.user.id,
      sessionJti: req.user.jti,
      source: "session_renew",
    }).catch((err) => {
      console.warn("Daily Vine activity record failed:", err?.message || err);
    });
    const [[user]] = await db.query(
      `
      SELECT id, username, display_name, email, is_admin, role, badge_type,
             delete_requested_at, deactivated_at
      FROM vine_users
      WHERE id = ?
      LIMIT 1
      `,
      [req.user.id]
    );

    if (!user) {
      return res.status(401).json({ message: "Session expired" });
    }

    const sessionMode = resolveRequestedSessionMode(
      req,
      req.body?.session_mode || req.user?.session_mode
    );
    const token = signVineSessionToken(user, req.user.jti, sessionMode);

    res.setHeader("Cache-Control", "no-store");
    res.json({
      renewed: true,
      token,
      session_mode: sessionMode,
      user: buildVineAuthUser(user),
    });
  } catch (err) {
    console.error("Auth renew failed:", err);
    res.status(500).json({ message: "Failed to renew session" });
  }
});

router.post("/auth/activity", authenticate, async (req, res) => {
  try {
    await recordDailyVineActivity({
      userId: req.user.id,
      sessionJti: req.user.jti,
      source: "session_activity",
    }).catch((err) => {
      console.warn("Daily Vine activity record failed:", err?.message || err);
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      activity_touched_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Auth activity touch failed:", err);
    res.status(500).json({ message: "Failed to keep session active" });
  }
});
  
  function auth(req, res, next) {
    const header = req.headers.authorization;
    if (!header) return res.status(401).json({ message: "No token" });
  
    try {
      const token = header.split(" ")[1];
      req.user = jwt.verify(token, JWT_SECRET);
      next();
    } catch {
      res.status(401).json({ message: "Invalid token" });
    }
  }

// middleware
async function requireVineAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ message: "No token" });

  try {
    const token = auth.split(" ")[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    if (req.user?.jti) {
      const [[session]] = await db.query(
        "SELECT revoked_at, last_seen_at FROM vine_user_sessions WHERE user_id = ? AND session_jti = ? LIMIT 1",
        [req.user.id, req.user.jti]
      );
      if (!session || session.revoked_at) {
        return res.status(401).json({ message: "Session expired" });
      }
      const lastSeenAt = new Date(session.last_seen_at || 0).getTime();
      if (!lastSeenAt || Date.now() - lastSeenAt > getVineSessionIdleMs(req.user, SESSION_IDLE_MS)) {
        await db.query(
          "UPDATE vine_user_sessions SET revoked_at = NOW() WHERE user_id = ? AND session_jti = ? AND revoked_at IS NULL",
          [req.user.id, req.user.jti]
        ).catch(() => {});
        return res.status(401).json({ message: "Session expired" });
      }
    }
    const [[userRow]] = await db.query(
      "SELECT delete_requested_at FROM vine_users WHERE id = ? LIMIT 1",
      [req.user.id]
    );
    const dueAt = getAccountDeletionDueAt(userRow?.delete_requested_at);
    if (dueAt && dueAt <= new Date()) {
      await purgeUserAccount(req.user.id);
      return res.status(403).json({ message: "Account deletion completed." });
    }

    // 🔑 UPDATE LAST ACTIVE
    await db.query(
      "UPDATE vine_users SET last_active_at = NOW() WHERE id = ?",
      [req.user.id]
    );
    if (req.user?.jti) {
      try {
        await db.query(
          "UPDATE vine_user_sessions SET last_seen_at = NOW() WHERE user_id = ? AND session_jti = ? AND revoked_at IS NULL",
          [req.user.id, req.user.jti]
        );
      } catch (_) {}
    }

    next();
  } catch {
    res.status(401).json({ message: "Invalid token" });
  }
}

const getCommunityRole = async (communityId, userId) => {
  const [[row]] = await db.query(
    `
    SELECT role
    FROM vine_community_members
    WHERE community_id = ? AND user_id = ?
    LIMIT 1
    `,
    [communityId, userId]
  );
  return row?.role || null;
};

const isCommunityMemberUser = async (communityId, userId) => {
  if (await getCommunityRole(communityId, userId)) return true;
  return isGuardianAccountById(userId);
};

const canAccessCommunityByVisibilityPolicy = async (userId, communityId) => {
  const uid = Number(userId || 0);
  const cid = Number(communityId || 0);
  if (!uid || !cid) return true;
  if (await isGuardianAccountById(uid)) return true;
  const [[community]] = await db.query(
    `
    SELECT is_private
    FROM vine_communities
    WHERE id = ?
    LIMIT 1
    `,
    [cid]
  );
  if (!community) return false;
  if (Number(community.is_private || 0) !== 1) return true;

  const [membership] = await db.query(
    "SELECT 1 FROM vine_community_members WHERE community_id = ? AND user_id = ? LIMIT 1",
    [cid, uid]
  );
  return membership.length > 0;
};

const isCommunityModOrOwner = (role) =>
  ["owner", "moderator"].includes(String(role || "").toLowerCase());

const isMemberOfPostCommunity = async (postId, userId) => {
  const [[post]] = await db.query(
    "SELECT id, community_id FROM vine_posts WHERE id = ? LIMIT 1",
    [postId]
  );
  if (!post) return { exists: false, allowed: false, community_id: null };
  if (!post.community_id) return { exists: true, allowed: true, community_id: null };

  const [membership] = await db.query(
    "SELECT 1 FROM vine_community_members WHERE community_id = ? AND user_id = ? LIMIT 1",
    [post.community_id, userId]
  );
  return {
    exists: true,
    allowed: membership.length > 0,
    community_id: Number(post.community_id),
  };
};

const extractTopicTag = (content = "") => {
  const m = String(content).match(/#([a-zA-Z0-9_]{2,40})/);
  return m ? m[1].toLowerCase() : null;
};

const publishDueScheduledPosts = async () => {
  await ensureCommunitySchema();
  const [rows] = await db.query(
    `
    SELECT *
    FROM vine_scheduled_posts
    WHERE status = 'pending'
      AND run_at <= NOW()
    ORDER BY run_at ASC
    LIMIT 50
    `
  );
  for (const row of rows) {
    try {
      const [publishResult] = await db.query(
        `
        INSERT INTO vine_posts
          (user_id, community_id, content, image_url, link_preview, topic_tag)
        VALUES
          (?, ?, ?, ?, ?, ?)
        `,
        [
          row.user_id,
          row.community_id,
          row.content || null,
          row.image_url || null,
          row.link_preview || null,
          row.topic_tag || null,
        ]
      );
      await syncPostTagLinks({
        postId: Number(publishResult.insertId),
        actorId: Number(row.user_id || 0),
        content: row.content || "",
      });
      await db.query(
        "UPDATE vine_scheduled_posts SET status = 'published' WHERE id = ?",
        [row.id]
      );
    } catch (e) {
      console.error("Publish scheduled post failed:", e);
    }
  }
};

const triggerScheduledPostPublishIfDue = async ({ force = false } = {}) => {
  const now = Date.now();
  if (!force && scheduledPostSweepInFlight) return;
  if (!force && now - lastScheduledPostSweepAt < SCHEDULED_POST_SWEEP_MS) return;

  scheduledPostSweepInFlight = true;
  lastScheduledPostSweepAt = now;
  try {
    await publishDueScheduledPosts();
  } catch (err) {
    console.error("Scheduled post sweep error:", err?.message || err);
  } finally {
    scheduledPostSweepInFlight = false;
    lastScheduledPostSweepAt = Date.now();
  }
};

let vineCommunityDiscoveryRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityDiscoveryRouter) {
    vineCommunityDiscoveryRouter = createVineCommunityDiscoveryRouter({
      db,
      authenticate,
      authOptional,
      ensureCommunitySchema,
      canAccessCommunityByVisibilityPolicy,
      isCommunityMemberUser,
      getCommunityRole,
    });
  }
  return vineCommunityDiscoveryRouter(req, res, next);
});

router.post("/communities", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const name = String(req.body?.name || "").trim();
    const description = String(req.body?.description || "").trim();
    const joinPolicy = ["open", "approval", "closed"].includes(String(req.body?.join_policy || "").trim())
      ? String(req.body.join_policy).trim()
      : "open";
    if (!name || name.length < 3) {
      return res.status(400).json({ message: "Community name must be at least 3 characters" });
    }
    let baseSlug = slugifyCommunityName(name) || `community-${Date.now()}`;
    let slug = baseSlug;
    let suffix = 1;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const [exists] = await db.query("SELECT 1 FROM vine_communities WHERE slug = ? LIMIT 1", [slug]);
      if (!exists.length) break;
      suffix += 1;
      slug = `${baseSlug}-${suffix}`;
    }

    const [created] = await db.query(
      `
      INSERT INTO vine_communities (name, slug, description, creator_id, join_policy, post_permission)
      VALUES (?, ?, ?, ?, ?, 'mods_only')
      `,
      [name.slice(0, 80), slug, description.slice(0, 280) || null, userId, joinPolicy]
    );

    await db.query(
      `
      INSERT INTO vine_community_members (community_id, user_id, role)
      VALUES (?, ?, 'owner')
      `,
      [created.insertId, userId]
    );
    clearVineReadCache("profile-header");

    const [[community]] = await db.query(
      "SELECT id, name, slug, description, join_policy, post_permission, auto_welcome_enabled, welcome_message, is_private, creator_id, created_at FROM vine_communities WHERE id = ?",
      [created.insertId]
    );
    res.json(community);
  } catch (err) {
    console.error("Create community error:", err);
    res.status(500).json({ message: "Failed to create community" });
  }
});

router.post("/communities/:id/join", authenticate, async (req, res) => {
  let userId = null;
  let communityId = null;
  let membershipDebugTable = "vine_community_members";
  try {
    await ensureCommunitySchema();
    userId = req.user.id;
    communityId = Number(req.params.id);
    if (!communityId) return res.status(400).json({ message: "Invalid community" });

    const [[community]] = await db.query(
      "SELECT id, slug, join_policy, creator_id, auto_welcome_enabled, welcome_message, name FROM vine_communities WHERE id = ? LIMIT 1",
      [communityId]
    );
    if (!community) return res.status(404).json({ message: "Community not found" });

    const [[alreadyMember]] = await db.query(
      "SELECT role FROM vine_community_members WHERE community_id = ? AND user_id = ? LIMIT 1",
      [communityId, userId]
    );
    if (alreadyMember) return res.json({ success: true, status: "member" });

    if (community.join_policy === "closed") {
      return res.status(403).json({ message: "This community is closed to new members" });
    }

    if (community.join_policy === "approval") {
      membershipDebugTable = "vine_community_join_requests";
      const answers = Array.isArray(req.body?.answers) ? req.body.answers.slice(0, 10) : [];
      await db.query(
        `
        INSERT INTO vine_community_join_requests (community_id, user_id, answers_json, status)
        VALUES (?, ?, ?, 'pending')
        ON DUPLICATE KEY UPDATE answers_json = VALUES(answers_json), status = 'pending', reviewed_at = NULL, reviewed_by = NULL
        `,
        [communityId, userId, JSON.stringify(answers)]
      );
      const [mods] = await db.query(
        `
        SELECT user_id
        FROM vine_community_members
        WHERE community_id = ?
          AND LOWER(role) IN ('owner', 'moderator')
          AND user_id != ?
        `,
        [communityId, userId]
      );
      for (const mod of mods) {
        await notifyUser({
          userId: mod.user_id,
          actorId: userId,
          type: "community_join_request",
          meta: {
            community_id: communityId,
            community_slug: community.slug || null,
            community_name: community.name || null,
          },
        });
      }
      return res.json({ success: true, status: "pending" });
    }

    await db.query(
      `
      INSERT INTO vine_community_members (community_id, user_id, role)
      VALUES (?, ?, 'member')
      ON DUPLICATE KEY UPDATE role = role
      `,
      [communityId, userId]
    );
    clearVineReadCache("profile-header");
    if (Number(community.auto_welcome_enabled) === 1) {
      const message = (community.welcome_message || "").trim() || `Welcome to ${community.name}!`;
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
        VALUES (?, ?, 'community_welcome', NULL, NULL)
        `,
        [userId, community.creator_id]
      );
      io.to(`user-${userId}`).emit("notification");
      console.log(`Community welcome: ${message}`);
    }
    res.json({ success: true, status: "member" });
  } catch (err) {
    if (err?.code === "ER_DUP_ENTRY" && userId && communityId) {
      await logCommunityMembershipConflict({
        routeKey: "community-join",
        tableName: membershipDebugTable,
        communityId,
        userId,
        err,
      });
      return res.status(409).json({
        message: "Community membership conflict detected. Debug details were logged on the backend.",
      });
    }
    console.error("Join community error:", err);
    res.status(500).json({ message: "Failed to join community" });
  }
});

router.delete("/communities/:id/leave", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const communityId = Number(req.params.id);
    if (!communityId) return res.status(400).json({ message: "Invalid community" });

    return res.status(403).json({
      message: "Members cannot leave communities themselves. Ask a community owner or moderator to remove you.",
    });
  } catch (err) {
    console.error("Leave community error:", err);
    res.status(500).json({ message: "Failed to process leave request" });
  }
});


router.get("/communities/:id/requests", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    if (!communityId) return res.status(400).json([]);

    const [[roleRow]] = await db.query(
      `
      SELECT role
      FROM vine_community_members
      WHERE community_id = ? AND user_id = ?
      LIMIT 1
      `,
      [communityId, userId]
    );
    if (!roleRow || !["owner", "moderator"].includes(String(roleRow.role || "").toLowerCase())) {
      return res.status(403).json([]);
    }

    const [rows] = await db.query(
      `
      SELECT
        r.id,
        r.user_id,
        r.status,
        r.answers_json,
        r.created_at,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified
      FROM vine_community_join_requests r
      JOIN vine_users u ON u.id = r.user_id
      WHERE r.community_id = ?
        AND r.status = 'pending'
      ORDER BY r.created_at ASC
      LIMIT 100
      `,
      [communityId]
    );
    res.json(rows);
  } catch (err) {
    console.error("Get community requests error:", err);
    res.status(500).json([]);
  }
});

let vineCommunitySettingsRouter = null;
router.use((req, res, next) => {
  if (!vineCommunitySettingsRouter) {
    vineCommunitySettingsRouter = createVineCommunitySettingsRouter({
      db,
      io,
      authenticate,
      authOptional,
      uploadAvatarMemory,
      uploadBannerMemory,
      ensureCommunitySchema,
      getCommunityRole,
      isCommunityMemberUser,
      normalizeImageBuffer,
      buildCommunityAvatarBuffer,
      buildCommunityBannerBuffer,
      uploadBufferToCloudinary,
      deleteCloudinaryByUrl,
      clearVineReadCache,
    });
  }
  return vineCommunitySettingsRouter(req, res, next);
});

router.patch("/communities/:id/members/:memberId/role", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const memberId = Number(req.params.memberId);
    const nextRole = String(req.body?.role || "").trim();
    if (!communityId || !memberId) return res.status(400).json({ message: "Invalid request" });
    if (!["member", "moderator"].includes(nextRole)) {
      return res.status(400).json({ message: "Invalid role" });
    }
    const role = await getCommunityRole(communityId, userId);
    if (String(role || "").toLowerCase() !== "owner") {
      return res.status(403).json({ message: "Only owner can change roles" });
    }
    await db.query(
      `
      UPDATE vine_community_members
      SET role = ?
      WHERE community_id = ? AND user_id = ? AND role != 'owner'
      `,
      [nextRole, communityId, memberId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Update member role error:", err);
    res.status(500).json({ message: "Failed to update role" });
  }
});

router.delete("/communities/:id/members/:memberId", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = Number(req.user.id);
    const communityId = Number(req.params.id);
    const memberId = Number(req.params.memberId);
    if (!communityId || !memberId) return res.status(400).json({ message: "Invalid request" });
    if (memberId === userId) {
      return res.status(400).json({ message: "Members cannot remove themselves from a community" });
    }

    const actorRole = String(await getCommunityRole(communityId, userId) || "").toLowerCase();
    if (!isCommunityModOrOwner(actorRole)) {
      return res.status(403).json({ message: "Not allowed" });
    }

    const [[targetRow]] = await db.query(
      `
      SELECT role
      FROM vine_community_members
      WHERE community_id = ? AND user_id = ?
      LIMIT 1
      `,
      [communityId, memberId]
    );
    if (!targetRow) return res.status(404).json({ message: "Member not found" });

    const targetRole = String(targetRow.role || "").toLowerCase();
    if (targetRole === "owner") {
      return res.status(403).json({ message: "Owner cannot be removed" });
    }
    if (actorRole === "moderator" && targetRole !== "member") {
      return res.status(403).json({ message: "Moderators can only remove members" });
    }

    await db.query(
      "DELETE FROM vine_community_members WHERE community_id = ? AND user_id = ? LIMIT 1",
      [communityId, memberId]
    );
    clearVineReadCache("profile-header");

    res.json({ success: true });
  } catch (err) {
    console.error("Kick community member error:", err);
    res.status(500).json({ message: "Failed to remove member" });
  }
});

router.post("/communities/:id/scheduled-posts", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const content = String(req.body?.content || "").trim();
    const runAt = String(req.body?.run_at || "").trim();
    if (!communityId || !content || !runAt) {
      return res.status(400).json({ message: "content and run_at are required" });
    }
    const role = await getCommunityRole(communityId, userId);
    if (!role) return res.status(403).json({ message: "Join this community first" });
    if (String(role || "").toLowerCase() !== "owner") {
      return res.status(403).json({ message: "Only community owner can schedule posts" });
    }
    const runDate = new Date(runAt);
    if (Number.isNaN(runDate.getTime()) || runDate.getTime() <= Date.now()) {
      return res.status(400).json({ message: "run_at must be in the future" });
    }
    const topicTag = extractTopicTag(content);
    await db.query(
      `
      INSERT INTO vine_scheduled_posts (community_id, user_id, content, run_at, topic_tag)
      VALUES (?, ?, ?, ?, ?)
      `,
      [communityId, userId, content, runDate, topicTag]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Create scheduled post error:", err);
    res.status(500).json({ message: "Failed to schedule post" });
  }
});

router.get("/communities/:id/scheduled-posts", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    if (!communityId) return res.status(400).json([]);
    const role = await getCommunityRole(communityId, userId);
    if (String(role || "").toLowerCase() !== "owner") return res.status(403).json([]);
    const [rows] = await db.query(
      `
      SELECT id, user_id, content, run_at, status, created_at
      FROM vine_scheduled_posts
      WHERE community_id = ? AND status = 'pending'
      ORDER BY run_at ASC
      `,
      [communityId]
    );
    res.json(rows);
  } catch (err) {
    console.error("Get scheduled posts error:", err);
    res.status(500).json([]);
  }
});

router.post("/communities/:id/events", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const title = String(req.body?.title || "").trim();
    const startsAt = String(req.body?.starts_at || "").trim();
    const description = String(req.body?.description || "").trim();
    const location = String(req.body?.location || "").trim();
    if (!communityId || !title || !startsAt) return res.status(400).json({ message: "title and starts_at required" });
    const role = await getCommunityRole(communityId, userId);
    if (!isCommunityModOrOwner(role)) return res.status(403).json({ message: "Not allowed" });
    await db.query(
      `
      INSERT INTO vine_community_events (community_id, creator_id, title, description, starts_at, location)
      VALUES (?, ?, ?, ?, ?, ?)
      `,
      [communityId, userId, title.slice(0, 140), description || null, new Date(startsAt), location || null]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Create community event error:", err);
    res.status(500).json({ message: "Failed to create event" });
  }
});

router.get("/communities/:slug/events", authOptional, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const [[community]] = await db.query("SELECT id FROM vine_communities WHERE slug = ? LIMIT 1", [req.params.slug]);
    if (!community) return res.status(404).json([]);
    const [rows] = await db.query(
      `
      SELECT id, title, description, starts_at, location, created_at
      FROM vine_community_events
      WHERE community_id = ?
      ORDER BY starts_at ASC
      LIMIT 100
      `,
      [community.id]
    );
    res.json(rows);
  } catch (err) {
    console.error("Get community events error:", err);
    res.status(500).json([]);
  }
});

let vineCommunityAttendanceRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityAttendanceRouter) {
    vineCommunityAttendanceRouter = createVineCommunityAttendanceRouter({
      db,
      authenticate,
      ensureCommunitySchema,
      ensureVinePerformanceSchema,
      getCommunityRole,
      isCommunityModOrOwner,
      buildVineCacheKey,
      readThroughVineCache,
      vineCacheTtls: VINE_CACHE_TTLS,
      clearVineReadCache,
    });
  }
  return vineCommunityAttendanceRouter(req, res, next);
});

router.get("/communities/:slug/media", authOptional, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const [[community]] = await db.query("SELECT id FROM vine_communities WHERE slug = ? LIMIT 1", [req.params.slug]);
    if (!community) return res.status(404).json([]);
    const [rows] = await db.query(
      `
      SELECT id, image_url, content, created_at
      FROM vine_posts
      WHERE community_id = ?
        AND image_url IS NOT NULL
        AND image_url != ''
      ORDER BY created_at DESC
      LIMIT 200
      `,
      [community.id]
    );
    res.json(rows);
  } catch (err) {
    console.error("Get community media error:", err);
    res.status(500).json([]);
  }
});

let vineCommunityLibraryRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityLibraryRouter) {
    vineCommunityLibraryRouter = createVineCommunityLibraryRouter({
      db,
      authenticate,
      uploadPostCloudinary,
      uploadCommunitySupportFile,
      ensureCommunitySchema,
      ensureVinePerformanceSchema,
      isCommunityMemberUser,
      buildVineCacheKey,
      readThroughVineCache,
      vineCacheTtls: VINE_CACHE_TTLS,
      getCommunityRole,
      isCommunityModOrOwner,
      isPdfFile,
      isVideoFile,
      uploadBufferToCloudinary,
      clearVineReadCache,
      deleteCloudinaryByUrl,
    });
  }
  return vineCommunityLibraryRouter(req, res, next);
});

let vineCommunityEClassRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityEClassRouter) {
    vineCommunityEClassRouter = createVineCommunityEClassRouter({
      db,
      authenticate,
      ensureCommunitySchema,
      getCommunityRole,
      isCommunityModOrOwner,
      notifyUsersBulk,
      io,
      endEClassRuntimeSession,
    });
  }
  return vineCommunityEClassRouter(req, res, next);
});

let vineCommunityAssignmentsRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityAssignmentsRouter) {
    vineCommunityAssignmentsRouter = createVineCommunityAssignmentsRouter({
      db,
      authenticate,
      uploadPostCloudinary,
      ensureCommunitySchema,
      ensureVinePerformanceSchema,
      getCommunityRole,
      isCommunityModOrOwner,
      isPdfFile,
      uploadBufferToCloudinary,
      notifyUser,
      notifyUsersBulk,
      clearVineReadCache,
      deleteCloudinaryByUrl,
      runVinePerfRoute,
      buildVineCacheKey,
      readThroughVineCache,
      vineCacheTtls: VINE_CACHE_TTLS,
      timedVineQuery,
      isCommunityMemberUser,
      isPracticalSubmissionFile,
      isStoredSubmissionUrl: isStoredVineUploadUrl,
    });
  }
  return vineCommunityAssignmentsRouter(req, res, next);
});

const summarizeLearnerBadges = (submissionRows = []) => {
  const submissions = Array.isArray(submissionRows) ? submissionRows : [];
  let totalOnTime = 0;
  let perfectCount = 0;
  let gradedCount = 0;
  let gradedTotal = 0;
  let normalizedCount = 0;
  let normalizedTotal = 0;

  for (const row of submissions) {
    const dueAt = row?.due_at ? new Date(row.due_at) : null;
    const submittedAt = row?.submitted_at ? new Date(row.submitted_at) : null;
    const score = Number(row?.score);
    const points = Number(row?.points);

    if (dueAt && submittedAt && submittedAt.getTime() <= dueAt.getTime()) {
      totalOnTime += 1;
    }
    if (
      row?.score !== null &&
      row?.score !== undefined &&
      Number.isFinite(score) &&
      Number.isFinite(points) &&
      points > 0 &&
      score >= points
    ) {
      perfectCount += 1;
    }
    if (row?.score !== null && row?.score !== undefined && Number.isFinite(score)) {
      gradedCount += 1;
      gradedTotal += score;
      if (Number.isFinite(points) && points > 0) {
        normalizedCount += 1;
        normalizedTotal += score / points;
      }
    }
  }

  const dueMap = new Map();
  for (const row of submissions) {
    if (!row?.due_at) continue;
    const assignmentId = Number(row.assignment_id);
    const dueAt = new Date(row.due_at).getTime();
    const submittedAt = row.submitted_at ? new Date(row.submitted_at).getTime() : null;
    const onTime = submittedAt !== null && submittedAt <= dueAt;
    if (!dueMap.has(assignmentId)) {
      dueMap.set(assignmentId, { dueAt, onTime });
    } else if (onTime) {
      const previous = dueMap.get(assignmentId);
      dueMap.set(assignmentId, { dueAt: previous.dueAt, onTime: true });
    }
  }

  const dueEntries = [...dueMap.values()].sort((a, b) => b.dueAt - a.dueAt);
  let currentStreak = 0;
  for (const entry of dueEntries) {
    if (entry.onTime) currentStreak += 1;
    else break;
  }

  const avgScore = gradedCount > 0 ? Number((gradedTotal / gradedCount).toFixed(2)) : null;
  const avgPercent =
    normalizedCount > 0 ? Number(((normalizedTotal / normalizedCount) * 100).toFixed(1)) : null;
  const badges = [];
  if (currentStreak >= 3) badges.push("🔥 On-Time Streak");
  if (perfectCount >= 1) badges.push("🎯 Perfect Score");
  if (submissions.length >= 5) badges.push("📚 Consistent Learner");
  if (avgPercent !== null && avgPercent >= 85 && gradedCount >= 3) badges.push("🏅 High Achiever");

  return {
    submission_count: submissions.length,
    total_on_time: totalOnTime,
    current_streak: currentStreak,
    avg_score: avgScore,
    avg_percent: avgPercent,
    badges,
  };
};

let vineCommunityInsightRouter = null;
router.use((req, res, next) => {
  if (!vineCommunityInsightRouter) {
    vineCommunityInsightRouter = createVineCommunityInsightRouter({
      db,
      authenticate,
      ensureCommunitySchema,
      getCommunityRole,
      isCommunityMemberUser,
      isCommunityModOrOwner,
      summarizeLearnerBadges,
    });
  }
  return vineCommunityInsightRouter(req, res, next);
});

router.post("/communities/:id/posts/:postId/pin", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const postId = Number(req.params.postId);
    if (!communityId || !postId) return res.status(400).json({ message: "Invalid request" });
    const role = await getCommunityRole(communityId, userId);
    if (!isCommunityModOrOwner(role)) return res.status(403).json({ message: "Not allowed" });
    const [[postRow]] = await db.query(
      `
      SELECT
        p.id,
        p.user_id,
        p.content,
        p.is_community_pinned,
        c.slug AS community_slug,
        c.name AS community_name
      FROM vine_posts p
      JOIN vine_communities c ON c.id = p.community_id
      WHERE p.id = ? AND p.community_id = ?
      LIMIT 1
      `,
      [postId, communityId]
    );
    if (!postRow?.id) return res.status(404).json({ message: "Post not found" });
    const wasPinned = Number(postRow.is_community_pinned) === 1;
    await db.query(
      `
      UPDATE vine_posts
      SET is_community_pinned = 1, community_pinned_at = NOW(), community_pinned_by = ?
      WHERE id = ? AND community_id = ?
      `,
      [userId, postId, communityId]
    );
    clearVineReadCache("community-posts");
    if (!wasPinned) {
      const [communityMembers] = await db.query(
        "SELECT user_id FROM vine_community_members WHERE community_id = ?",
        [communityId]
      );
      const recipientIds = communityMembers
        .map((row) => Number(row.user_id || 0))
        .filter((memberId) => memberId > 0 && memberId !== Number(userId));
      if (recipientIds.length) {
        await notifyUsersBulk({
          userIds: recipientIds,
          actorId: userId,
          type: "community_announcement",
          postId,
          meta: {
            community_id: communityId,
            community_slug: postRow.community_slug || null,
            community_name: postRow.community_name || null,
            post_id: postId,
            announcement_preview: String(postRow.content || "").trim().slice(0, 160) || null,
          },
        });
      }
    }
    res.json({ success: true });
  } catch (err) {
    console.error("Pin community post error:", err);
    res.status(500).json({ message: "Failed to pin post" });
  }
});

router.delete("/communities/:id/posts/:postId/pin", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const postId = Number(req.params.postId);
    if (!communityId || !postId) return res.status(400).json({ message: "Invalid request" });
    const role = await getCommunityRole(communityId, userId);
    if (!isCommunityModOrOwner(role)) return res.status(403).json({ message: "Not allowed" });
    await db.query(
      `
      UPDATE vine_posts
      SET is_community_pinned = 0, community_pinned_at = NULL, community_pinned_by = NULL
      WHERE id = ? AND community_id = ?
      `,
      [postId, communityId]
    );
    clearVineReadCache("community-posts");
    res.json({ success: true });
  } catch (err) {
    console.error("Unpin community post error:", err);
    res.status(500).json({ message: "Failed to unpin post" });
  }
});

router.post("/communities/:id/requests/:requestId/approve", authenticate, async (req, res) => {
  let userId = null;
  let communityId = null;
  let requestId = null;
  let targetUserId = null;
  try {
    await ensureCommunitySchema();
    userId = req.user.id;
    communityId = Number(req.params.id);
    requestId = Number(req.params.requestId);
    if (!communityId || !requestId) return res.status(400).json({ message: "Invalid request" });

    const [[roleRow]] = await db.query(
      `
      SELECT role
      FROM vine_community_members
      WHERE community_id = ? AND user_id = ?
      LIMIT 1
      `,
      [communityId, userId]
    );
    if (!roleRow || !["owner", "moderator"].includes(String(roleRow.role || "").toLowerCase())) {
      return res.status(403).json({ message: "Not allowed" });
    }

    const [[requestRow]] = await db.query(
      `
      SELECT user_id, status
      FROM vine_community_join_requests
      WHERE id = ? AND community_id = ?
      LIMIT 1
      `,
      [requestId, communityId]
    );
    if (!requestRow) return res.status(404).json({ message: "Request not found" });
    if (requestRow.status !== "pending") return res.status(400).json({ message: "Request already handled" });
    targetUserId = Number(requestRow.user_id || 0) || null;

    await db.query(
      `
      INSERT INTO vine_community_members (community_id, user_id, role)
      VALUES (?, ?, 'member')
      ON DUPLICATE KEY UPDATE role = role
      `,
      [communityId, requestRow.user_id]
    );
    clearVineReadCache("profile-header");

    await db.query(
      `
      UPDATE vine_community_join_requests
      SET status = 'approved', reviewed_at = NOW(), reviewed_by = ?
      WHERE id = ?
      `,
      [userId, requestId]
    );

    const [[community]] = await db.query(
      "SELECT creator_id, auto_welcome_enabled, welcome_message, name, slug FROM vine_communities WHERE id = ? LIMIT 1",
      [communityId]
    );
    await notifyUser({
      userId: requestRow.user_id,
      actorId: userId,
      type: "community_join_approved",
      meta: {
        community_id: communityId,
        community_slug: community?.slug || null,
        community_name: community?.name || null,
      },
    });
    if (community && Number(community.auto_welcome_enabled) === 1) {
      await db.query(
        `
        INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
        VALUES (?, ?, 'community_welcome', NULL, NULL)
        `,
        [requestRow.user_id, community.creator_id]
      );
      io.to(`user-${requestRow.user_id}`).emit("notification");
    }

    res.json({ success: true });
  } catch (err) {
    if (err?.code === "ER_DUP_ENTRY" && communityId && targetUserId) {
      await logCommunityMembershipConflict({
        routeKey: "community-request-approve",
        tableName: "vine_community_members",
        communityId,
        userId: targetUserId,
        requestId,
        err,
      });
      return res.status(409).json({
        message: "Community membership conflict detected during approval. Debug details were logged on the backend.",
      });
    }
    console.error("Approve community request error:", err);
    res.status(500).json({ message: "Failed to approve request" });
  }
});

router.post("/communities/:id/requests/:requestId/reject", authenticate, async (req, res) => {
  try {
    await ensureCommunitySchema();
    const userId = req.user.id;
    const communityId = Number(req.params.id);
    const requestId = Number(req.params.requestId);
    if (!communityId || !requestId) return res.status(400).json({ message: "Invalid request" });

    const [[roleRow]] = await db.query(
      `
      SELECT role
      FROM vine_community_members
      WHERE community_id = ? AND user_id = ?
      LIMIT 1
      `,
      [communityId, userId]
    );
    if (!roleRow || !["owner", "moderator"].includes(String(roleRow.role || "").toLowerCase())) {
      return res.status(403).json({ message: "Not allowed" });
    }

    await db.query(
      `
      UPDATE vine_community_join_requests
      SET status = 'rejected', reviewed_at = NOW(), reviewed_by = ?
      WHERE id = ? AND community_id = ? AND status = 'pending'
      `,
      [userId, requestId, communityId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Reject community request error:", err);
    res.status(500).json({ message: "Failed to reject request" });
  }
});

router.get("/communities/:slug/posts", authOptional, async (req, res) => {
  try {
    await ensureVinePerformanceSchema();
    await ensureCommunitySchema();
    await ensurePollSchema();
    void triggerScheduledPostPublishIfDue();
    const viewerId = Number(req.user?.id || 0) || null;
    const topic = String(req.query?.topic || "").trim().toLowerCase();
    const cacheKey = buildVineCacheKey("community-posts", req.params.slug, viewerId || 0, topic || "all");
    const [[community]] = await db.query(
      "SELECT id, name, slug FROM vine_communities WHERE slug = ? LIMIT 1",
      [req.params.slug]
    );
    if (!community) return res.status(404).json([]);
    if (!viewerId) return res.status(403).json([]);
    if (!(await isCommunityMemberUser(community.id, viewerId))) return res.status(403).json([]);

    const posts = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.communityPosts, async () => {
      const [baseRows] = await db.query(
        `
        SELECT
          CONCAT('post-', p.id) AS feed_id,
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.is_community_pinned,
          c.name AS community_name,
          c.slug AS community_slug,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          p.created_at AS sort_time,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.hide_like_counts,
          NULL AS revined_by,
          NULL AS reviner_username
        FROM vine_posts p
        JOIN vine_users u ON u.id = p.user_id
        LEFT JOIN vine_communities c ON c.id = p.community_id
        WHERE p.community_id = ?
        ${topic ? "AND p.topic_tag = ?" : ""}
        ORDER BY p.is_community_pinned DESC, p.community_pinned_at DESC, p.created_at DESC, p.id DESC
        LIMIT 100
        `,
        topic ? [community.id, topic] : [community.id]
      );
      return enrichVinePostRows(baseRows, viewerId);
    });
    res.json(posts);
  } catch (err) {
    console.error("Get community posts error:", err);
    res.status(500).json([]);
  }
});

router.post(
  "/communities/:id/memory-wall",
  requireVineAuth,
  uploadPostCloudinary.array("images", VINE_POST_MAX_MEDIA_FILES),
  async (req, res) => {
    try {
      await ensureCommunitySchema();
      await ensureVineRequestDedupSchema();
      await ensureVinePostSourceSchema();
      const userId = Number(req.user.id);
      const communityId = Number(req.params.id);
      const content = String(req.body?.content || "");
      const clientRequestId = normalizeClientRequestId(req.body?.client_request_id);
      if (!communityId) {
        return res.status(400).json({ message: "Invalid community" });
      }

      const [[community]] = await db.query(
        "SELECT id, slug FROM vine_communities WHERE id = ? LIMIT 1",
        [communityId]
      );
      if (!community) {
        return res.status(404).json({ message: "Community not found" });
      }

      const role = await getCommunityRole(communityId, userId);
      if (!role) {
        return res.status(403).json({ message: "Join this community to share memories" });
      }

      if (clientRequestId) {
        const [[existingPost]] = await db.query(
          `
          SELECT id
          FROM vine_posts
          WHERE user_id = ? AND client_request_id = ?
          LIMIT 1
          `,
          [userId, clientRequestId]
        );
        if (existingPost?.id) {
          const existingRow = await getVinePostRowById(existingPost.id, userId);
          return res.json(existingRow || { id: existingPost.id });
        }
      }

      let imageUrls = [];
      if (req.files?.length) {
        if (req.files.some((file) => isPdfFile(file))) {
          return res.status(400).json({ message: "Memory Wall only supports photos or video." });
        }
        const uploads = await asyncMapLimit(req.files, 3, async (file, idx) => {
          if (isVideoFile(file)) {
            return uploadBufferToCloudinary(file.buffer, {
              folder: "vine/posts",
              resource_type: "video",
            });
          }
          const normalized = await normalizeImageBuffer(file);
          return uploadBufferToCloudinary(normalized.buffer, {
            folder: "vine/posts",
            resource_type: "image",
          });
        });
        imageUrls = uploads.map((upload) => upload.secure_url);
      }

      if ((!content.trim() && imageUrls.length === 0) || String(content).trim().length > VINE_POST_MAX_LENGTH) {
        if (!content.trim() && imageUrls.length === 0) {
          return res.status(400).json({ message: "Memory cannot be empty" });
        }
        return res.status(400).json({ message: "Memory is too long" });
      }

      let linkPreview = null;
      const firstUrl = extractFirstUrl(content.trim());
      if (firstUrl) {
        linkPreview = await fetchLinkPreview(firstUrl);
      }

      const imageUrl = imageUrls.length > 0 ? JSON.stringify(imageUrls) : null;
      const postSourceLabel =
        normalizeVinePostSourceLabel(req.body?.post_source_label) ||
        summarizeVinePostSource(req.get("user-agent"));
      let createdPostId = null;
      try {
        const [result] = await db.query(
          `
          INSERT INTO vine_posts
            (user_id, community_id, content, image_url, link_preview, topic_tag, client_request_id, post_source_label, post_source_origin)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            userId,
            communityId,
            content.trim() || null,
            imageUrl,
            linkPreview ? JSON.stringify(linkPreview) : null,
            COMMUNITY_MEMORY_WALL_TAG,
            clientRequestId || null,
            postSourceLabel,
            postSourceLabel ? "live" : null,
          ]
        );
        createdPostId = Number(result.insertId);
      } catch (insertErr) {
        if (insertErr?.code !== "ER_DUP_ENTRY" || !clientRequestId) {
          throw insertErr;
        }
        const [[existingPost]] = await db.query(
          `
          SELECT id
          FROM vine_posts
          WHERE user_id = ? AND client_request_id = ?
          LIMIT 1
          `,
          [userId, clientRequestId]
        );
        if (!existingPost?.id) throw insertErr;
        const existingRow = await getVinePostRowById(existingPost.id, userId);
        return res.json(existingRow || { id: existingPost.id });
      }

      await syncPostTagLinks({
        postId: createdPostId,
        actorId: userId,
        content: content.trim() || "",
      });
      await notifyMentions({
        mentions: extractMentions(content.trim() || ""),
        actorId: userId,
        postId: createdPostId,
        commentId: null,
        type: "mention_post",
      });

      clearVineReadCache("community-posts");
      const post = await getVinePostRowById(createdPostId, userId);
      emitVineFeedUpdated({
        type: "post_created",
        postId: createdPostId,
        communityId,
        authorId: userId,
      });
      return res.json(post);
    } catch (err) {
      console.error("Create memory wall post error:", err);
      return res.status(500).json({ message: "Failed to post memory" });
    }
  }
);

  // create posts
router.get("/posts", authOptional, requireUnrestrictedVineAccess, async (req, res) => {
    try {
      const viewerId = req.user?.id || null;
      const sessionJti = req.user?.jti || null;
      const feedTag = String(req.query.tag || "").trim().replace(/^#/, "").toLowerCase();
      const feedTab = String(req.query.tab || "for-you").trim().toLowerCase() === "news" ? "news" : "for-you";
      const cursor = parseFeedCursor(req.query);
      const rows = await runVinePerfRoute(
        "feed",
        {
          viewer_id: Number(viewerId || 0),
          tag: feedTag || null,
          tab: feedTab,
          cursor_time: cursor.time ? cursor.time.toISOString() : null,
          cursor_feed_id: cursor.feedId || null,
        },
        async (perfCtx) => {
          await ensureVinePerformanceSchema();
          await ensureCommunitySchema();
          await ensurePollSchema();
          triggerNewsIngestIfDue();
          void triggerScheduledPostPublishIfDue();
          const cacheKey = buildVineCacheKey(
            "feed",
            viewerId || 0,
            feedTab,
            feedTag || "all",
            cursor.time ? cursor.time.toISOString() : "first-page",
            cursor.feedId || "start"
          );

          return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.feed, async () => {
            return getFeedPageData(
              {
                viewerId,
                feedTag,
                feedTab,
                cursor,
              },
              perfCtx
            );
          });
        }
      );

      if (viewerId && !cursor.time && !cursor.feedId) {
        void recordVineUserEvent({
          userId: viewerId,
          sessionJti,
          eventType: "feed_view",
          eventValue: getAnalyticsDayKey(),
          metadata: {
            tab: feedTab,
            tag: feedTag || null,
          },
        }).catch((err) => {
          console.warn("Feed view analytics event failed:", err?.message || err);
        });
      }

      if (rows?.nextCursor?.time && rows?.nextCursor?.feedId) {
        res.set("X-Vine-Next-Cursor-Time", rows.nextCursor.time);
        res.set("X-Vine-Next-Cursor-Feed", rows.nextCursor.feedId);
      } else {
        res.set("X-Vine-Next-Cursor-Time", "");
        res.set("X-Vine-Next-Cursor-Feed", "");
      }

      res.json(Array.isArray(rows?.items) ? rows.items : []);
    } catch (err) {
      console.error("Feed error:", err);
      res.status(500).json([]);
    }
  });

router.post("/news/refresh", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can refresh news." });
    }
    await ingestExternalNews();
    lastNewsIngestAt = Date.now();
    const schedule = await getNewsScheduleSettings();
    lastNewsIngestDayKey = getNewsZonedParts(schedule.timezone).dayKey;
    res.json({ success: true });
  } catch (err) {
    console.error("Manual news refresh error:", err);
    res.status(500).json({ message: "Failed to refresh news" });
  }
});

router.get("/news/settings", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can view news settings." });
    }
    const settings = await getNewsScheduleSettings();
    res.json(settings);
  } catch (err) {
    console.error("News settings fetch error:", err);
    res.status(500).json({ message: "Failed to load news settings" });
  }
});

router.put("/news/settings", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can update news settings." });
    }

    const payload = {
      timezone: req.body?.timezone,
      daily_hour: req.body?.daily_hour,
      daily_minute: req.body?.daily_minute,
      allowed_weekdays: Array.isArray(req.body?.allowed_weekdays)
        ? req.body.allowed_weekdays
        : req.body?.allowed_weekdays,
    };

    const settings = await saveNewsScheduleSettings(payload, user.id || null);
    res.json({ success: true, settings });
  } catch (err) {
    console.error("News settings update error:", err);
    res.status(500).json({ message: "Failed to save news settings" });
  }
});

router.get("/system-notice/settings", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can view the login notice." });
    }

    const settings = await getCurrentVineSystemNotice({ includeDisabled: true });
    res.json(settings || normalizeSystemNoticeSettings({}));
  } catch (err) {
    console.error("System notice settings fetch error:", err);
    res.status(500).json({ message: "Failed to load login notice" });
  }
});

router.get("/auth-theme/settings/public", managedVisualNoCache, async (_req, res) => {
  try {
    const settings = await getCurrentVineAuthTheme();
    res.json(settings);
  } catch (err) {
    console.error("Auth theme public fetch error:", err);
    res.status(500).json({ message: "Failed to load auth theme" });
  }
});

router.get("/auth-theme/settings", managedVisualNoCache, authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can view the auth theme." });
    }

    const settings = await getCurrentVineAuthTheme();
    res.json(settings);
  } catch (err) {
    console.error("Auth theme settings fetch error:", err);
    res.status(500).json({ message: "Failed to load auth theme" });
  }
});

router.post(
  "/auth-theme/cover",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("cover"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can update the auth cover." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a cover image." });
      }

      const current = await getCurrentVineAuthTheme({ force: true });
      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildAuthThemeCoverBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/auth-theme",
        public_id: `cover-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      const saved = await saveVineAuthThemeSettings(
        {
          ...current,
          cover_url: upload.secure_url,
        },
        user.id || null
      );

      if (current?.cover_url && current.cover_url !== saved.cover_url) {
        await deleteCloudinaryByUrl(current.cover_url);
      }

      res.json({ success: true, settings: saved });
    } catch (err) {
      console.error("Auth theme cover upload error:", err);
      res.status(500).json({ message: "Failed to upload auth cover" });
    }
  }
);

router.put("/auth-theme/settings", managedVisualNoCache, authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can update the auth theme." });
    }

    const current = await getCurrentVineAuthTheme({ force: true });
    const nextCoverUrl =
      req.body?.cover_url === undefined ? current?.cover_url : String(req.body?.cover_url || "").trim();
    const settings = await saveVineAuthThemeSettings(
      {
        cover_url: nextCoverUrl,
        effect_preset: req.body?.effect_preset,
        form_alignment: req.body?.form_alignment,
      },
      user.id || null
    );

    if (current?.cover_url && current.cover_url !== settings.cover_url) {
      await deleteCloudinaryByUrl(current.cover_url);
    }

    res.json({ success: true, settings });
  } catch (err) {
    console.error("Auth theme settings update error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save auth theme",
    });
  }
});

router.get("/site-visuals/public", managedVisualNoCache, async (_req, res) => {
  try {
    const settings = await getCurrentSiteVisualSettings();
    res.json(settings);
  } catch (err) {
    console.error("Site visuals public fetch error:", err);
    res.status(500).json({ message: "Failed to load site visuals" });
  }
});

router.get("/site-visuals/settings", managedVisualNoCache, authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can view site visuals." });
    }
    const settings = await getCurrentSiteVisualSettings();
    res.json(settings);
  } catch (err) {
    console.error("Site visuals settings fetch error:", err);
    res.status(500).json({ message: "Failed to load site visuals" });
  }
});

router.post(
  "/site-visuals/home-hero",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("hero"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload the homepage hero." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a homepage image." });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildSiteHeroBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals",
        public_id: `home-hero-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.secure_url || upload.url });
    } catch (err) {
      console.error("Site hero upload error:", err);
      res.status(500).json({ message: "Failed to upload homepage image" });
    }
  }
);

router.post(
  "/site-visuals/headteacher-image",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("headteacher"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload the headteacher portrait." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a headteacher image." });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildHeadteacherPortraitBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals",
        public_id: `headteacher-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.secure_url || upload.url });
    } catch (err) {
      console.error("Headteacher portrait upload error:", err);
      res.status(500).json({ message: "Failed to upload the headteacher image" });
    }
  }
);

router.post(
  "/site-visuals/boarding-login",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("boarding"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload the Boarding login cover." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a Boarding login image." });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildBoardingLoginBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals",
        public_id: `boarding-login-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.secure_url || upload.url });
    } catch (err) {
      console.error("Boarding login upload error:", err);
      res.status(500).json({ message: "Failed to upload Boarding login image" });
    }
  }
);

router.post(
  "/site-visuals/activities-banner",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("banner"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload the Activities banner." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose an Activities banner image." });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildSiteHeroBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals",
        public_id: `activities-banner-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.secure_url || upload.url });
    } catch (err) {
      console.error("Activities banner upload error:", err);
      res.status(500).json({ message: "Failed to upload Activities banner" });
    }
  }
);

router.post(
  "/site-visuals/contact-hero",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("contact"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload the Contact hero." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a Contact hero image." });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildSiteHeroBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals",
        public_id: `contact-hero-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.secure_url || upload.url });
    } catch (err) {
      console.error("Contact hero upload error:", err);
      res.status(500).json({ message: "Failed to upload Contact hero" });
    }
  }
);

router.post(
  "/site-visuals/activities-gallery",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.array("images", 48),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload Activities gallery images." });
      }
      const files = Array.isArray(req.files) ? req.files : [];
      if (!files.length) {
        return res.status(400).json({ message: "Please choose at least one Activities image." });
      }

      const uploadedUrls = [];
      for (const file of files) {
        const normalized = await normalizeImageBuffer(file);
        const prepared = await buildSiteAuthSlideBuffer(normalized.buffer);
        const upload = await uploadBufferToR2(prepared.buffer, {
          folder: "vine/site-visuals",
          public_id: `activities-gallery-${Date.now()}-${crypto.randomUUID()}`,
          resource_type: "image",
          format: "jpg",
        });
        uploadedUrls.push(upload.secure_url || upload.url);
      }

      res.json({ success: true, urls: uploadedUrls });
    } catch (err) {
      console.error("Activities gallery upload error:", err);
      res.status(500).json({ message: "Failed to upload Activities gallery images" });
    }
  }
);

router.post(
  "/site-visuals/ark-auth-slides",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.array("slides", 12),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload Ark auth slides." });
      }
      const files = Array.isArray(req.files) ? req.files : [];
      if (!files.length) {
        return res.status(400).json({ message: "Please choose at least one slide image." });
      }

      const uploadedUrls = [];
      for (const file of files) {
        const normalized = await normalizeImageBuffer(file);
        const prepared = await buildSiteAuthSlideBuffer(normalized.buffer);
        const upload = await uploadBufferToR2(prepared.buffer, {
          folder: "vine/site-visuals",
          public_id: `ark-auth-slide-${Date.now()}-${crypto.randomUUID()}`,
          resource_type: "image",
          format: "jpg",
        });
        uploadedUrls.push(upload.secure_url || upload.url);
      }

      res.json({ success: true, urls: uploadedUrls });
    } catch (err) {
      console.error("Ark auth slides upload error:", err);
      res.status(500).json({ message: "Failed to upload Ark auth slides" });
    }
  }
);

router.post(
  "/site-visuals/spess-news-image",
  managedVisualNoCache,
  authenticate,
  requireR2Storage,
  uploadBannerMemory.single("image"),
  async (req, res) => {
    try {
      const user = req.user || {};
      if (!isModeratorAccount(user)) {
        return res.status(403).json({ message: "Only moderators can upload SPESS News images." });
      }
      if (!req.file) {
        return res.status(400).json({ message: "Please choose a news image." });
      }
      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildSpessNewsImageBuffer(normalized.buffer);
      const upload = await uploadBufferToR2(prepared.buffer, {
        folder: "vine/site-visuals/spess-news",
        public_id: `news-${Date.now()}-${crypto.randomUUID()}`,
        resource_type: "image",
        format: "jpg",
      });

      res.json({ success: true, url: upload.url, provider: "cloudflare-r2" });
    } catch (err) {
      console.error("SPESS News R2 image upload error:", err);
      res.status(500).json({ message: "Failed to upload SPESS News image" });
    }
  }
);

router.put("/site-visuals/spess-news", managedVisualNoCache, authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can publish SPESS News." });
    }

    const current = await getCurrentSiteVisualSettings({ force: true });
    const heading = String(req.body?.heading || "").trim();
    const body = String(req.body?.body || "").trim();
    const postedOnInput = String(req.body?.posted_on || "").trim();
    const postedOn = /^\d{4}-\d{2}-\d{2}$/.test(postedOnInput)
      ? postedOnInput
      : current.spess_news_posted_on || getSiteVisualsDateStamp();
    const imageUrl = req.body?.image_url === undefined
      ? current.spess_news_image_url
      : String(req.body?.image_url || "").trim();
    const published = Number(req.body?.published) === 1 || req.body?.published === true;

    if (heading.length > 180) {
      return res.status(400).json({ message: "SPESS News headings can be up to 180 characters." });
    }
    const wordCount = countWords(body);
    if (wordCount > SPESS_NEWS_MAX_WORDS) {
      return res.status(400).json({
        message: `SPESS News can contain up to ${SPESS_NEWS_MAX_WORDS} words. This draft has ${wordCount}.`,
      });
    }
    if (published && (!heading || !body)) {
      return res.status(400).json({ message: "Add both a heading and story before publishing SPESS News." });
    }
    if (imageUrl && !isR2Url(imageUrl)) {
      return res.status(400).json({ message: "SPESS News images must be stored in Cloudflare R2." });
    }

    const settings = await saveSiteVisualSettings(
      {
        spess_news_heading: heading,
        spess_news_body: body,
        spess_news_posted_on: postedOn,
        spess_news_image_url: imageUrl,
        spess_news_published: published,
      },
      user.id || null
    );

    if (current.spess_news_image_url && current.spess_news_image_url !== settings.spess_news_image_url) {
      await deleteR2ObjectByUrl(current.spess_news_image_url);
    }

    res.json({ success: true, settings });
  } catch (err) {
    console.error("SPESS News settings update error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save SPESS News",
    });
  }
});

router.put("/site-visuals/settings", managedVisualNoCache, authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can update site visuals." });
    }

    const current = await getCurrentSiteVisualSettings({ force: true });
    const nextSlides = Array.isArray(req.body?.ark_auth_slides)
      ? req.body.ark_auth_slides
      : current.ark_auth_slides;
    const nextActivitiesGallery = Array.isArray(req.body?.activities_gallery)
      ? req.body.activities_gallery
      : current.activities_gallery;
    const nextActivitiesLatestBatch = Array.isArray(req.body?.activities_latest_batch)
      ? req.body.activities_latest_batch
      : current.activities_latest_batch;
    const nextActivitiesLatestDay =
      req.body?.activities_latest_day === undefined
        ? current.activities_latest_day
        : String(req.body?.activities_latest_day || "").trim();
    const nextCreateCommunityEnabled =
      req.body?.create_community_enabled === undefined
        ? current.create_community_enabled
        : Number(req.body?.create_community_enabled) === 1 || req.body?.create_community_enabled === true;
    const nextHomepageContent =
      req.body?.homepage_content === undefined
        ? current.homepage_content
        : req.body.homepage_content;
    const settings = await saveSiteVisualSettings(
      {
        home_hero_url:
          req.body?.home_hero_url === undefined
            ? current.home_hero_url
            : String(req.body?.home_hero_url || "").trim(),
        boarding_login_url:
          req.body?.boarding_login_url === undefined
            ? current.boarding_login_url
            : String(req.body?.boarding_login_url || "").trim(),
        ark_auth_slides: nextSlides,
        activities_banner_url:
          req.body?.activities_banner_url === undefined
            ? current.activities_banner_url
            : String(req.body?.activities_banner_url || "").trim(),
        contact_hero_url:
          req.body?.contact_hero_url === undefined
            ? current.contact_hero_url
            : String(req.body?.contact_hero_url || "").trim(),
        activities_gallery: nextActivitiesGallery,
        activities_latest_batch: nextActivitiesLatestBatch,
        activities_latest_day: nextActivitiesLatestDay,
        create_community_enabled: nextCreateCommunityEnabled,
        homepage_content: nextHomepageContent,
      },
      user.id || null
    );

    const removedUrls = [
      ...new Set(
        [
          ...(current.home_hero_url && current.home_hero_url !== settings.home_hero_url
            ? [current.home_hero_url]
            : []),
          ...(current.boarding_login_url &&
          current.boarding_login_url !== settings.boarding_login_url
            ? [current.boarding_login_url]
            : []),
          ...(current.activities_banner_url &&
          current.activities_banner_url !== settings.activities_banner_url
            ? [current.activities_banner_url]
            : []),
          ...(current.contact_hero_url &&
          current.contact_hero_url !== settings.contact_hero_url
            ? [current.contact_hero_url]
            : []),
          ...(current.homepage_content?.headteacher?.image_url &&
          current.homepage_content.headteacher.image_url !== settings.homepage_content?.headteacher?.image_url
            ? [current.homepage_content.headteacher.image_url]
            : []),
          ...current.ark_auth_slides.filter((url) => !settings.ark_auth_slides.includes(url)),
          ...current.activities_gallery.filter((url) => !settings.activities_gallery.includes(url)),
        ].filter(Boolean)
      ),
    ];
    for (const url of removedUrls) {
      await deleteCloudinaryByUrl(url);
    }

    res.json({ success: true, settings });
  } catch (err) {
    console.error("Site visuals settings update error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save site visuals",
    });
  }
});

router.put("/system-notice/settings", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can update the login notice." });
    }

    const settings = await saveSystemNoticeSettings(
      {
        enabled: req.body?.enabled,
        title: req.body?.title,
        message: req.body?.message,
      },
      user.id || null
    );

    res.json({ success: true, settings });
  } catch (err) {
    console.error("System notice settings update error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save login notice",
    });
  }
});

router.get("/news/health", authenticate, async (req, res) => {
  try {
    const user = req.user || {};
    if (!isModeratorAccount(user)) {
      return res.status(403).json({ message: "Only moderators can view news health." });
    }
    const scheduleSettings = await getNewsScheduleSettings();
    const rssFeeds = (process.env.NEWS_RSS_FEEDS || "").trim();
    const feeds = rssFeeds
      ? rssFeeds.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const checks = [];
    for (const feed of feeds.slice(0, 12)) {
      try {
        const r = await fetch(feed, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
        });
        const text = r.ok ? await r.text() : "";
        const parsed = r.ok ? parseRssItems(text, new URL(feed).hostname) : [];
        const runtime = newsFeedRuntimeStats.get(feed);
        checks.push({
          feed,
          ok: r.ok,
          status: r.status,
          parsed_items: parsed.length,
          runtime: runtime || null,
        });
      } catch (err) {
        const runtime = newsFeedRuntimeStats.get(feed);
        checks.push({
          feed,
          ok: false,
          status: null,
          parsed_items: 0,
          error: String(err?.message || err),
          runtime: runtime || null,
        });
      }
    }
    const runtime_feeds = Array.from(newsFeedRuntimeStats.values()).sort((a, b) =>
      String(a.feed).localeCompare(String(b.feed))
    );

    const [[ingestRow]] = await db.query(
      "SELECT COUNT(*) AS total, MAX(ingested_at) AS last_ingested_at FROM vine_news_ingest"
    );
    const [sources] = await db.query(
      `
      SELECT source, COUNT(*) AS total
      FROM vine_news_ingest
      GROUP BY source
      ORDER BY total DESC
      LIMIT 20
      `
    );

    res.json({
      feeds: checks,
      ingest: {
        total: Number(ingestRow?.total || 0),
        last_ingested_at: ingestRow?.last_ingested_at || null,
        by_source: sources || [],
      },
      runtime: {
        in_flight: newsIngestInFlight,
        last_ingest_at: lastNewsIngestAt ? new Date(lastNewsIngestAt).toISOString() : null,
        mode: "daily",
        timezone: scheduleSettings.timezone,
        daily_hour: scheduleSettings.daily_hour,
        daily_minute: scheduleSettings.daily_minute,
        allowed_weekdays: scheduleSettings.allowed_weekdays,
        last_ingest_day_key: lastNewsIngestDayKey || null,
        feeds: runtime_feeds,
      },
    });
  } catch (err) {
    console.error("News health error:", err);
    res.status(500).json({ message: "Failed to load news health" });
  }
});

const fetchSharedPostRow = async (postId) => {
  await ensureVinePostSourceSchema();
  const [[post]] = await db.query(
    `
    SELECT
      p.id,
      p.content,
      p.image_url,
      p.link_preview,
      p.post_source_label,
      p.created_at,
      (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id) AS likes,
      (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) AS comments,
      (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id) AS revines,
      u.username,
      u.display_name,
      u.avatar_url
    FROM vine_posts p
    JOIN vine_users u ON u.id = p.user_id
    WHERE p.id = ?
    LIMIT 1
    `,
    [postId]
  );
  return post || null;
};

const resolveVineFrontendBase = (req) => {
  const requestProto = String(req.get("x-forwarded-proto") || req.protocol || "https")
    .split(",")[0]
    .trim() || "https";
  const requestHost = String(req.get("x-forwarded-host") || req.get("host") || "")
    .split(",")[0]
    .trim();
  const explicitBase = String(process.env.VINE_PUBLIC_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (explicitBase) return explicitBase;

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

  return `${requestProto}://${requestHost}`.replace(/\/+$/, "");
};

const absolutizeVinePreviewUrl = (value, frontendBase) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${frontendBase}${raw.startsWith("/") ? "" : "/"}${raw}`;
};

const extractSharedPreviewImage = (post, frontendBase) => {
  let previewImage = "";
  try {
    const arr = JSON.parse(post?.image_url || "[]");
    if (Array.isArray(arr)) {
      previewImage =
        arr.find((u) => typeof u === "string" && isLikelyImageUrl(u)) || "";
    }
  } catch {
    previewImage = "";
  }
  if (!previewImage && post?.link_preview) {
    try {
      const link = typeof post.link_preview === "string"
        ? JSON.parse(post.link_preview)
        : post.link_preview;
      const candidate = String(link?.image || "").trim();
      previewImage = isLikelyImageUrl(candidate) ? candidate : "";
    } catch {
      previewImage = "";
    }
  }
  return absolutizeVinePreviewUrl(previewImage, frontendBase);
};

const resolveSharePreviewImageType = (value) => {
  const raw = String(value || "").toLowerCase();
  if (!raw) return "image/png";
  if (/\.avif(\?|$)/i.test(raw)) return "image/avif";
  if (/\.gif(\?|$)/i.test(raw)) return "image/gif";
  if (/\.webp(\?|$)/i.test(raw)) return "image/webp";
  if (/\.svg(\?|$)/i.test(raw)) return "image/svg+xml";
  if (/\.jpe?g(\?|$)/i.test(raw)) return "image/jpeg";
  return "image/png";
};

const buildSharePreviewImagePayload = async (imageUrl) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const imageRes = await fetch(imageUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; VinePreviewBot/1.0)",
      },
    });
    if (!imageRes.ok) {
      throw new Error(`image fetch failed (${imageRes.status})`);
    }
    const contentType = String(imageRes.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("image/")) {
      throw new Error("preview source is not an image");
    }
    const sourceBody = Buffer.from(await imageRes.arrayBuffer());
    try {
      const body = await sharp(sourceBody)
        .rotate()
        .resize(1200, 630, {
          fit: "cover",
          position: sharp.strategy.attention,
          withoutEnlargement: false,
        })
        .jpeg({ quality: 80, mozjpeg: true, chromaSubsampling: "4:2:0" })
        .toBuffer();
      return { body, contentType: "image/jpeg" };
    } catch (err) {
      console.warn("Share preview image transform fallback:", err?.message || err);
      return { body: sourceBody, contentType };
    }
  } finally {
    clearTimeout(timeout);
  }
};

const handleSharePreviewImage = async (req, res) => {
  try {
    const postId = Number(req.params.id);
    if (!postId) return res.status(400).send("Invalid post");

    const post = await fetchSharedPostRow(postId);
    if (!post) return res.status(404).send("Post not found");

    const frontendBase = resolveVineFrontendBase(req);
    const previewImage = extractSharedPreviewImage(post, frontendBase);
    if (!previewImage) {
      return res.redirect(302, `${frontendBase}/vine-og-badge.png`);
    }

    try {
      const payload = await buildSharePreviewImagePayload(previewImage);
      res.setHeader("Content-Type", payload.contentType || resolveSharePreviewImageType(previewImage));
      res.setHeader("Cache-Control", "public, max-age=900, s-maxage=900");
      res.setHeader("Content-Disposition", 'inline; filename="spess-vine-share.jpg"');
      return res.send(payload.body);
    } catch (err) {
      console.warn("Share preview image fallback:", err?.message || err);
      return res.redirect(302, `${frontendBase}/vine-og-badge.png`);
    }
  } catch (err) {
    console.error("Share preview image error:", err);
    return res.status(500).send("Failed to load preview image");
  }
};

router.get("/share/:id/image", handleSharePreviewImage);
router.get("/share/:id/image.jpg", handleSharePreviewImage);

router.get("/share/:id", async (req, res) => {
  try {
    const postId = Number(req.params.id);
    if (!postId) return res.status(400).send("Invalid post");

    const post = await fetchSharedPostRow(postId);
    if (!post) return res.status(404).send("Post not found");

    const requestProto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim() || "https";
    const requestHost = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
    const frontendBase = resolveVineFrontendBase(req);
    const appTarget = `${frontendBase}/vine/post/${postId}`;
    const requestPath = String(req.originalUrl || `/api/vine/share/${postId}`);
    const shareUrl = `${requestProto}://${requestHost}${
      requestPath.startsWith("/") ? "" : "/"
    }${requestPath}`;
    const userAgent = String(req.get("user-agent") || "").toLowerCase();
    const isSocialCrawler = /(facebookexternalhit|facebot|whatsapp|twitterbot|xbot|slackbot|discordbot|linkedinbot|telegrambot|skypeuripreview|embedly|pinterest|vkshare|googlebot|bingbot|crawler|bot)/i.test(
      userAgent
    );

    const rawText = String(post.content || "")
      .replace(/^\s*\[\[feeling:[^\]]+\]\]\s*/i, "")
      .replace(/^\s*\[\[postbg:[^\]]+\]\]\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();

    const sourcePreviewImage = extractSharedPreviewImage(post, frontendBase);
    const hasVisualPreview = Boolean(sourcePreviewImage);
    let previewImage = `${requestProto}://${requestHost}${String(req.baseUrl || "/api/vine")}/share/${postId}/image.jpg`;
    if (!previewImage) {
      previewImage = `${frontendBase}/vine-og-badge.png`;
    }
    if (!previewImage) {
      previewImage = `${frontendBase}/og-image.png`;
    }
    const previewImageType = resolveSharePreviewImageType(sourcePreviewImage || previewImage);

    const countsLine = `${Number(post.likes || 0)} likes · ${Number(post.comments || 0)} comments · ${Number(post.revines || 0)} revines`;
    const displayName = String(post.display_name || "").trim();
    const username = String(post.username || "").trim();
    const authorLine =
      displayName && username && displayName.toLowerCase() !== username.toLowerCase()
        ? `${displayName} (@${username})`
        : displayName || (username ? `@${username}` : "Someone");
    const title = `${authorLine} on SPESS Vine`;
    const previewDescription = (rawText || `Join SPESS Vine Today and see what ${post.display_name || post.username} posted.`).slice(0, 220);
    const publishedIso = new Date(post.created_at).toISOString();
    const imageAlt = hasVisualPreview
      ? rawText
        ? `${post.display_name || post.username}'s post on SPESS Vine`
        : `Post by ${post.display_name || post.username} on SPESS Vine`
      : `SPESS Vine branded preview for ${post.display_name || post.username}'s post`;
    const esc = (v) =>
      String(v || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=900, s-maxage=900");
    res.setHeader("Vary", "User-Agent");
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="title" content="${esc(title)}" />
  <meta name="description" content="${esc(previewDescription)}" />
  <meta name="author" content="${esc(post.display_name || post.username)}" />
  <meta name="application-name" content="SPESS Vine" />
  <meta name="apple-mobile-web-app-title" content="SPESS Vine" />
  <meta name="theme-color" content="#064e3b" />
  <meta name="robots" content="index,follow,max-image-preview:large" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="SPESS Vine" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(previewDescription)}" />
  <meta property="og:url" content="${esc(shareUrl)}" />
  <meta property="og:image" content="${esc(previewImage)}" />
  <meta property="og:image:url" content="${esc(previewImage)}" />
  <meta property="og:image:secure_url" content="${esc(previewImage)}" />
  <meta property="og:image:type" content="${esc(previewImageType)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${esc(imageAlt)}" />
  <meta property="article:published_time" content="${esc(publishedIso)}" />
  <meta property="article:author" content="${esc(post.display_name || post.username)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(previewDescription)}" />
  <meta name="twitter:image" content="${esc(previewImage)}" />
  <meta name="twitter:image:src" content="${esc(previewImage)}" />
  <meta name="twitter:image:alt" content="${esc(imageAlt)}" />
  <meta name="image" content="${esc(previewImage)}" />
  <meta itemprop="image" content="${esc(previewImage)}" />
  <link rel="canonical" href="${esc(shareUrl)}" />
  <style>
    :root { color-scheme: light; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background:
        radial-gradient(circle at top, rgba(16,185,129,0.16), transparent 34%),
        linear-gradient(180deg, #eefbf2 0%, #f8fdf9 100%);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #0f172a;
    }
    .share-card {
      width: min(100%, 620px);
      display: grid;
      gap: 16px;
      padding: 18px;
      background: rgba(255,255,255,0.98);
      border: 1px solid rgba(16,185,129,0.14);
      border-radius: 30px;
      box-shadow: 0 24px 60px rgba(15,23,42,0.12);
    }
    .share-image {
      width: 100%;
      aspect-ratio: 1200 / 630;
      object-fit: cover;
      border-radius: 22px;
      background: #dff7ea;
    }
    .share-kicker {
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #059669;
    }
    .share-title {
      font-size: 28px;
      line-height: 1.1;
      font-weight: 900;
      color: #0f3d2b;
    }
    .share-desc {
      font-size: 16px;
      line-height: 1.65;
      color: #475569;
    }
    .share-counts {
      font-size: 14px;
      font-weight: 800;
      color: #64748b;
    }
    .share-cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 48px;
      padding: 0 18px;
      border-radius: 999px;
      background: linear-gradient(135deg, #065f46, #10b981);
      color: #fff;
      text-decoration: none;
      font-weight: 900;
      box-shadow: 0 16px 34px rgba(16,185,129,0.22);
    }
  </style>
</head>
<body>
  ${isSocialCrawler ? "" : `<script>window.location.replace(${JSON.stringify(appTarget)});</script>`}
  <main class="share-card">
    <img class="share-image" src="${esc(previewImage)}" alt="${esc(imageAlt)}" />
    <div class="share-kicker">SPESS Vine</div>
    <div class="share-title">${esc(title)}</div>
    <div class="share-desc">${esc(previewDescription)}</div>
    <div class="share-counts">${esc(countsLine)}</div>
    <a class="share-cta" href="${esc(appTarget)}">Open in SPESS Vine</a>
  </main>
</body>
</html>`);
  } catch (err) {
    console.error("Share preview error:", err);
    res.status(500).send("Failed to load share preview");
  }
});

router.get("/posts/:id/public", authOptional, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    const postId = Number(req.params.id);
    const viewerId = Number(req.user?.id || 0) || null;

    if (!postId) {
      return res.status(400).json({ message: "Invalid post" });
    }

    const post = await runVinePerfRoute(
      "public-post",
      { post_id: postId, viewer_id: Number(viewerId || 0) },
      async (perfCtx) => {
        await ensureVinePerformanceSchema();
        await ensurePostReactionSchema();
        const cacheKey = buildVineCacheKey("public-post", postId, viewerId || 0);
        return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.publicPost, async () => {
          const row = await getVinePostRowById(postId, viewerId, perfCtx);
          return row || null;
        });
      }
    );

    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    if (await isUserBlocked(post.user_id, viewerId) || (viewerId && await isUserBlocked(viewerId, post.user_id))) {
      return res.status(404).json({ message: "Post unavailable" });
    }

    if (Number(post.is_private) === 1 && Number(post.user_id) !== Number(viewerId || 0)) {
      if (!viewerId) {
        return res.status(403).json({ message: "This post is private" });
      }
      const [follow] = await db.query(
        "SELECT 1 FROM vine_follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
        [viewerId, post.user_id]
      );
      if (!follow.length) {
        return res.status(403).json({ message: "This post is private" });
      }
    }

    res.json({
      ...post,
      reaction_counts: { like: 0, love: 0, happy: 0, sad: 0, care: 0 },
    });
  } catch (err) {
    console.error("Fetch public post failed:", err);
    res.status(500).json({ message: "Failed to fetch post" });
  }
});
  // Create new post(with image to TL)
  router.post(
    "/posts",
    requireVineAuth,
    requireUnrestrictedVineAccess,
    uploadPostCloudinary.array("images", VINE_POST_MAX_MEDIA_FILES),
    async (req, res) => {
      try {
        await ensureCommunitySchema();
        await ensurePollSchema();
        await ensureVineRequestDedupSchema();
        await ensureVinePostSourceSchema();
        const userId = req.user.id;
        const { content } = req.body;
        const clientRequestId = normalizeClientRequestId(req.body?.client_request_id);
        const pollQuestionRaw = String(req.body?.poll_question || "").trim();
        let pollOptionsRaw = req.body?.poll_options || "[]";
        const pollDurationRaw = Number(req.body?.poll_duration_hours);
        const communityId =
          req.body?.community_id !== undefined &&
          req.body?.community_id !== null &&
          String(req.body.community_id).trim() !== ""
            ? Number(req.body.community_id)
            : null;
  
        let imageUrls = [];

        if (clientRequestId) {
          const [[existingPost]] = await db.query(
            `
            SELECT id
            FROM vine_posts
            WHERE user_id = ? AND client_request_id = ?
            LIMIT 1
            `,
            [userId, clientRequestId]
          );
          if (existingPost?.id) {
            const existingRow = await getVinePostRowById(existingPost.id, userId);
            return res.json(existingRow || { id: existingPost.id });
          }
        }
  
        if (req.files?.length) {
          if (!communityId && req.files.some((f) => isPdfFile(f))) {
            return res.status(400).json({ message: "PDF uploads are only allowed in communities." });
          }
          const uploads = await asyncMapLimit(req.files, 3, async (file, idx) => {
            if (isPdfFile(file)) {
              return uploadBufferToCloudinary(file.buffer, {
                folder: "vine/community-docs",
                resource_type: "raw",
                public_id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 10)}`,
                format: "pdf",
                content_type: file.mimetype || "application/pdf",
              });
            }
            if (isVideoFile(file)) {
              return uploadBufferToCloudinary(file.buffer, {
                folder: "vine/posts",
                resource_type: "video",
              });
            }
            const normalized = await normalizeImageBuffer(file);
            return uploadBufferToCloudinary(normalized.buffer, {
              folder: "vine/posts",
              resource_type: "image",
            });
          });

          imageUrls = uploads.map((u) => u.secure_url);
        }
  
        if ((!content || !content.trim()) && imageUrls.length === 0) {
          return res.status(400).json({ message: "Post cannot be empty" });
        }
        if (String(content || "").trim().length > VINE_POST_MAX_LENGTH) {
          return res.status(400).json({ message: "Post too long" });
        }
        let pollOptions = [];
        let pollExpiresAt = null;
        if (pollQuestionRaw) {
          try {
            pollOptions = JSON.parse(String(pollOptionsRaw || "[]"));
          } catch {
            pollOptions = [];
          }
          if (!Array.isArray(pollOptions)) pollOptions = [];
          pollOptions = pollOptions
            .map((o) => String(o || "").trim())
            .filter(Boolean)
            .slice(0, 4);
          if (pollOptions.length < 2) {
            return res.status(400).json({ message: "Poll needs at least 2 options" });
          }
          const safeDurationHours = Number.isFinite(pollDurationRaw)
            ? Math.min(24 * 30, Math.max(1, Math.floor(pollDurationRaw)))
            : 24;
          pollExpiresAt = new Date(Date.now() + safeDurationHours * 60 * 60 * 1000);
        }

        if (communityId) {
          const [[community]] = await db.query(
            "SELECT id, post_permission FROM vine_communities WHERE id = ? LIMIT 1",
            [communityId]
          );
          if (!community) {
            return res.status(404).json({ message: "Community not found" });
          }
          const [[membership]] = await db.query(
            `
            SELECT role
            FROM vine_community_members
            WHERE community_id = ? AND user_id = ?
            LIMIT 1
            `,
            [communityId, userId]
          );
          if (!membership) {
            return res.status(403).json({ message: "Join this community to post" });
          }
          if (!isCommunityModOrOwner(membership.role)) {
            return res.status(403).json({ message: "Only moderators can post in this community" });
          }
        }
  
        const image_url =
          imageUrls.length > 0 ? JSON.stringify(imageUrls) : null;
  
        let linkPreview = null;
        const firstUrl = extractFirstUrl(content?.trim() || "");
        if (firstUrl) {
          linkPreview = await fetchLinkPreview(firstUrl);
        }

        const topicTag = extractTopicTag(content?.trim() || "");
        const postSourceLabel =
          normalizeVinePostSourceLabel(req.body?.post_source_label) ||
          summarizeVinePostSource(req.get("user-agent"));
        let createdPostId = null;
        try {
          const [result] = await db.query(
            `INSERT INTO vine_posts (user_id, community_id, content, image_url, link_preview, topic_tag, client_request_id, post_source_label, post_source_origin)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              userId,
              communityId,
              content?.trim() || null,
              image_url,
              linkPreview ? JSON.stringify(linkPreview) : null,
              topicTag,
              clientRequestId || null,
              postSourceLabel,
              postSourceLabel ? "live" : null,
            ]
          );
          createdPostId = Number(result.insertId);
        } catch (insertErr) {
          if (insertErr?.code !== "ER_DUP_ENTRY" || !clientRequestId) {
            throw insertErr;
          }
          const [[existingPost]] = await db.query(
            `
            SELECT id
            FROM vine_posts
            WHERE user_id = ? AND client_request_id = ?
            LIMIT 1
            `,
            [userId, clientRequestId]
          );
          if (!existingPost?.id) throw insertErr;
          const existingRow = await getVinePostRowById(existingPost.id, userId);
          return res.json(existingRow || { id: existingPost.id });
        }

        if (pollQuestionRaw && pollOptions.length >= 2) {
          const [pollInsert] = await db.query(
            `
            INSERT INTO vine_polls (post_id, question, expires_at, created_at)
            VALUES (?, ?, ?, NOW())
            `,
            [createdPostId, pollQuestionRaw.slice(0, 240), pollExpiresAt]
          );
          const pollId = Number(pollInsert.insertId);
          for (let i = 0; i < pollOptions.length; i += 1) {
            await db.query(
              `
              INSERT INTO vine_poll_options (poll_id, option_text, position, created_at)
              VALUES (?, ?, ?, NOW())
              `,
              [pollId, pollOptions[i].slice(0, 180), i]
            );
          }
        }

        const mentions = extractMentions(content?.trim() || "");
        await syncPostTagLinks({
          postId: createdPostId,
          actorId: userId,
          content: content?.trim() || "",
        });
        await notifyMentions({
          mentions,
          actorId: userId,
          postId: createdPostId,
          commentId: null,
          type: "mention_post",
        });
 
        const post = await getVinePostRowById(createdPostId, userId);

        emitVineFeedUpdated({
          type: "post_created",
          postId: createdPostId,
          communityId,
          authorId: userId,
        });
  
        res.json(post);
      } catch (err) {
        console.error("Create post error:", err);
        res.status(500).json({ message: "Failed to create post" });
      }
    }
  );

router.get("/posts/:id/poll", authOptional, async (req, res) => {
  try {
    await ensurePollSchema();
    const postId = Number(req.params.id);
    const viewerId = req.user?.id ? Number(req.user.id) : null;
    if (!postId) return res.status(400).json({ message: "Invalid post id" });

    const [[poll]] = await db.query(
      "SELECT id, post_id, question, expires_at FROM vine_polls WHERE post_id = ? LIMIT 1",
      [postId]
    );
    if (!poll) return res.status(404).json({ message: "Poll not found" });

    const [options] = await db.query(
      `
      SELECT
        o.id,
        o.option_text,
        o.position,
        (SELECT COUNT(*) FROM vine_poll_votes v WHERE v.option_id = o.id) AS votes
      FROM vine_poll_options o
      WHERE o.poll_id = ?
      ORDER BY o.position ASC, o.id ASC
      `,
      [poll.id]
    );

    const [[totals]] = await db.query(
      "SELECT COUNT(*) AS total_votes FROM vine_poll_votes WHERE poll_id = ?",
      [poll.id]
    );
    let userVoteOptionId = null;
    if (viewerId) {
      const [[vote]] = await db.query(
        "SELECT option_id FROM vine_poll_votes WHERE poll_id = ? AND user_id = ? LIMIT 1",
        [poll.id, viewerId]
      );
      userVoteOptionId = vote?.option_id || null;
    }

    res.json({
      poll_id: poll.id,
      post_id: poll.post_id,
      question: poll.question,
      expires_at: poll.expires_at,
      total_votes: Number(totals?.total_votes || 0),
      user_vote_option_id: userVoteOptionId,
      options: (options || []).map((o) => ({
        id: o.id,
        option_text: o.option_text,
        position: o.position,
        votes: Number(o.votes || 0),
      })),
    });
  } catch (err) {
    console.error("Get poll error:", err);
    res.status(500).json({ message: "Failed to load poll" });
  }
});

router.post("/posts/:id/poll/vote", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensurePollSchema();
    const postId = Number(req.params.id);
    const userId = Number(req.user.id);
    const optionId = Number(req.body?.option_id);
    if (!postId || !optionId) return res.status(400).json({ message: "option_id is required" });

    const [[poll]] = await db.query(
      "SELECT id, expires_at FROM vine_polls WHERE post_id = ? LIMIT 1",
      [postId]
    );
    if (!poll) return res.status(404).json({ message: "Poll not found" });
    if (poll.expires_at) {
      const exp = new Date(poll.expires_at);
      if (!Number.isNaN(exp.getTime()) && exp.getTime() < Date.now()) {
        return res.status(403).json({ message: "Poll has ended" });
      }
    }

    const [[option]] = await db.query(
      "SELECT id FROM vine_poll_options WHERE id = ? AND poll_id = ? LIMIT 1",
      [optionId, poll.id]
    );
    if (!option) return res.status(404).json({ message: "Option not found" });

    await db.query(
      `
      INSERT INTO vine_poll_votes (poll_id, option_id, user_id, created_at)
      VALUES (?, ?, ?, NOW())
      ON DUPLICATE KEY UPDATE option_id = VALUES(option_id), created_at = NOW()
      `,
      [poll.id, optionId, userId]
    );

    const [options] = await db.query(
      `
      SELECT
        o.id,
        o.option_text,
        o.position,
        (SELECT COUNT(*) FROM vine_poll_votes v WHERE v.option_id = o.id) AS votes
      FROM vine_poll_options o
      WHERE o.poll_id = ?
      ORDER BY o.position ASC, o.id ASC
      `,
      [poll.id]
    );
    const [[totals]] = await db.query(
      "SELECT COUNT(*) AS total_votes FROM vine_poll_votes WHERE poll_id = ?",
      [poll.id]
    );
    res.json({
      success: true,
      poll_id: poll.id,
      total_votes: Number(totals?.total_votes || 0),
      user_vote_option_id: optionId,
      options: (options || []).map((o) => ({
        id: o.id,
        option_text: o.option_text,
        position: o.position,
        votes: Number(o.votes || 0),
      })),
    });
  } catch (err) {
    console.error("Vote poll error:", err);
    res.status(500).json({ message: "Failed to vote poll" });
  }
});
    
/* =========================
   SEARCH USERS
========================= */
router.get("/users/search", authenticate, async (req, res) => {
  console.log("🔥 Vine search route registered");

  const q = req.query.q?.trim();

  if (!q || q.length < 1) {
    return res.json([]);
  }

  try {
    await ensureAdvancedSettingsSchema();
    const viewerId = req.user?.id || null;
    const [rows] = await db.query(
      `
      SELECT 
        id,
        username,
        display_name,
        avatar_url,
        is_verified
      FROM vine_users
      WHERE (username LIKE ? OR display_name LIKE ?)
        AND id != ${viewerId || 0}
        AND COALESCE(hide_from_search, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM vine_follows f
          WHERE f.follower_id = ${viewerId || 0}
            AND f.following_id = id
        )
        AND NOT EXISTS (
          SELECT 1 FROM vine_mutes m
          WHERE m.muter_id = ${viewerId || 0}
            AND m.muted_id = id
        )
        ${
          viewerId
            ? `AND NOT EXISTS (
                SELECT 1 FROM vine_blocks b
                WHERE (b.blocker_id = id AND b.blocked_id = ${viewerId})
                   OR (b.blocker_id = ${viewerId} AND b.blocked_id = id)
              )`
            : ""
        }
      ORDER BY username ASC
      LIMIT 20
      `,
      [`%${q}%`, `%${q}%`]
    );

    res.json(rows);
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json([]);
  }

});

/* =========================
   SEARCH (USERS + POSTS)
========================= */
router.get("/search", authenticate, async (req, res) => {
  const q = String(req.query.q || "").trim();
  const viewerId = Number(req.user?.id || 0);

  if (!q) {
    return res.json({ users: [], posts: [] });
  }

  try {
    await ensureAdvancedSettingsSchema();
    await ensureVinePerformanceSchema();
    const like = `%${q}%`;

    const [users] = await db.query(
      `
      SELECT 
        id,
        username,
        display_name,
        avatar_url,
        is_verified
      FROM vine_users
      WHERE (username LIKE ? OR display_name LIKE ?)
        AND id != ?
        AND COALESCE(hide_from_search, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM vine_mutes m
          WHERE m.muter_id = ?
            AND m.muted_id = id
        )
        AND NOT EXISTS (
          SELECT 1 FROM vine_blocks b
          WHERE (b.blocker_id = id AND b.blocked_id = ?)
             OR (b.blocker_id = ? AND b.blocked_id = id)
        )
      ORDER BY username ASC
      LIMIT 20
      `,
      [like, like, viewerId, viewerId, viewerId, viewerId]
    );

    const [posts] = await db.query(
      `
      SELECT
        p.id,
        p.content,
        p.image_url,
        p.post_source_label,
        p.created_at,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id) AS likes,
        (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) AS comments,
        (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id) AS revines
      FROM vine_posts p
      JOIN vine_users u ON u.id = p.user_id
      WHERE p.content LIKE ?
        AND NOT EXISTS (
          SELECT 1 FROM vine_blocks b
          WHERE (b.blocker_id = u.id AND b.blocked_id = ?)
             OR (b.blocker_id = ? AND b.blocked_id = u.id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM vine_mutes m
          WHERE m.muter_id = ?
            AND m.muted_id = u.id
        )
        AND (
          p.community_id IS NULL
          OR p.community_id = 0
          OR EXISTS (
            SELECT 1
            FROM vine_community_members cm
            WHERE cm.community_id = p.community_id
              AND cm.user_id = ?
          )
        )
      ORDER BY p.created_at DESC
      LIMIT 25
      `,
      [like, viewerId, viewerId, viewerId, viewerId]
    );

    res.json({ users, posts });
  } catch (err) {
    console.error("Unified search error:", err);
    res.status(500).json({ users: [], posts: [] });
  }
});

// 🔐 Forgot password (short-lived, hashed one-time code)
router.post("/auth/forgot-password", limitVineResetIssue, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: "Email required" });

    const [[user]] = await db.query(
      "SELECT id FROM vine_users WHERE email = ?",
      [email]
    );

    // Always respond success to avoid account enumeration
    if (!user) {
      return res.json({ success: true });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const expires = new Date(Date.now() + 10 * 60 * 1000);
    const codeHash = crypto.createHash("sha256").update(code).digest("hex");

    await db.query(
      "UPDATE vine_users SET reset_token = ?, reset_expires = ? WHERE id = ?",
      [codeHash, expires, user.id]
    );

    await sendVineResetCodeEmail(email, code);

    res.json({ success: true });
  } catch (err) {
    console.error("Forgot password error:", err);
    res.status(500).json({ message: "Failed to send reset code" });
  }
});

// 🔐 Reset password with code
router.post("/auth/reset-password-code", limitVineResetVerify, async (req, res) => {
  try {
    const { email, code, newPassword } = req.body;
    if (!email || !code || !newPassword) {
      return res.status(400).json({ message: "Missing fields" });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: "Password too short" });
    }

    const [[user]] = await db.query(
      "SELECT id, reset_token, reset_expires FROM vine_users WHERE email = ?",
      [email]
    );

    if (!user || !user.reset_token || !user.reset_expires) {
      return res.status(400).json({ message: "Invalid code" });
    }

    const expired = new Date(user.reset_expires).getTime() < Date.now();
    const storedHash = Buffer.from(String(user.reset_token));
    const candidateHash = Buffer.from(crypto.createHash("sha256").update(String(code)).digest("hex"));
    if (expired || storedHash.length !== candidateHash.length || !crypto.timingSafeEqual(storedHash, candidateHash)) {
      return res.status(400).json({ message: "Invalid or expired code" });
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await db.query(
      "UPDATE vine_users SET password_hash = ?, reset_token = NULL, reset_expires = NULL WHERE id = ?",
      [hash, user.id]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Reset password code error:", err);
    res.status(500).json({ message: "Failed to reset password" });
  }
});

// 🔐 Request email verification code
router.post("/users/me/verify-email", authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: "Email required" });

    const code = String(Math.floor(1000 + Math.random() * 9000));
    const expires = new Date(Date.now() + 15 * 60 * 1000);

    await db.query(
      `UPDATE vine_users
       SET email = ?, is_verified = 0, email_verify_token = ?, email_verify_expires = ?
       WHERE id = ?`,
      [email, code, expires, userId]
    );

    await sendVineVerificationCodeEmail(email, code);
    res.json({ success: true });
  } catch (err) {
    console.error("Verify email request error:", err);
    res.status(500).json({ message: "Failed to send verification code" });
  }
});

// 🔐 Confirm verification code
router.post("/users/me/verify-email-code", authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    const { code } = req.body;
    if (!code) return res.status(400).json({ message: "Code required" });

    const [[user]] = await db.query(
      "SELECT id, email_verify_token, email_verify_expires FROM vine_users WHERE id = ?",
      [userId]
    );

    if (!user || !user.email_verify_expires) {
      return res.status(400).json({ message: "Invalid code" });
    }

    const expired = new Date(user.email_verify_expires).getTime() < Date.now();
    if (expired || String(user.email_verify_token) !== String(code)) {
      return res.status(400).json({ message: "Invalid or expired code" });
    }

    await db.query(
      `UPDATE vine_users
       SET is_verified = 1, email_verify_token = NULL, email_verify_expires = NULL
       WHERE id = ?`,
      [userId]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Verify email code error:", err);
    res.status(500).json({ message: "Verification failed" });
  }
});

// Mention autocomplete
router.get("/users/mention", authenticate, async (req, res) => {
  const q = req.query.q?.trim();
  if (!q || q.length < 1) return res.json([]);

  try {
    await ensureAdvancedSettingsSchema();
    const viewerId = req.user?.id || null;
    const [rows] = await db.query(
      `
      SELECT id, username, display_name, avatar_url, is_verified
      FROM vine_users
      WHERE (username LIKE ? OR display_name LIKE ?)
        AND id != ${viewerId || 0}
        AND COALESCE(hide_from_search, 0) = 0
        ${
          viewerId
            ? `AND NOT EXISTS (
                SELECT 1 FROM vine_blocks b
                WHERE (b.blocker_id = id AND b.blocked_id = ${viewerId})
                   OR (b.blocker_id = ${viewerId} AND b.blocked_id = id)
              )`
            : ""
        }
      ORDER BY username ASC
      LIMIT 8
      `,
      [`${q}%`, `%${q}%`]
    );
    const list = [...rows];
    if ("all".startsWith(String(q).toLowerCase())) {
      list.unshift({
        id: -1,
        username: "all",
        display_name: "Everyone",
        avatar_url: null,
        is_verified: 0,
      });
    }
    res.json(list.slice(0, 8));
  } catch (err) {
    console.error("Mention search error:", err);
    res.status(500).json([]);
  }
});

router.get("/gifs/trending", authenticate, async (req, res) => {
  try {
    const limit = Math.min(30, Math.max(1, Number(req.query.limit || 20)));
    const { results, error } = await fetchGiphy("trending", { limit: String(limit) });
    if (error) {
      return res.status(503).json({ message: error, results: [] });
    }
    res.json({ results });
  } catch (err) {
    console.error("GIF trending error:", err);
    res.status(500).json({ message: "Failed to load trending GIFs", results: [] });
  }
});

router.get("/gifs/search", authenticate, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const limit = Math.min(30, Math.max(1, Number(req.query.limit || 20)));
    if (!q) return res.json({ results: [] });
    const { results, error } = await fetchGiphy("search", { q, limit: String(limit) });
    if (error) {
      return res.status(503).json({ message: error, results: [] });
    }
    res.json({ results });
  } catch (err) {
    console.error("GIF search error:", err);
    res.status(500).json({ message: "Failed to search GIFs", results: [] });
  }
});

// New Viners / Suggestions
router.get("/users/new", authOptional, async (req, res) => {
  try {
    const viewerId = req.user?.id;

    if (!viewerId) {
      return res.json([]);
    }

    const [rows] = await db.query(`
      SELECT 
        u.id,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        COUNT(f.follower_id) AS follower_count
      FROM vine_users u
      LEFT JOIN vine_follows f ON f.following_id = u.id
      WHERE u.id != ?
        AND u.id NOT IN (
          SELECT following_id
          FROM vine_follows
          WHERE follower_id = ?
        )
        AND u.id NOT IN (
          SELECT muted_id
          FROM vine_mutes
          WHERE muter_id = ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM vine_blocks b
          WHERE (b.blocker_id = u.id AND b.blocked_id = ?)
             OR (b.blocker_id = ? AND b.blocked_id = u.id)
        )
      GROUP BY u.id, u.username, u.display_name, u.avatar_url, u.is_verified, u.created_at
      ORDER BY u.created_at DESC, u.id DESC
    `, [viewerId, viewerId, viewerId, viewerId, viewerId]);

    res.json(rows);
  } catch (err) {
    console.error("Suggestions error:", err);
    res.status(500).json([]);
  }
});

router.get("/creators/spotlight", authOptional, async (req, res) => {
  try {
    const viewerId = Number(req.user?.id || 0);
    const limit = Math.min(Math.max(Number(req.query.limit || 5), 1), 8);
    const now = new Date();
    const rangeEnd = now;
    const rangeStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const prevStart = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
    const prevEnd = rangeStart;

    const [creatorRows] = await db.query(
      `
      SELECT
        x.user_id,
        u.username,
        u.display_name,
        COALESCE(u.avatar_url, '/default-avatar.png') AS avatar_url,
        u.is_verified,
        COALESCE(fc.follower_count, 0) AS follower_count,
        MAX(CASE WHEN vf.follower_id IS NULL THEN 0 ELSE 1 END) AS viewer_is_following,
        SUM(CASE WHEN x.created_at >= ? AND x.created_at <= ? THEN x.score ELSE 0 END) AS score_week,
        SUM(CASE WHEN x.created_at >= ? AND x.created_at <= ? THEN x.score ELSE 0 END) AS score_prev,
        SUM(CASE WHEN x.created_at >= ? AND x.created_at <= ? THEN 1 ELSE 0 END) AS posts_week
      FROM (
        SELECT
          p.id,
          p.user_id,
          p.created_at,
          (
            COALESCE(pl.like_count, 0) +
            COALESCE(pc.comment_count, 0) * 2 +
            COALESCE(pr.revine_count, 0) * 3
          ) AS score
        FROM vine_posts p
        LEFT JOIN (
          SELECT post_id, COUNT(*) AS like_count
          FROM vine_likes
          GROUP BY post_id
        ) pl ON pl.post_id = p.id
        LEFT JOIN (
          SELECT post_id, COUNT(*) AS comment_count
          FROM vine_comments
          GROUP BY post_id
        ) pc ON pc.post_id = p.id
        LEFT JOIN (
          SELECT post_id, COUNT(*) AS revine_count
          FROM vine_revines
          GROUP BY post_id
        ) pr ON pr.post_id = p.id
        WHERE p.created_at >= ? AND p.created_at <= ?
      ) x
      JOIN vine_users u ON u.id = x.user_id
      LEFT JOIN (
        SELECT following_id, COUNT(*) AS follower_count
        FROM vine_follows
        GROUP BY following_id
      ) fc ON fc.following_id = u.id
      LEFT JOIN vine_follows vf
        ON vf.following_id = u.id
       AND vf.follower_id = ?
      WHERE LOWER(COALESCE(u.username, '')) NOT IN ('vine guardian', 'vine_guardian', 'vine news', 'vine_news')
        AND (? = 0 OR u.id <> ?)
        AND (
          ? = 0 OR NOT EXISTS (
            SELECT 1
            FROM vine_blocks b
            WHERE (b.blocker_id = u.id AND b.blocked_id = ?)
               OR (b.blocker_id = ? AND b.blocked_id = u.id)
          )
        )
        AND (
          ? = 0 OR NOT EXISTS (
            SELECT 1
            FROM vine_mutes m
            WHERE m.muter_id = ? AND m.muted_id = u.id
          )
        )
      GROUP BY
        x.user_id,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,
        fc.follower_count
      HAVING score_week > 0 OR score_prev > 0
      `,
      [
        rangeStart,
        rangeEnd,
        prevStart,
        prevEnd,
        rangeStart,
        rangeEnd,
        prevStart,
        rangeEnd,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
        viewerId,
      ]
    );

    const normalizedRows = Array.isArray(creatorRows)
      ? creatorRows.map((row) => {
          const scoreWeek = Number(row.score_week || 0);
          const scorePrev = Number(row.score_prev || 0);
          const growthPct = scorePrev > 0 ? ((scoreWeek - scorePrev) / scorePrev) * 100 : (scoreWeek > 0 ? 100 : 0);
          return {
            user_id: Number(row.user_id || 0),
            username: row.username,
            display_name: row.display_name,
            avatar_url: row.avatar_url,
            is_verified: Number(row.is_verified || 0),
            follower_count: Number(row.follower_count || 0),
            viewer_is_following: Number(row.viewer_is_following || 0),
            score_week: scoreWeek,
            score_prev: scorePrev,
            posts_week: Number(row.posts_week || 0),
            growth_pct: Number(growthPct.toFixed(1)),
          };
        })
      : [];

    const topCreatorsWeek = [...normalizedRows]
      .sort((a, b) => {
        const scoreDiff = b.score_week - a.score_week;
        if (scoreDiff !== 0) return scoreDiff;
        return b.follower_count - a.follower_count;
      })
      .slice(0, limit);

    const risingCreators = [...normalizedRows]
      .filter((row) => row.score_week >= 3)
      .sort((a, b) => {
        const growthDiff = b.growth_pct - a.growth_pct;
        if (growthDiff !== 0) return growthDiff;
        const scoreDiff = b.score_week - a.score_week;
        if (scoreDiff !== 0) return scoreDiff;
        return b.follower_count - a.follower_count;
      })
      .slice(0, limit);

    return res.json({
      range: {
        from: rangeStart.toISOString(),
        to: rangeEnd.toISOString(),
      },
      risingCreators,
      topCreatorsWeek,
    });
  } catch (err) {
    console.error("Creator spotlight error:", err);
    return res.status(500).json({ message: "Failed to load creator spotlight" });
  }
});

const getProfileUserPayload = async (username, viewerId, perfCtx = null) => {
  await ensureVinePerformanceSchema();
  await ensureProfileAboutSchema();
  await ensureFollowRequestSchema();
  await ensurePokeSchema();
  await ensureCommunitySchema();
  await ensurePostTagSchema();

  const safeViewerId = Number(viewerId || 0);
  const cacheKey = buildVineCacheKey(
    "profile-header",
    String(username || "").trim().toLowerCase(),
    safeViewerId
  );

  return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.profileHeader, async () => {
    const [[user]] = await timedVineQuery(
      perfCtx,
      "profile-header.user",
      `
      SELECT
        u.id,
        u.username,
        u.display_name,
        u.email,
        u.bio,
        u.avatar_url,
        u.banner_url,
        u.profile_theme,
        u.location,
        u.website,
        u.hobbies,
        u.date_of_birth,
        u.birthday_on_profile,
        u.birthday_on_profile_mode,
        u.favorite_movies,
        u.favorite_songs,
        u.favorite_musicians,
        u.favorite_books,
        u.movie_genres,
        u.gender,
        u.contact_email,
        u.phone_number,
        u.tiktok_username,
        u.instagram_username,
        u.twitter_username,
        u.about_privacy,
        u.created_at,
        u.last_active_at,
        u.is_verified,
        u.dm_privacy,
        u.is_private,
        u.hide_like_counts,
        u.show_last_active,
        (
          (SELECT COUNT(*) FROM vine_posts WHERE user_id = u.id) +
          (SELECT COUNT(*) FROM vine_revines WHERE user_id = u.id) +
          (
            SELECT COUNT(*)
            FROM vine_post_tags pt
            JOIN vine_posts ptag ON ptag.id = pt.post_id
            WHERE pt.tagged_user_id = u.id
              AND ptag.user_id <> u.id
          )
        ) AS post_count,
        (SELECT COUNT(*) FROM vine_follows WHERE following_id = u.id) AS follower_count,
        (SELECT COUNT(*) FROM vine_follows WHERE follower_id = u.id) AS following_count,
        (
          SELECT COUNT(*)
          FROM vine_likes vl
          JOIN vine_posts vp ON vp.id = vl.post_id
          WHERE vp.user_id = u.id
        ) AS total_like_count,
        ${
          safeViewerId
            ? `(SELECT COUNT(*) > 0
                 FROM vine_follows
                 WHERE follower_id = ${safeViewerId}
                   AND following_id = u.id)`
            : "0"
        } AS is_following,
        ${
          safeViewerId
            ? `(SELECT COUNT(*) > 0
                 FROM vine_follow_requests fr
                 WHERE fr.requester_id = ${safeViewerId}
                   AND fr.target_id = u.id
                   AND fr.status = 'pending')`
            : "0"
        } AS follow_request_pending,
        ${
          safeViewerId
            ? `(SELECT COUNT(*) > 0
                 FROM vine_follows
                 WHERE follower_id = u.id
                   AND following_id = ${safeViewerId})`
            : "0"
        } AS is_followed_by
      FROM vine_users u
      WHERE u.username = ?
      LIMIT 1
      `,
      [username]
    );

    if (!user) return null;

    const isSelf = safeViewerId && Number(safeViewerId) === Number(user.id);
    const isFollowing = safeViewerId && Number(user.is_following) === 1;
    const activeSuspension = await getActiveInteractionSuspension(user.id);

    // A suspended profile is intentionally reduced to the minimum identity
    // required by the client to render the Guardian notice. Do not send bio,
    // media, stats, badges, communities, or other profile details while the
    // account is suspended.
    if (activeSuspension) {
      return {
        user: {
          id: user.id,
          username: user.username,
          display_name: user.display_name,
        },
        suspended: true,
        blocked: false,
        privateLocked: false,
        isSelf: Boolean(isSelf),
        isFollowing: Boolean(isFollowing),
      };
    }

    const canViewAbout =
      isSelf ||
      user.about_privacy === "everyone" ||
      (user.about_privacy === "followers" && isFollowing);

    const blockedByUser = await isUserBlocked(user.id, safeViewerId);
    const blockingUser = await isUserBlocked(safeViewerId, user.id);

    if (!isSelf && blockedByUser) {
      return { user, blocked: true, privateLocked: false, isSelf, isFollowing };
    }

    user.is_blocking = blockingUser ? 1 : 0;
    user.is_muting = (await isUserMuted(safeViewerId, user.id)) ? 1 : 0;

    if (!isSelf && !user.show_last_active) {
      user.last_active_at = null;
    }

    if (!isSelf) {
      user.email = null;
    }

    if (!canViewAbout) {
      user.hobbies = null;
      user.date_of_birth = null;
      user.favorite_movies = null;
      user.favorite_songs = null;
      user.favorite_musicians = null;
      user.favorite_books = null;
      user.movie_genres = null;
      user.gender = null;
      user.contact_email = null;
      user.phone_number = null;
      user.tiktok_username = null;
      user.instagram_username = null;
      user.twitter_username = null;
    }

    if (!Number(user.birthday_on_profile)) {
      user.date_of_birth = null;
    }

    const [badgeRows] = await timedVineQuery(
      perfCtx,
      "profile-header.learning-badges",
      `
      SELECT
        s.assignment_id,
        s.submitted_at,
        s.score,
        a.points,
        a.due_at
      FROM vine_community_submissions s
      JOIN vine_community_assignments a ON a.id = s.assignment_id
      WHERE s.user_id = ?
      `,
      [user.id]
    );
    user.learning_badges = summarizeLearnerBadges(badgeRows).badges;

    // Platinum community quest badge: every member who contributed to a quest
    // earns credit once that shared quest reaches completion. Keep this
    // derived from the check-in ledger so it remains accurate across devices.
    const [[questBadgeRow]] = await db.query(
      `SELECT COUNT(DISTINCT checkin.quest_id) AS completed_count
       FROM vine_community_quest_checkins checkin
       JOIN vine_community_quests quest ON quest.id = checkin.quest_id
       WHERE checkin.user_id = ? AND quest.status = 'completed'`,
      [user.id]
    ).catch(() => [[{ completed_count: 0 }]]);
    user.community_quest_badges = Number(questBadgeRow?.completed_count || 0);
    await ensureLifecycleAnalyticsSchema();
    const [activityDays] = await db.query(
      `
      SELECT DISTINCT DATE_FORMAT(activity_day, '%Y-%m-%d') AS day
      FROM (
        SELECT ${analyticsDaySql("last_active_at")} AS activity_day
        FROM vine_users
        WHERE id = ?
          AND last_active_at IS NOT NULL
          AND last_active_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_user_sessions
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("last_seen_at")} AS activity_day
        FROM vine_user_sessions
        WHERE user_id = ? AND last_seen_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_login_events
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_user_events
        WHERE user_id = ?
          AND event_type IN ('daily_active', 'feed_view')
          AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_posts
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_comments
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_likes
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)

        UNION ALL

        SELECT ${analyticsDaySql("created_at")} AS activity_day
        FROM vine_revines
        WHERE user_id = ? AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 371 DAY)
      ) vine_activity
      WHERE activity_day IS NOT NULL
      ORDER BY day DESC
      `,
      [
        user.id,
        user.id,
        user.id,
        user.id,
        user.id,
        user.id,
        user.id,
        user.id,
        user.id,
      ]
    );
    const streakTodayKey = getAnalyticsDayKey();
    user.profile_streak_days = calculateConsecutiveDayStreak(
      activityDays,
      streakTodayKey
    );
    user.profile_streak_active_today = activityDays.some(
      (row) => String(row?.day || "").slice(0, 10) === streakTodayKey
    );
    user.profile_streak_last_active_day = activityDays[0]?.day
      ? String(activityDays[0].day).slice(0, 10)
      : null;

    const [communityRows] = await timedVineQuery(
      perfCtx,
      "profile-header.communities",
      `
      SELECT
        c.id,
        c.name,
        c.slug,
        c.avatar_url
      FROM vine_community_members m
      JOIN vine_communities c ON c.id = m.community_id
      WHERE m.user_id = ?
        AND (
          COALESCE(c.is_private, 0) = 0
          OR ? = m.user_id
          OR EXISTS (
            SELECT 1
            FROM vine_community_members viewer_membership
            WHERE viewer_membership.community_id = c.id
              AND viewer_membership.user_id = ?
          )
        )
      ORDER BY c.name ASC
      `,
      [user.id, safeViewerId, safeViewerId]
    );
    user.communities = communityRows.map((community) => ({
      id: Number(community.id),
      name: community.name,
      slug: community.slug,
      avatar_url: community.avatar_url || null,
    }));
    user.community_count = user.communities.length;
    user.poke_state = null;
    if (!isSelf && safeViewerId) {
      const { userLowId, userHighId } = getPokePair(safeViewerId, user.id);
      const [[poke]] = await timedVineQuery(
        perfCtx,
        "profile-header.poke-state",
        `
        SELECT last_poker_id, last_poked_id
        FROM vine_pokes
        WHERE user_low_id = ? AND user_high_id = ?
        LIMIT 1
        `,
        [userLowId, userHighId]
      );
      user.poke_state = resolvePokeState({
        viewerId: safeViewerId,
        lastPokerId: poke?.last_poker_id,
        lastPokedId: poke?.last_poked_id,
      });
    }

    return {
      user,
      blocked: false,
      privateLocked: Boolean(user.is_private) && !isSelf && !isFollowing,
      isSelf,
      isFollowing,
    };
  });
};

const getProfileFeedRows = async (profileUserId, viewerId, { limit = null, offset = 0 } = {}, perfCtx = null) => {
  await ensureVinePerformanceSchema();
  await ensurePostTagSchema();
  const safeViewerId = Number(viewerId || 0);
  const safeLimit = Number.isFinite(Number(limit)) ? Number(limit) : null;
  const safeOffset = Math.max(0, Number(offset || 0));

  const cacheKey = buildVineCacheKey(
    "profile-posts",
    profileUserId,
    safeViewerId,
    safeLimit || "all",
    safeOffset
  );

  return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.profilePosts, async () => {
    const branchLimit = safeLimit && safeLimit > 0 ? safeLimit + safeOffset : null;
    const profileParams = [];
    const postBranchLimitSql = branchLimit ? "LIMIT ?" : "";
    const taggedBranchLimitSql = branchLimit ? "LIMIT ?" : "";
    const revineBranchLimitSql = branchLimit ? "LIMIT ?" : "";
    const outerLimitSql = safeLimit && safeLimit > 0 ? "LIMIT ? OFFSET ?" : "";
    profileParams.push(profileUserId);
    if (branchLimit) profileParams.push(branchLimit);
    profileParams.push(profileUserId, profileUserId);
    if (branchLimit) profileParams.push(branchLimit);
    profileParams.push(profileUserId);
    if (branchLimit) profileParams.push(branchLimit);
    if (safeLimit && safeLimit > 0) {
      profileParams.push(safeLimit, safeOffset);
    }

    const [baseRows] = await timedVineQuery(
      perfCtx,
      "profile-posts.rows",
      `
      (
        SELECT
          CONCAT('post-', p.id) AS feed_id,
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          p.is_pinned,
          NULL AS revine_note,
          p.created_at AS sort_time,

          u.username,
          u.display_name,
          u.avatar_url,
          u.badge_type,
          u.is_verified,
          u.hide_like_counts,
          NULL AS reviner_username,
          NULL AS reviner_display_name,
          NULL AS reviner_avatar_url,
          0 AS revined_by

        FROM vine_posts p
        JOIN vine_users u ON p.user_id = u.id
        WHERE p.user_id = ?
        ORDER BY p.is_pinned DESC, p.created_at DESC, p.id DESC
        ${postBranchLimitSql}
      )
      UNION ALL

      (
        SELECT
          CONCAT('tagged-', p.id, '-', pt.tagged_user_id) AS feed_id,
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          0 AS is_pinned,
          NULL AS revine_note,
          p.created_at AS sort_time,

          u.username,
          u.display_name,
          u.avatar_url,
          u.badge_type,
          u.is_verified,
          u.hide_like_counts,
          NULL AS reviner_username,
          NULL AS reviner_display_name,
          NULL AS reviner_avatar_url,
          0 AS revined_by

        FROM vine_post_tags pt
        JOIN vine_posts p ON pt.post_id = p.id
        JOIN vine_users u ON p.user_id = u.id
        WHERE pt.tagged_user_id = ?
          AND p.user_id <> ?
        ORDER BY p.created_at DESC, p.id DESC
        ${taggedBranchLimitSql}
      )
      UNION ALL

      (
        SELECT
          CONCAT('revine-', r.id) AS feed_id,
          p.id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          p.is_pinned,
          r.quote_content AS revine_note,
          r.created_at AS sort_time,

          u.username,
          u.display_name,
          u.avatar_url,
          u.badge_type,
          u.is_verified,
          u.hide_like_counts,
          ru.username AS reviner_username,
          ru.display_name AS reviner_display_name,
          ru.avatar_url AS reviner_avatar_url,
          1 AS revined_by

        FROM vine_revines r
        JOIN vine_posts p ON r.post_id = p.id
        JOIN vine_users u ON p.user_id = u.id
        JOIN vine_users ru ON r.user_id = ru.id
        WHERE r.user_id = ?
        ORDER BY r.created_at DESC, r.id DESC
        ${revineBranchLimitSql}
      )
      ORDER BY is_pinned DESC, sort_time DESC, feed_id DESC
      ${outerLimitSql}
      `,
      profileParams
    );

    return enrichVinePostRows(baseRows, viewerId, perfCtx);
  });
};

router.get("/users/:username/header", authOptional, async (req, res) => {
  try {
    const viewerId = req.user?.id || null;
    const result = await runVinePerfRoute(
      "profile-header",
      { username: req.params.username, viewer_id: Number(viewerId || 0) },
      async (perfCtx) => {
        const payload = await getProfileUserPayload(req.params.username, viewerId, perfCtx);
        if (!payload) {
          return { status: 404, body: { message: "Not found" } };
        }
        return { status: 200, body: payload };
      }
    );

    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error("Profile header fetch error:", err);
    return res.status(500).json({ message: "Failed to load profile" });
  }
});

router.get("/users/:username/posts", authOptional, async (req, res) => {
  try {
    const viewerId = req.user?.id || null;
    const limit = Math.min(15, Math.max(1, Number(req.query.limit || 12)));
    const offset = Math.max(0, Number(req.query.offset || 0));
    const result = await runVinePerfRoute(
      "profile-posts",
      {
        username: req.params.username,
        viewer_id: Number(viewerId || 0),
        limit,
        offset,
      },
      async (perfCtx) => {
        const payload = await getProfileUserPayload(req.params.username, viewerId, perfCtx);

        if (!payload) {
          return { status: 404, body: { message: "Not found" } };
        }

        if (payload.suspended || payload.blocked || payload.privateLocked) {
          return {
            status: 200,
            body: {
              items: [],
              hasMore: false,
              nextOffset: offset,
              suspended: Boolean(payload.suspended),
              blocked: payload.blocked,
              privateLocked: payload.privateLocked,
            },
          };
        }

        const rows = await getProfileFeedRows(
          payload.user.id,
          viewerId,
          {
            limit: limit + 1,
            offset,
          },
          perfCtx
        );
        const items = rows.slice(0, limit);

        return {
          status: 200,
          body: {
            items,
            hasMore: rows.length > limit,
            nextOffset: offset + items.length,
          },
        };
      }
    );

    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error("Profile posts fetch error:", err);
    return res.status(500).json({ message: "Failed to load posts" });
  }
});

// user profile
router.get("/users/:username", authOptional, async (req, res) => {
  try {
    const { username } = req.params;
    const viewerId = req.user?.id || null;
    const result = await runVinePerfRoute(
      "profile-full",
      { username, viewer_id: Number(viewerId || 0) },
      async (perfCtx) => {
        const payload = await getProfileUserPayload(username, viewerId, perfCtx);
        if (!payload) return { status: 404, body: { message: "Not found" } };
        if (payload.suspended) {
          return { status: 200, body: { user: payload.user, posts: [], suspended: true } };
        }
        if (payload.blocked) {
          return { status: 200, body: { user: payload.user, posts: [], blocked: true } };
        }

        if (payload.privateLocked) {
          return { status: 200, body: { user: payload.user, posts: [], privateLocked: true } };
        }

        const posts = await getProfileFeedRows(payload.user.id, viewerId, {}, perfCtx);
        return { status: 200, body: { user: payload.user, posts } };
      }
    );
    res.status(result.status).json(result.body);

  } catch (err) {
    console.error("Profile fetch error:", err);
    res.status(500).json({ message: "Failed to load profile" });
  }
});
// Get comments for post (threaded, enriched)
router.get("/posts/:id/likes", authOptional, async (req, res) => {
  try {
    await ensurePostReactionSchema();
    const postId = Number(req.params.id);
    const viewerId = Number(req.user?.id || 0) || null;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    if (!postId) return res.status(400).json({ total: 0, latest: null, users: [] });

    const [[post]] = await db.query("SELECT id FROM vine_posts WHERE id = ? LIMIT 1", [postId]);
    if (!post) return res.status(404).json({ total: 0, latest: null, users: [] });

    const [[count]] = await db.query(
      "SELECT COUNT(*) AS total FROM vine_likes WHERE post_id = ?",
      [postId]
    );

    const [users] = await db.query(
      `
      SELECT
        u.id,
        u.username,
        u.display_name,
        COALESCE(u.avatar_url, '/default-avatar.png') AS avatar_url,
        u.is_verified,
        COALESCE(NULLIF(LOWER(l.reaction), ''), 'like') AS reaction,
        l.created_at AS liked_at
      FROM vine_likes l
      JOIN vine_users u ON u.id = l.user_id
      WHERE l.post_id = ?
      ORDER BY l.created_at DESC
      LIMIT ?
      `,
      [postId, limit]
    );

    const [reactionRows] = await db.query(
      `
      SELECT
        COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction,
        COUNT(*) AS total
      FROM vine_likes
      WHERE post_id = ?
      GROUP BY COALESCE(NULLIF(LOWER(reaction), ''), 'like')
      `,
      [postId]
    );

    const reactionCounts = { like: 0, love: 0, happy: 0, sad: 0, care: 0 };
    for (const row of reactionRows) {
      const key = normalizePostReaction(row.reaction);
      reactionCounts[key] = Number(row.total || 0);
    }

    let viewerReaction = null;
    if (viewerId) {
      const [[viewerRow]] = await db.query(
        `
        SELECT COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction
        FROM vine_likes
        WHERE post_id = ? AND user_id = ?
        LIMIT 1
        `,
        [postId, viewerId]
      );
      viewerReaction = viewerRow ? normalizePostReaction(viewerRow.reaction) : null;
    }

    res.json({
      total: Number(count?.total || 0),
      latest: users[0] || null,
      users,
      reaction_counts: reactionCounts,
      viewer_reaction: viewerReaction,
    });
  } catch (err) {
    console.error("Fetch post likes failed:", err);
    res.status(500).json({ total: 0, latest: null, users: [] });
  }
});

// Get comments for post (threaded, enriched)
router.get("/posts/:id/comments", authOptional, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user?.id || 0;
    const rows = await runVinePerfRoute(
      "post-comments",
      { post_id: Number(postId), viewer_id: Number(userId || 0) },
      async (perfCtx) => {
        await ensureVinePerformanceSchema();
        await ensureCommentReactionSchema();
        const cacheKey = buildVineCacheKey("post-comments", postId, userId || 0);
        return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.comments, async () => {
          const [results] = await timedVineQuery(
            perfCtx,
            "post-comments.rows",
            `
        SELECT 
          c.id,
          c.user_id,
          c.content,
          c.created_at,
          c.parent_comment_id,
          u.username,
          u.display_name,
          u.is_verified,
          COALESCE(u.avatar_url, '/default-avatar.png') AS avatar_url,

          COUNT(DISTINCT cl.id) AS like_count,
          SUM(cl.user_id = ?) > 0 AS user_liked,
          COALESCE(MAX(CASE WHEN cl.user_id = ? THEN LOWER(cl.reaction) END), '') AS user_reaction

        FROM vine_comments c
        JOIN vine_users u ON u.id = c.user_id
        LEFT JOIN vine_comment_likes cl ON cl.comment_id = c.id
        WHERE c.post_id = ?
        GROUP BY c.id
        ORDER BY c.created_at DESC
      `,
            [userId, userId, postId]
          );
          return results;
        });
      }
    );

    res.json(rows);
  } catch (err) {
    console.error("Fetch comments failed:", err);
    res.status(500).json([]);
  }
});

// Latest public/follower-visible posts strip
router.get("/posts/trending", authOptional, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    const viewerId = req.user?.id || null;
    const limit = Math.min(Number(req.query.limit || 10), 20);
    const rows = await runVinePerfRoute(
      "latest-posts",
      {
        viewer_id: Number(viewerId || 0),
        limit,
      },
      async (perfCtx) => {
        await ensureVinePerformanceSchema();
        const cacheKey = buildVineCacheKey("latest-posts", viewerId || 0, limit);
        return readThroughVineCache(cacheKey, VINE_CACHE_TTLS.trending, async () =>
          getLatestNetworkPostRows({ viewerId, limit }, perfCtx)
        );
      }
    );

    res.json(rows);
  } catch (err) {
    console.error("Latest posts strip error:", err);
    res.status(500).json([]);
  }
});

// Deprecated ranked feed kept only as an emergency debug route.
router.get("/posts/_legacy-ranked-debug", authOptional, async (req, res) => {
  try {
    const viewerId = req.user?.id || null;

    // LOGGED OUT FEED
    if (!viewerId) {
      const [rows] = await db.query(`
        SELECT 
          p.id,
          p.user_id,
          p.content,
          p.image_url,
          p.link_preview,
          p.created_at AS created_at,
          p.created_at AS sort_time,

          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,

          (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id)    AS like_count,
          (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) AS comment_count,
          (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id)  AS revine_count,


          0 AS user_liked,
          0 AS user_revined,
          0 AS user_bookmarked,

          (
            (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id) * 2 +
            (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) * 3 +
            (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id) * 4 -
            (TIMESTAMPDIFF(HOUR, p.created_at, NOW()) * 0.2)
          ) AS score

        FROM vine_posts p
        JOIN vine_users u ON p.user_id = u.id
        ORDER BY score DESC
        LIMIT 100
      `);

      return res.json(rows);
    }

    // LOGGED IN FEED
    const [rows] = await db.query(`
      SELECT 
        p.id,
        p.user_id,
        p.content,
        p.image_url,
        p.link_preview,
        p.created_at AS created_at,
        p.created_at AS sort_time,

        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified,

        (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id)    AS like_count,
        (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) AS comment_count,
        (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id)  AS revine_count,

        (SELECT COUNT(*) > 0 
          FROM vine_likes 
          WHERE post_id = p.id AND user_id = ?) AS user_liked,

        (SELECT COUNT(*) > 0 
          FROM vine_revines 
          WHERE post_id = p.id AND user_id = ?) AS user_revined,

        (SELECT COUNT(*) > 0
          FROM vine_bookmarks
          WHERE post_id = p.id AND user_id = ?) AS user_bookmarked,

        (
          (SELECT COUNT(*) FROM vine_likes WHERE post_id = p.id) * 2 +
          (SELECT COUNT(*) FROM vine_comments WHERE post_id = p.id) * 3 +
          (SELECT COUNT(*) FROM vine_revines WHERE post_id = p.id) * 4 +

          IF(EXISTS (
            SELECT 1 FROM vine_follows 
            WHERE follower_id = ? AND following_id = p.user_id
          ), 5, 0) -

          (TIMESTAMPDIFF(HOUR, p.created_at, NOW()) * 0.2)
        ) AS score

      FROM vine_posts p
      JOIN vine_users u ON p.user_id = u.id
      WHERE NOT EXISTS (
        SELECT 1 FROM vine_blocks b
        WHERE (b.blocker_id = u.id AND b.blocked_id = ?)
           OR (b.blocker_id = ? AND b.blocked_id = u.id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM vine_mutes m
        WHERE m.muter_id = ? AND m.muted_id = u.id
      )
      ORDER BY score DESC
      LIMIT 100
    `, [viewerId, viewerId, viewerId, viewerId, viewerId, viewerId, viewerId]);

    res.json(rows);

  } catch (err) {
    console.error("Feed error:", err);
    res.status(500).json([]);
  }
});

// 🔁 Toggle revine (single source of truth)
router.post("/posts/:id/revine", authMiddleware, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    await ensureVineRevineQuoteSchema();
    const postId = req.params.id;
    const userId = req.user.id;
    const hasQuoteContent = Object.prototype.hasOwnProperty.call(req.body || {}, "quote_content");
    const quoteContent = hasQuoteContent
      ? String(req.body?.quote_content || "").trim().slice(0, 5000)
      : null;

    // Get post owner
    const [[post]] = await db.query(
      "SELECT user_id FROM vine_posts WHERE id = ?",
      [postId]
    );

    if (!post) return res.status(404).json({ message: "Post not found" });
    if (await isUserBlocked(post.user_id, userId)) {
      return res.status(403).json({ message: "You have been blocked" });
    }
    const communityAccess = await isMemberOfPostCommunity(postId, userId);
    if (!communityAccess.exists) return res.status(404).json({ message: "Post not found" });
    if (!communityAccess.allowed) {
      return res.status(403).json({ message: "Join this community to comment or revine." });
    }

    const postOwnerId = post.user_id;

    const [existing] = await db.query(
      "SELECT quote_content FROM vine_revines WHERE user_id = ? AND post_id = ?",
      [userId, postId]
    );

    if (existing.length) {
      if (hasQuoteContent && quoteContent) {
        await db.query(
          "UPDATE vine_revines SET quote_content = ?, quote_updated_at = NOW() WHERE user_id = ? AND post_id = ?",
          [quoteContent, userId, postId]
        );
      } else {
        await db.query(
          "DELETE FROM vine_revines WHERE user_id = ? AND post_id = ?",
          [userId, postId]
        );
      }
    } else {
      await db.query(
        "INSERT INTO vine_revines (user_id, post_id, quote_content, quote_updated_at) VALUES (?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE NOW() END)",
        [userId, postId, quoteContent, quoteContent]
      );
      // ✅ Create notification only if not revining own post
      if (postOwnerId !== userId) {
        const muted = await isMutedBy(postOwnerId, userId);
        if (!muted) {
        await db.query(
          `INSERT INTO vine_notifications 
           (user_id, actor_id, type, post_id)
           VALUES (?, ?, 'revine', ?)`,
          [postOwnerId, userId, postId]
        );

        // 🔥 REAL-TIME PUSH
        io.to(`user-${postOwnerId}`).emit("notification");
        }
      }
    }

    const [[count]] = await db.query(
      "SELECT COUNT(*) AS total FROM vine_revines WHERE post_id = ?",
      [postId]
    );

    clearVineReadCache();
    res.json({
      revines: count.total,
      user_revined: Boolean(!existing.length || (hasQuoteContent && quoteContent)),
      quote_content: !existing.length || (hasQuoteContent && quoteContent)
        ? quoteContent
        : null,
    });
    emitVineFeedUpdated({
      type: existing.length && !(hasQuoteContent && quoteContent) ? "revine_removed" : "revine_added",
      postId,
      actorId: userId,
    });

  } catch (err) {
    console.error("REVINE ERROR:", err);
    res.status(500).json({ message: "Failed to revine" });
  }
});

// ❤️ Toggle like
router.post("/posts/:id/like", requireVineAuth, async (req, res) => {
  await ensurePostReactionSchema();
  const postId = req.params.id;
  const userId = req.user.id;
  const selectedReaction = normalizePostReaction(req.body?.reaction || "like");
  const activeSuspension = await getActiveInteractionSuspension(userId);
  if (activeSuspension) {
    return res.status(403).json(buildSuspensionResponse(activeSuspension));
  }

  // Find post owner
  const [[post]] = await db.query(
    "SELECT user_id FROM vine_posts WHERE id = ?",
    [postId]
  );

  if (!post) return res.status(404).json({ message: "Post not found" });
  if (await isUserBlocked(post.user_id, userId)) {
    return res.status(403).json({ message: "You have been blocked" });
  }

  const postOwnerId = post.user_id;

  const [existing] = await db.query(
    "SELECT COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction FROM vine_likes WHERE user_id = ? AND post_id = ?",
    [userId, postId]
  );

  let viewerReaction = selectedReaction;
  if (existing.length) {
    const currentReaction = normalizePostReaction(existing[0].reaction);
    if (currentReaction === selectedReaction) {
      await db.query(
        "DELETE FROM vine_likes WHERE user_id = ? AND post_id = ?",
        [userId, postId]
      );
      viewerReaction = null;
    } else {
      await db.query(
        "UPDATE vine_likes SET reaction = ? WHERE user_id = ? AND post_id = ?",
        [selectedReaction, userId, postId]
      );
      viewerReaction = selectedReaction;
    }
  } else {
    await db.query(
      "INSERT INTO vine_likes (user_id, post_id, reaction) VALUES (?, ?, ?)",
      [userId, postId, selectedReaction]
    );

    // ✅ Create notification (only if not liking own post)
    if (postOwnerId !== userId) {
      const muted = await isMutedBy(postOwnerId, userId);
      if (!muted) {
      await notifyUser({
        userId: postOwnerId,
        actorId: userId,
        type: "like",
        postId,
        meta: { reaction: selectedReaction },
      });
      }
    }
  }

  const [[count]] = await db.query(
    "SELECT COUNT(*) AS total FROM vine_likes WHERE post_id = ?",
    [postId]
  );

  const [reactionRows] = await db.query(
    `
    SELECT
      COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction,
      COUNT(*) AS total
    FROM vine_likes
    WHERE post_id = ?
    GROUP BY COALESCE(NULLIF(LOWER(reaction), ''), 'like')
    `,
    [postId]
  );
  const reactionCounts = { like: 0, love: 0, happy: 0, sad: 0, care: 0 };
  for (const row of reactionRows) {
    const key = normalizePostReaction(row.reaction);
    reactionCounts[key] = Number(row.total || 0);
  }

  res.json({
    likes: count.total,
    user_liked: Boolean(viewerReaction),
    viewer_reaction: viewerReaction,
    reaction_counts: reactionCounts,
  });
  clearVineReadCache();
});

// 🔒 Change password
router.patch("/users/me/change-password", authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "Missing password fields" });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: "Password too short" });
    }

    const [[user]] = await db.query(
      "SELECT password_hash FROM vine_users WHERE id = ?",
      [userId]
    );
    if (!user) return res.status(404).json({ message: "User not found" });

    const ok = await bcrypt.compare(currentPassword, user.password_hash);
    if (!ok) {
      return res.status(401).json({ message: "Current password is incorrect" });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    await db.query("UPDATE vine_users SET password_hash = ? WHERE id = ?", [
      hash,
      userId,
    ]);

    res.json({ success: true });
  } catch (err) {
    console.error("Change password error:", err);
    res.status(500).json({ message: "Failed to update password" });
  }
});

// 🔖 Toggle bookmark
router.post("/posts/:id/bookmark", requireVineAuth, requireUnrestrictedVineAccess, async (req, res) => {
  const postId = req.params.id;
  const userId = req.user.id;

  const [[post]] = await db.query(
    "SELECT user_id FROM vine_posts WHERE id = ?",
    [postId]
  );

  if (!post) return res.status(404).json({ message: "Post not found" });
  if (await isUserBlocked(post.user_id, userId)) {
    return res.status(403).json({ message: "You have been blocked" });
  }

  const [existing] = await db.query(
    "SELECT 1 FROM vine_bookmarks WHERE user_id = ? AND post_id = ?",
    [userId, postId]
  );

  if (existing.length) {
    await db.query(
      "DELETE FROM vine_bookmarks WHERE user_id = ? AND post_id = ?",
      [userId, postId]
    );
  } else {
    await db.query(
      "INSERT INTO vine_bookmarks (user_id, post_id, created_at) VALUES (?, ?, NOW())",
      [userId, postId]
    );
  }

  clearVineReadCache();
  res.json({ user_bookmarked: !existing.length });
});

// Post-view tracking is intentionally disabled in the budget-first path.
router.post("/posts/:id/view", authOptional, async (req, res) => {
  res.status(204).end();
});

// Add comment or reply
router.post("/posts/:id/comments", authMiddleware, async (req, res) => {
  try {
    const postId = Number(req.params.id);
    const userId = req.user?.id;
    let { content, parent_comment_id } = req.body;

    if (!userId) {
      return res.status(401).json({ message: "No user in token" });
    }
    const activeSuspension = await getActiveInteractionSuspension(userId);
    if (activeSuspension) {
      return res.status(403).json(buildSuspensionResponse(activeSuspension));
    }

    if (!content || !content.trim()) {
      return res.status(400).json({ message: "Comment required" });
    }

    if (!parent_comment_id) parent_comment_id = null;

    // Get post owner
    const [[post]] = await db.query(
      "SELECT user_id FROM vine_posts WHERE id = ?",
      [postId]
    );

    if (!post) return res.status(404).json({ message: "Post not found" });
    if (await isUserBlocked(post.user_id, userId)) {
      return res.status(403).json({ message: "You have been blocked" });
    }
    const communityAccess = await isMemberOfPostCommunity(postId, userId);
    if (!communityAccess.exists) return res.status(404).json({ message: "Post not found" });
    if (!communityAccess.allowed) {
      return res.status(403).json({ message: "Join this community to comment or revine." });
    }

    const postOwnerId = post.user_id;

    // Insert comment
    const [result] = await db.query(
      `INSERT INTO vine_comments (post_id, user_id, content, parent_comment_id)
       VALUES (?, ?, ?, ?)`,
      [postId, userId, content, parent_comment_id]
    );

    const commentId = result.insertId;

    // -------- COMMENT NOTIFICATION ----------
    if (!parent_comment_id && postOwnerId !== userId) {
      const muted = await isMutedBy(postOwnerId, userId);
      if (!muted) {
      await db.query(
        `INSERT INTO vine_notifications 
         (user_id, actor_id, type, post_id, comment_id)
         VALUES (?, ?, 'comment', ?, ?)`,
        [postOwnerId, userId, postId, commentId]
      );

      // 🔥 REAL-TIME PUSH
      io.to(`user-${postOwnerId}`).emit("notification");
      }
    }

    // -------- REPLY NOTIFICATION ----------
    if (parent_comment_id) {
      const [[parent]] = await db.query(
        "SELECT user_id FROM vine_comments WHERE id = ?",
        [parent_comment_id]
      );

      if (parent && parent.user_id !== userId) {
        const muted = await isMutedBy(parent.user_id, userId);
        if (!muted) {
        await db.query(
          `INSERT INTO vine_notifications 
           (user_id, actor_id, type, post_id, comment_id)
           VALUES (?, ?, 'reply', ?, ?)`,
          [parent.user_id, userId, postId, commentId]
        );

        // 🔥 REAL-TIME PUSH
        io.to(`user-${parent.user_id}`).emit("notification");
        }
      }
    }

    const mentions = extractMentions(content || "");
    await notifyMentions({
      mentions,
      actorId: userId,
      postId,
      commentId,
      type: "mention_comment",
    });
    emitVineFeedUpdated({
      type: parent_comment_id ? "reply_created" : "comment_created",
      postId,
      commentId,
      actorId: userId,
    });
    res.json({ success: true });

  } catch (err) {
    console.error("COMMENT ROUTE ERROR:", err);
    res.status(500).json({ message: "Failed to add comment" });
  }
});
// ❤️ Like / Unlike a comment
router.post("/comments/:id/like", requireVineAuth, async (req, res) => {
  try {
    await ensureCommentReactionSchema();
    const commentId = req.params.id;
    const userId = req.user.id;
    const selectedReaction = normalizeCommentReaction(req.body?.reaction || "like");
    const activeSuspension = await getActiveInteractionSuspension(userId);
    if (activeSuspension) {
      return res.status(403).json(buildSuspensionResponse(activeSuspension));
    }

    // Get comment owner + post
    const [[comment]] = await db.query(
      "SELECT user_id, post_id FROM vine_comments WHERE id = ?",
      [commentId]
    );

    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }

    const [existing] = await db.query(
      "SELECT COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction FROM vine_comment_likes WHERE user_id = ? AND comment_id = ?",
      [userId, commentId]
    );

    let viewerReaction = selectedReaction;
    if (existing.length) {
      const currentReaction = normalizeCommentReaction(existing[0].reaction);
      if (currentReaction === selectedReaction) {
        // Unlike
        await db.query(
          "DELETE FROM vine_comment_likes WHERE user_id = ? AND comment_id = ?",
          [userId, commentId]
        );
        viewerReaction = null;
      } else {
        await db.query(
          "UPDATE vine_comment_likes SET reaction = ? WHERE user_id = ? AND comment_id = ?",
          [selectedReaction, userId, commentId]
        );
        viewerReaction = selectedReaction;
      }
    } else {
      // Like
      await db.query(
        "INSERT INTO vine_comment_likes (user_id, comment_id, reaction) VALUES (?, ?, ?)",
        [userId, commentId, selectedReaction]
      );

      // 🔔 Create notification (only if not your own comment)
      if (comment.user_id !== userId) {
        const muted = await isMutedBy(comment.user_id, userId);
        if (!muted) {
        await notifyUser({
          userId: comment.user_id,
          actorId: userId,
          type: "like_comment",
          postId: comment.post_id,
          commentId,
          meta: { reaction: selectedReaction },
        });
        }
      }
    }

    const [[count]] = await db.query(
      "SELECT COUNT(*) AS total FROM vine_comment_likes WHERE comment_id = ?",
      [commentId]
    );

    const [reactionRows] = await db.query(
      `
      SELECT
        COALESCE(NULLIF(LOWER(reaction), ''), 'like') AS reaction,
        COUNT(*) AS total
      FROM vine_comment_likes
      WHERE comment_id = ?
      GROUP BY COALESCE(NULLIF(LOWER(reaction), ''), 'like')
      `,
      [commentId]
    );
    const reactionCounts = { like: 0, love: 0, happy: 0, sad: 0, care: 0 };
    for (const row of reactionRows) {
      const key = normalizeCommentReaction(row.reaction);
      reactionCounts[key] = Number(row.total || 0);
    }

    res.json({
      like_count: count.total,
      user_liked: Boolean(viewerReaction),
      user_reaction: viewerReaction,
      reaction_counts: reactionCounts,
    });
    clearVineReadCache();

  } catch (err) {
    console.error("Failed to like comment:", err);
    res.status(500).json({ message: "Failed to like comment" });
  }
});

// 🔁 Toggle revine (reshares)
router.post("/posts/:id/revine", authMiddleware, requireUnrestrictedVineAccess, async (req, res) => {
  try {
    const postId = Number(req.params.id);
    const userId = req.user.id;

    // Find post owner
    const [[post]] = await db.query(
      "SELECT user_id FROM vine_posts WHERE id = ?",
      [postId]
    );

    if (!post) return res.status(404).json({ message: "Post not found" });
    const communityAccess = await isMemberOfPostCommunity(postId, userId);
    if (!communityAccess.exists) return res.status(404).json({ message: "Post not found" });
    if (!communityAccess.allowed) {
      return res.status(403).json({ message: "Join this community to comment or revine." });
    }

    const postOwnerId = post.user_id;

    const [existing] = await db.query(
      "SELECT 1 FROM vine_revines WHERE user_id = ? AND post_id = ?",
      [userId, postId]
    );

    if (existing.length) {
      await db.query(
        "DELETE FROM vine_revines WHERE user_id = ? AND post_id = ?",
        [userId, postId]
      );
    } else {
      await db.query(
        "INSERT INTO vine_revines (user_id, post_id) VALUES (?, ?)",
        [userId, postId]
      );
      // 🔔 Create notification (only if not own post)
      if (postOwnerId !== userId) {
        await db.query(`
          INSERT INTO vine_notifications (user_id, actor_id, type, post_id)
          VALUES (?, ?, 'revine', ?)
        `, [postOwnerId, userId, postId]);

        // optional realtime later:
        // io.to(`user-${postOwnerId}`).emit("notification");
      }
    }

    const [[count]] = await db.query(
      "SELECT COUNT(*) AS total FROM vine_revines WHERE post_id = ?",
      [postId]
    );

    res.json({
      revines: count.total,
      user_revined: !existing.length
    });

  } catch (err) {
    console.error("REVINE ERROR:", err);
    res.status(500).json({ message: "Failed to revine" });
  }
});

// DELETE a comment or reply (post owner, comment author, or moderator)
router.delete("/comments/:id", requireVineAuth, async (req, res) => {
  const commentId = req.params.id;
  const requesterId = req.user.id; // From your requireVineAuth middleware

  try {
    // 1. Find comment author and post owner
    const [rows] = await db.query(`
      SELECT c.user_id AS comment_owner_id, p.user_id AS post_owner_id
      FROM vine_comments c
      JOIN vine_posts p ON c.post_id = p.id 
      WHERE c.id = ?
    `, [commentId]);

    if (rows.length === 0) {
      return res.status(404).json({ message: "Comment not found" });
    }

    const isModerator = isModeratorAccount(req.user);
    const canDelete =
      Number(rows[0].post_owner_id) === Number(requesterId) ||
      Number(rows[0].comment_owner_id) === Number(requesterId) ||
      isModerator;

    if (!canDelete) {
      return res.status(403).json({ message: "Not allowed" });
    }

    // 3. Delete replies + comment
    await db.query("DELETE FROM vine_comments WHERE parent_comment_id = ?", [commentId]);
    await db.query("DELETE FROM vine_comments WHERE id = ?", [commentId]);

    emitVineFeedUpdated({
      type: "comment_deleted",
      commentId: Number(commentId),
      actorId: requesterId,
    });
    res.json({ success: true, message: "Comment deleted successfully" });
  } catch (err) {
    console.error("Delete Error:", err);
    res.status(500).json({ message: "Failed to delete comment" });
  }
});
// DELETE an original post (DB + Cloudinary)
router.delete("/posts/:id", requireVineAuth, async (req, res) => {
  const postId = req.params.id;
  const userId = req.user.id;

  try {
    // 1️⃣ Fetch post + ownership + images
    const [[post]] = await db.query(
      "SELECT user_id, image_url FROM vine_posts WHERE id = ?",
      [postId]
    );

    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    const isModerator = isModeratorAccount(req.user);
    if (Number(post.user_id) !== Number(userId) && !isModerator) {
      return res
        .status(403)
        .json({ message: "Not allowed" });
    }

    // 2️⃣ Delete images from Cloudinary (if any)
    if (post.image_url) {
      let images = [];
      try {
        const parsed = JSON.parse(post.image_url);
        images = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      } catch {
        images = [post.image_url];
      }
      await Promise.all(images.map((url) => deleteCloudinaryByUrl(url)));
    }

    // 3️⃣ Delete post from DB
    await db.query("DELETE FROM vine_post_tags WHERE post_id = ?", [postId]).catch(() => {});
    await db.query("DELETE FROM vine_posts WHERE id = ?", [postId]);

    emitVineFeedUpdated({
      type: "post_deleted",
      postId: Number(postId),
      actorId: userId,
    });
    res.json({ success: true, message: "Post deleted" });
  } catch (err) {
    console.error("Delete Post Error:", err);
    res.status(500).json({ message: "Server error during deletion" });
  }
});

// EDIT a post (owner or moderator)
router.patch("/posts/:id", requireVineAuth, async (req, res) => {
  const postId = Number(req.params.id);
  const userId = Number(req.user.id);
  const content = String(req.body?.content || "").trim();

  if (!postId) return res.status(400).json({ message: "Invalid post id" });
  if (!content) return res.status(400).json({ message: "Post content is required" });
  if (content.length > VINE_POST_MAX_LENGTH) {
    return res.status(400).json({ message: "Post too long" });
  }

  try {
    const [[post]] = await db.query(
      "SELECT id, user_id FROM vine_posts WHERE id = ? LIMIT 1",
      [postId]
    );
    if (!post) return res.status(404).json({ message: "Post not found" });

    const isModerator = isModeratorAccount(req.user);
    if (Number(post.user_id) !== userId && !isModerator) {
      return res.status(403).json({ message: "Not allowed" });
    }

    await db.query(
      "UPDATE vine_posts SET content = ?, updated_at = NOW() WHERE id = ?",
      [content, postId]
    );

    await syncPostTagLinks({
      postId,
      actorId: userId,
      content,
    });

    clearVineReadCache();
    return res.json({ success: true });
  } catch (err) {
    console.error("Edit post error:", err);
    return res.status(500).json({ message: "Failed to edit post" });
  }
});

// avatars
const uploadAvatarMiddleware = (req, res, next) => {
  uploadAvatarMemory.single("avatar")(req, res, (err) => {
    if (err) {
      console.error("Avatar upload error:", err);
      const message =
        err?.message ||
        err?.error?.message ||
        err?.code ||
        "Upload failed";
      const details = (() => {
        try {
          return JSON.stringify(err, Object.getOwnPropertyNames(err));
        } catch {
          return "";
        }
      })();
      return res.status(400).json({
        message,
        code: err?.code,
        name: err?.name,
        http_code: err?.http_code || err?.error?.http_code,
        details,
      });
    }
    return next();
  });
};

router.post("/users/avatar", authenticate, uploadAvatarMiddleware, async (req, res) => {
  let conn = null;
  let uploadedAvatarUrl = null;
  let avatarPersisted = false;
  const userId = Number(req.user?.id || 0);
  const clientRequestId = normalizeClientRequestId(req.body?.client_request_id);

  try {
    if (!req.file) {
      console.warn("Avatar upload missing file", {
        hasBody: Boolean(req.body),
        contentType: req.headers["content-type"],
      });
      return res.status(400).json({ message: "No file uploaded" });
    }

    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    await ensureVineRequestDedupSchema();
    await ensureVinePostSourceSchema();

    if (clientRequestId) {
      const [[existing]] = await db.query(
        `
        SELECT p.id AS post_id, u.avatar_url
        FROM vine_posts p
        JOIN vine_users u ON u.id = p.user_id
        WHERE p.user_id = ? AND p.client_request_id = ?
        LIMIT 1
        `,
        [userId, clientRequestId]
      );
      if (existing?.post_id) {
        const post = await getVinePostRowById(existing.post_id, userId);
        return res.json({
          avatar_url: existing.avatar_url,
          post_id: Number(existing.post_id),
          post,
          duplicate: true,
        });
      }
    }

    const normalized = await normalizeImageBuffer(req.file);
    const prepared = await buildCommunityAvatarBuffer(normalized.buffer);
    const upload = await uploadBufferToCloudinary(prepared.buffer, {
      folder: "vine/avatars",
      resource_type: "image",
      format: "jpg",
      content_type: prepared.mimetype,
      transformation: [{ width: 400, height: 400, crop: "fill", gravity: "face" }],
    });
    const avatarUrl = upload.secure_url;
    uploadedAvatarUrl = avatarUrl;
    const postSourceLabel = summarizeVinePostSource(req.get("user-agent"));
    const profilePicturePost = buildProfilePicturePostPayload({
      avatarUrl,
      clientRequestId,
      postSourceLabel,
    });

    conn = await db.getConnection();
    await conn.beginTransaction();

    const [[userRow]] = await conn.query(
      "SELECT avatar_url FROM vine_users WHERE id = ? LIMIT 1 FOR UPDATE",
      [userId]
    );
    if (!userRow) {
      const error = new Error("User not found");
      error.statusCode = 404;
      throw error;
    }

    await conn.query("UPDATE vine_users SET avatar_url = ? WHERE id = ?", [avatarUrl, userId]);

    const [postResult] = await conn.query(
      `
      INSERT INTO vine_posts
        (user_id, content, image_url, topic_tag, client_request_id, post_source_label, post_source_origin)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [
        userId,
        profilePicturePost.content,
        profilePicturePost.imageUrl,
        profilePicturePost.topicTag,
        profilePicturePost.clientRequestId,
        profilePicturePost.postSourceLabel,
        profilePicturePost.postSourceLabel ? "live" : null,
      ]
    );
    const createdPostId = Number(postResult.insertId);

    await conn.commit();
    avatarPersisted = true;
    conn.release();
    conn = null;

    if (userRow?.avatar_url && userRow.avatar_url !== avatarUrl) {
      await db.query(
        "DELETE FROM vine_profile_media_comments WHERE owner_user_id = ? AND media_type = 'avatar' AND media_url = ?",
        [userId, userRow.avatar_url]
      ).catch(() => {});

      // Older profile-picture posts keep using their original image URL. Only
      // remove the previous upload when no post still references it.
      let oldAvatarIsReferenced = true;
      try {
        const [[reference]] = await db.query(
          `
          SELECT id
          FROM vine_posts
          WHERE user_id = ?
            AND image_url IS NOT NULL
            AND LOCATE(?, image_url) > 0
          LIMIT 1
          `,
          [userId, userRow.avatar_url]
        );
        oldAvatarIsReferenced = Boolean(reference?.id);
      } catch (referenceErr) {
        console.warn("Avatar reference check failed; preserving old image", referenceErr?.message || referenceErr);
      }
      if (!oldAvatarIsReferenced) {
        await deleteCloudinaryByUrl(userRow.avatar_url).catch(() => {});
      }
    }

    await syncPostTagLinks({
      postId: createdPostId,
      actorId: userId,
      content: profilePicturePost.content,
    }).catch((tagErr) => {
      console.warn("Profile picture post tag sync failed", tagErr?.message || tagErr);
    });

    const post = await getVinePostRowById(createdPostId, userId).catch(() => null);
    emitVineFeedUpdated({
      type: "post_created",
      postId: createdPostId,
      communityId: null,
      authorId: userId,
      reason: "profile_picture_changed",
    });

    res.json({
      avatar_url: avatarUrl,
      post_id: createdPostId,
      post,
    });
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch {
        // ignore rollback failures
      }
      conn.release();
      conn = null;
    }

    if (uploadedAvatarUrl && !avatarPersisted) {
      await deleteCloudinaryByUrl(uploadedAvatarUrl).catch(() => {});
    }

    if (err?.code === "ER_DUP_ENTRY" && clientRequestId && userId) {
      const [[existing]] = await db.query(
        `
        SELECT p.id AS post_id, u.avatar_url
        FROM vine_posts p
        JOIN vine_users u ON u.id = p.user_id
        WHERE p.user_id = ? AND p.client_request_id = ?
        LIMIT 1
        `,
        [userId, clientRequestId]
      ).catch(() => [[]]);
      if (existing?.post_id) {
        const post = await getVinePostRowById(existing.post_id, userId).catch(() => null);
        return res.json({
          avatar_url: existing.avatar_url,
          post_id: Number(existing.post_id),
          post,
          duplicate: true,
        });
      }
    }

    console.error("Avatar upload error:", err);
    res.status(err?.statusCode || 500).json({ message: err?.message || "Upload failed" });
  }
});

// banners
router.post(
  "/users/banner",
  authenticate,
  uploadBannerMemory.single("banner"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      if (!req.user || !req.user.id) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const normalized = await normalizeImageBuffer(req.file);
      const prepared = await buildCommunityBannerBuffer(normalized.buffer);
      const [[userRow]] = await db.query(
        "SELECT banner_url FROM vine_users WHERE id = ? LIMIT 1",
        [req.user.id]
      );
      const upload = await uploadBufferToCloudinary(prepared.buffer, {
        folder: "vine/banners",
        resource_type: "image",
        format: "jpg",
        content_type: prepared.mimetype,
        transformation: [{ width: 1500, height: 500, crop: "fill" }],
      });
      const bannerUrl = upload.secure_url;

      await db.query(
        "UPDATE vine_users SET banner_url = ? WHERE id = ?",
        [bannerUrl, req.user.id]
      );

      if (userRow?.banner_url && userRow.banner_url !== bannerUrl) {
        await db.query(
          "DELETE FROM vine_profile_media_comments WHERE owner_user_id = ? AND media_type = 'banner' AND media_url = ?",
          [req.user.id, userRow.banner_url]
        ).catch(() => {});
        await deleteCloudinaryByUrl(userRow.banner_url).catch(() => {});
      }

      clearVineReadCache();
      res.json({ banner_url: bannerUrl });

    } catch (err) {
      console.error("Banner upload error:", err);
      res.status(500).json({ message: "Upload failed" });
    }
  }
);
//update profile
router.post("/users/update-profile", authenticate, async (req, res) => {
  let conn;
  try {
    await ensureProfileAboutSchema();
    const {
      email,
      display_name,
      bio,
      location,
      website,
      hobbies,
      date_of_birth,
      favorite_movies,
      favorite_songs,
      favorite_musicians,
      favorite_books,
      movie_genres,
      gender,
      contact_email,
      phone_number,
      tiktok_username,
      instagram_username,
      twitter_username,
    } = req.body;

    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (normalizedEmail) {
      const [[existing]] = await db.query(
        "SELECT id FROM vine_users WHERE email = ? AND id != ? LIMIT 1",
        [normalizedEmail, req.user.id]
      );
      if (existing) {
        return res.status(409).json({ message: "Email already in use" });
      }
    }

    conn = await db.getConnection();
    await conn.beginTransaction();

    await conn.query(
      `
      UPDATE vine_users
      SET 
        email = COALESCE(?, email),
        bio = ?,
        location = ?,
        website = ?,
        hobbies = ?,
        favorite_movies = ?,
        favorite_songs = ?,
        favorite_musicians = ?,
        favorite_books = ?,
        movie_genres = ?,
        gender = ?,
        contact_email = ?,
        phone_number = ?,
        tiktok_username = ?,
        instagram_username = ?,
        twitter_username = ?
      WHERE id = ?
      `,
      [
        normalizedEmail || null,
        bio || null,
        location || null,
        website || null,
        hobbies || null,
        favorite_movies || null,
        favorite_songs || null,
        favorite_musicians || null,
        favorite_books || null,
        movie_genres || null,
        gender || null,
        contact_email || null,
        phone_number || null,
        tiktok_username || null,
        instagram_username || null,
        twitter_username || null,
        req.user.id
      ]
    );

    let displayNameResult = null;
    const normalizedDisplayName = normalizeDisplayNameInput(display_name);
    if (normalizedDisplayName) {
      displayNameResult = await updateUserDisplayName(conn, req.user.id, normalizedDisplayName);
    }

    let birthdayResult = null;
    const normalizedBirthday = String(date_of_birth || "").trim();
    if (normalizedBirthday) {
      birthdayResult = await updateUserBirthday(conn, req.user.id, normalizedBirthday);
    }

    await conn.commit();
    conn.release();
    conn = null;

    clearVineReadCache();
    res.json({
      success: true,
      ...(displayNameResult ? { display_name: displayNameResult } : {}),
      ...(birthdayResult ? { birthday: birthdayResult } : {}),
    });
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch {
        // ignore rollback failures
      }
      conn.release();
    }
    console.error("Update profile error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to update profile",
      ...(err?.details || {}),
    });
  }
});

router.patch("/users/me/birthday", authenticate, async (req, res) => {
  let conn;
  try {
    await ensureProfileAboutSchema();
    conn = await db.getConnection();
    await conn.beginTransaction();
    const result = await updateUserBirthday(conn, req.user.id, req.body?.date_of_birth);
    await conn.commit();
    conn.release();
    conn = null;
    clearVineReadCache();
    res.json(result);
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch {
        // ignore rollback failures
      }
      conn.release();
    }
    console.error("Update birthday error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save birthday",
      ...(err?.details || {}),
    });
  }
});

router.patch("/users/me/display-name", authenticate, async (req, res) => {
  let conn;
  try {
    conn = await db.getConnection();
    await conn.beginTransaction();
    const result = await updateUserDisplayName(conn, req.user.id, req.body?.display_name);
    await conn.commit();
    conn.release();
    conn = null;
    clearVineReadCache();
    res.json(result);
  } catch (err) {
    if (conn) {
      try {
        await conn.rollback();
      } catch {
        // ignore rollback failures
      }
      conn.release();
    }
    console.error("Update display name error:", err);
    res.status(err?.statusCode || 500).json({
      message: err?.message || "Failed to save display name",
      ...(err?.details || {}),
    });
  }
});

// update privacy/settings
router.patch("/users/me/settings", authenticate, async (req, res) => {
  try {
    await ensureProfileAboutSchema();
    await ensureAdvancedSettingsSchema();
    const {
      dm_privacy,
      is_private,
      hide_like_counts,
      show_last_active,
      about_privacy,
      two_factor_email,
      mentions_privacy,
      tags_privacy,
      hide_from_search,
      notif_inapp_likes,
      notif_inapp_comments,
      notif_inapp_mentions,
      notif_inapp_messages,
      notif_inapp_reports,
      notif_email_likes,
      notif_email_comments,
      notif_email_mentions,
      notif_email_messages,
      notif_email_reports,
      quiet_hours_enabled,
      quiet_hours_start,
      quiet_hours_end,
      notif_digest,
      muted_words,
      autoplay_media,
      blur_sensitive_media,
      birthday_on_profile,
      birthday_on_profile_mode,
      profile_theme,
    } = req.body || {};

    const allowedDm = new Set(["everyone", "followers", "no_one"]);
    const allowedAbout = new Set(["everyone", "followers", "no_one"]);
    const allowedMentions = new Set(["everyone", "followers", "no_one"]);
    const allowedTags = new Set(["everyone", "followers", "no_one"]);
    const allowedDigest = new Set(["instant", "hourly", "daily"]);
    const allowedBirthdayModes = new Set(["month_day", "full_year"]);
    const allowedProfileThemes = new Set([
      "forest", "ocean", "plum", "sunset", "midnight", "rose",
      "gold", "graphite", "aurora", "cherry", "cocoa", "ice",
    ]);
    const updates = [];
    const params = [];

    if (dm_privacy !== undefined) {
      if (!allowedDm.has(dm_privacy)) {
        return res.status(400).json({ message: "Invalid dm_privacy" });
      }
      updates.push("dm_privacy = ?");
      params.push(dm_privacy);
    }

    if (is_private !== undefined) {
      updates.push("is_private = ?");
      params.push(is_private ? 1 : 0);
    }

    if (hide_like_counts !== undefined) {
      updates.push("hide_like_counts = ?");
      params.push(hide_like_counts ? 1 : 0);
    }

    if (show_last_active !== undefined) {
      updates.push("show_last_active = ?");
      params.push(show_last_active ? 1 : 0);
    }

    if (about_privacy !== undefined) {
      if (!allowedAbout.has(about_privacy)) {
        return res.status(400).json({ message: "Invalid about_privacy" });
      }
      updates.push("about_privacy = ?");
      params.push(about_privacy);
    }

    if (two_factor_email !== undefined) {
      updates.push("two_factor_email = ?");
      params.push(two_factor_email ? 1 : 0);
    }

    if (mentions_privacy !== undefined) {
      if (!allowedMentions.has(String(mentions_privacy))) {
        return res.status(400).json({ message: "Invalid mentions_privacy" });
      }
      updates.push("mentions_privacy = ?");
      params.push(mentions_privacy);
    }

    if (tags_privacy !== undefined) {
      if (!allowedTags.has(String(tags_privacy))) {
        return res.status(400).json({ message: "Invalid tags_privacy" });
      }
      updates.push("tags_privacy = ?");
      params.push(tags_privacy);
    }

    if (hide_from_search !== undefined) {
      updates.push("hide_from_search = ?");
      params.push(hide_from_search ? 1 : 0);
    }

    const boolFields = [
      ["notif_inapp_likes", notif_inapp_likes],
      ["notif_inapp_comments", notif_inapp_comments],
      ["notif_inapp_mentions", notif_inapp_mentions],
      ["notif_inapp_messages", notif_inapp_messages],
      ["notif_inapp_reports", notif_inapp_reports],
      ["notif_email_likes", notif_email_likes],
      ["notif_email_comments", notif_email_comments],
      ["notif_email_mentions", notif_email_mentions],
      ["notif_email_messages", notif_email_messages],
      ["notif_email_reports", notif_email_reports],
      ["quiet_hours_enabled", quiet_hours_enabled],
      ["autoplay_media", autoplay_media],
      ["blur_sensitive_media", blur_sensitive_media],
    ];
    for (const [field, value] of boolFields) {
      if (value !== undefined) {
        updates.push(`${field} = ?`);
        params.push(value ? 1 : 0);
      }
    }

    if (quiet_hours_start !== undefined) {
      updates.push("quiet_hours_start = ?");
      params.push(String(quiet_hours_start || "").slice(0, 5) || "22:00");
    }
    if (quiet_hours_end !== undefined) {
      updates.push("quiet_hours_end = ?");
      params.push(String(quiet_hours_end || "").slice(0, 5) || "07:00");
    }
    if (notif_digest !== undefined) {
      if (!allowedDigest.has(String(notif_digest))) {
        return res.status(400).json({ message: "Invalid notif_digest" });
      }
      updates.push("notif_digest = ?");
      params.push(notif_digest);
    }
    if (muted_words !== undefined) {
      updates.push("muted_words = ?");
      params.push(String(muted_words || "").slice(0, 5000) || null);
    }

    if (birthday_on_profile !== undefined) {
      updates.push("birthday_on_profile = ?");
      params.push(birthday_on_profile ? 1 : 0);
    }

    if (birthday_on_profile_mode !== undefined) {
      if (!allowedBirthdayModes.has(String(birthday_on_profile_mode))) {
        return res.status(400).json({ message: "Invalid birthday_on_profile_mode" });
      }
      updates.push("birthday_on_profile_mode = ?");
      params.push(String(birthday_on_profile_mode));
    }

    if (profile_theme !== undefined) {
      const normalizedProfileTheme = String(profile_theme || "").trim().toLowerCase();
      if (!allowedProfileThemes.has(normalizedProfileTheme)) {
        return res.status(400).json({ message: "Invalid profile_theme" });
      }
      updates.push("profile_theme = ?");
      params.push(normalizedProfileTheme);
    }

    if (!updates.length) {
      return res.json({ success: true });
    }

    await db.query(
      `
      UPDATE vine_users
      SET ${updates.join(", ")}
      WHERE id = ?
      `,
      [...params, req.user.id]
    );

    const [[user]] = await db.query(
      `
      SELECT dm_privacy, is_private, hide_like_counts, show_last_active, about_privacy,
             two_factor_email, mentions_privacy, tags_privacy, hide_from_search,
             notif_inapp_likes, notif_inapp_comments, notif_inapp_mentions, notif_inapp_messages, notif_inapp_reports,
             notif_email_likes, notif_email_comments, notif_email_mentions, notif_email_messages, notif_email_reports,
             quiet_hours_enabled, quiet_hours_start, quiet_hours_end, notif_digest,
             muted_words, autoplay_media, blur_sensitive_media,
             birthday_on_profile, birthday_on_profile_mode, profile_theme
      FROM vine_users
      WHERE id = ?
      `,
      [req.user.id]
    );

    clearVineReadCache();
    res.json({ success: true, user });
  } catch (err) {
    console.error("Update settings error:", err);
    res.status(500).json({ message: "Failed to update settings" });
  }
});

router.get("/users/me/preferences", authenticate, async (req, res) => {
  try {
    await ensureProfileAboutSchema();
    await ensureAdvancedSettingsSchema();
    const birthdayEditState = await getBirthdayEditState(db, req.user.id);
    const displayNameEditState = await getDisplayNameEditState(db, req.user.id);
    const [[prefs]] = await db.query(
      `
      SELECT display_name, dm_privacy, is_private, hide_like_counts, show_last_active, about_privacy, date_of_birth,
             birthday_on_profile, birthday_on_profile_mode, profile_theme,
             two_factor_email, mentions_privacy, tags_privacy, hide_from_search,
             notif_inapp_likes, notif_inapp_comments, notif_inapp_mentions, notif_inapp_messages, notif_inapp_reports,
             notif_email_likes, notif_email_comments, notif_email_mentions, notif_email_messages, notif_email_reports,
             quiet_hours_enabled, quiet_hours_start, quiet_hours_end, notif_digest,
             muted_words, autoplay_media, blur_sensitive_media,
             last_seen_notice_version,
             deactivated_at, delete_requested_at
      FROM vine_users
      WHERE id = ?
      LIMIT 1
      `,
      [req.user.id]
    );
    const currentNotice = await getCurrentVineSystemNotice();
    const lastSeenNoticeVersion = String(prefs?.last_seen_notice_version || "").trim();
    const systemNotice = currentNotice
      ? {
          ...currentNotice,
          last_seen_notice_version: lastSeenNoticeVersion || null,
          needs_ack: lastSeenNoticeVersion !== currentNotice.version,
        }
      : null;

    res.json({
      ...(prefs || {}),
      ...birthdayEditState,
      ...displayNameEditState,
      system_notice: systemNotice,
    });
  } catch (err) {
    console.error("Get preferences error:", err);
    res.status(500).json({ message: "Failed to load preferences" });
  }
});

router.post("/system-notice/ack", authenticate, async (req, res) => {
  try {
    const currentNotice = await getCurrentVineSystemNotice();
    if (!currentNotice) {
      return res.json({ success: true, version: null });
    }

    await db.query(
      `
      UPDATE vine_users
      SET last_seen_notice_version = ?
      WHERE id = ?
      `,
      [currentNotice.version, req.user.id]
    );

    res.json({ success: true, version: currentNotice.version });
  } catch (err) {
    console.error("Acknowledge system notice error:", err);
    res.status(500).json({ message: "Failed to save notice acknowledgment" });
  }
});

router.get("/birthdays/upcoming", authenticate, async (req, res) => {
  try {
    await ensureProfileAboutSchema();
    const viewerId = Number(req.user.id || 0);
    const safeDays = Math.max(1, Math.min(60, Number(req.query.days || 14)));
    const cacheKey = buildVineCacheKey("birthdays", viewerId, safeDays);

    const payload = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.birthdays, async () => {
      const [rows] = await timedVineQuery(
        null,
        "birthdays-upcoming.users",
        `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.date_of_birth,
          u.about_privacy,
          (
            SELECT COUNT(*) > 0
            FROM vine_follows f
            WHERE f.follower_id = ? AND f.following_id = u.id
          ) AS is_following,
          (
            SELECT COUNT(*) > 0
            FROM vine_follows f
            WHERE f.follower_id = u.id AND f.following_id = ?
          ) AS is_followed_by
        FROM vine_users u
        WHERE u.id != ?
          AND u.date_of_birth IS NOT NULL
          AND LOWER(COALESCE(u.username, '')) NOT IN ('vine guardian', 'vine_guardian', 'vine news', 'vine_news')
          AND LOWER(COALESCE(u.badge_type, '')) NOT IN ('guardian', 'news')
          AND NOT EXISTS (
            SELECT 1
            FROM vine_blocks b
            WHERE (b.blocker_id = u.id AND b.blocked_id = ?)
               OR (b.blocker_id = ? AND b.blocked_id = u.id)
          )
          AND NOT EXISTS (
            SELECT 1
            FROM vine_mutes m
            WHERE m.muter_id = ? AND m.muted_id = u.id
          )
        `,
        [viewerId, viewerId, viewerId, viewerId, viewerId, viewerId]
      );

      const visibleRows = (Array.isArray(rows) ? rows : []).filter((row) => {
        const privacy = String(row.about_privacy || "everyone").toLowerCase();
        if (privacy === "everyone") return true;
        if (privacy === "followers") return Number(row.is_following) === 1;
        return false;
      });

      const rankedBirthdays = visibleRows
        .map((row) => {
          const birthdayData = getUpcomingBirthdayData(row.date_of_birth);
          if (!birthdayData || birthdayData.daysUntil > safeDays) return null;
          return {
            id: Number(row.id || 0),
            username: row.username || "",
            display_name: row.display_name || row.username || "",
            avatar_url: row.avatar_url || "",
            is_verified: Number(row.is_verified || 0),
            badge_type: row.badge_type || null,
            next_birthday_at: birthdayData.nextBirthdayAt,
            days_until: birthdayData.daysUntil,
            birth_month: birthdayData.birthMonth,
            birth_day: birthdayData.birthDay,
            is_following: Number(row.is_following || 0),
            is_followed_by: Number(row.is_followed_by || 0),
          };
        })
        .filter(Boolean)
        .sort((a, b) => {
          if (a.days_until !== b.days_until) return a.days_until - b.days_until;
          if (a.birth_month !== b.birth_month) return a.birth_month - b.birth_month;
          if (a.birth_day !== b.birth_day) return a.birth_day - b.birth_day;
          return String(a.display_name || a.username).localeCompare(String(b.display_name || b.username));
        });

      return {
        today: rankedBirthdays.filter((row) => row.days_until === 0).slice(0, 8),
        upcoming: rankedBirthdays.filter((row) => row.days_until > 0).slice(0, 12),
        window_days: safeDays,
      };
    });

    res.json(payload);
  } catch (err) {
    console.error("Upcoming birthdays error:", err);
    res.status(500).json({ message: "Failed to load birthdays" });
  }
});

router.get("/users/me/sessions", authenticate, async (req, res) => {
  try {
    await ensureAdvancedSettingsSchema();
    const [rows] = await db.query(
      `
      SELECT id, session_jti, device_info, ip_address, created_at, last_seen_at, revoked_at
      FROM vine_user_sessions
      WHERE user_id = ?
      ORDER BY last_seen_at DESC, created_at DESC
      LIMIT 30
      `,
      [req.user.id]
    );
    const currentJti = String(req.user?.jti || "");
    res.json(
      (rows || []).map((row) => ({
        ...row,
        is_current: currentJti && String(row.session_jti) === currentJti,
      }))
    );
  } catch (err) {
    console.error("Get sessions error:", err);
    res.status(500).json([]);
  }
});

router.post("/users/me/sessions/logout-all", authenticate, async (req, res) => {
  try {
    await ensureAdvancedSettingsSchema();
    const currentJti = String(req.user?.jti || "");
    if (currentJti) {
      await db.query(
        "UPDATE vine_user_sessions SET revoked_at = NOW() WHERE user_id = ? AND session_jti != ? AND revoked_at IS NULL",
        [req.user.id, currentJti]
      );
    } else {
      await db.query(
        "UPDATE vine_user_sessions SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL",
        [req.user.id]
      );
    }
    res.json({ success: true });
  } catch (err) {
    console.error("Logout all sessions error:", err);
    res.status(500).json({ message: "Failed to log out sessions" });
  }
});

router.get("/users/me/export", authenticate, async (req, res) => {
  try {
    const format = String(req.query.format || "json").toLowerCase();
    const userId = req.user.id;
    const [[user]] = await db.query(
      "SELECT id, username, display_name, email, bio, created_at FROM vine_users WHERE id = ? LIMIT 1",
      [userId]
    );
    const [posts] = await db.query(
      "SELECT id, content, created_at FROM vine_posts WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000",
      [userId]
    );
    const [comments] = await db.query(
      "SELECT id, post_id, content, created_at FROM vine_comments WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000",
      [userId]
    );
    const [likes] = await db.query(
      "SELECT post_id, created_at FROM vine_likes WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000",
      [userId]
    );

    if (format === "csv") {
      const csvRows = [
        ["section", "id", "ref", "content", "created_at"].join(","),
        ...posts.map((p) => ["post", p.id, "", JSON.stringify(p.content || ""), p.created_at].join(",")),
        ...comments.map((c) => ["comment", c.id, c.post_id, JSON.stringify(c.content || ""), c.created_at].join(",")),
        ...likes.map((l, idx) => ["like", idx + 1, l.post_id, "", l.created_at].join(",")),
      ].join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="vine-data-export.csv"');
      return res.send(csvRows);
    }

    res.json({
      exported_at: new Date().toISOString(),
      user: user || null,
      posts: posts || [],
      comments: comments || [],
      likes: likes || [],
    });
  } catch (err) {
    console.error("Export data error:", err);
    res.status(500).json({ message: "Failed to export data" });
  }
});

router.post("/users/me/deactivate", authenticate, async (req, res) => {
  try {
    await ensureAdvancedSettingsSchema();
    const [[user]] = await db.query(
      "SELECT email, display_name, username FROM vine_users WHERE id = ? LIMIT 1",
      [req.user.id]
    );
    const now = new Date();
    const dueAt = getAccountDeletionDueAt(now);
    await db.query(
      "UPDATE vine_users SET deactivated_at = NOW(), delete_requested_at = NOW() WHERE id = ?",
      [req.user.id]
    );
    await db.query(
      "UPDATE vine_user_sessions SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL",
      [req.user.id]
    ).catch(() => {});
    sendVineDeletionScheduledEmail(
      user?.email,
      user?.display_name || user?.username || "Viner",
      dueAt
    ).catch((err) => console.warn("Deletion scheduled email failed:", err?.message || err));
    res.json({ success: true, delete_requested_at: now.toISOString(), deletion_due_at: dueAt?.toISOString() || null });
  } catch (err) {
    console.error("Deactivate account error:", err);
    res.status(500).json({ message: "Failed to deactivate account" });
  }
});

router.post("/users/me/delete-request", authenticate, async (req, res) => {
  try {
    await ensureAdvancedSettingsSchema();
    const [[user]] = await db.query(
      "SELECT email, display_name, username FROM vine_users WHERE id = ? LIMIT 1",
      [req.user.id]
    );
    const now = new Date();
    const dueAt = getAccountDeletionDueAt(now);
    await db.query(
      "UPDATE vine_users SET delete_requested_at = NOW(), deactivated_at = COALESCE(deactivated_at, NOW()) WHERE id = ?",
      [req.user.id]
    );
    sendVineDeletionScheduledEmail(
      user?.email,
      user?.display_name || user?.username || "Viner",
      dueAt
    ).catch((err) => console.warn("Deletion request email failed:", err?.message || err));
    res.json({ success: true, delete_requested_at: now.toISOString(), deletion_due_at: dueAt?.toISOString() || null });
  } catch (err) {
    console.error("Delete request error:", err);
    res.status(500).json({ message: "Failed to submit delete request" });
  }
});

router.post("/users/me/cancel-deletion", authenticate, async (req, res) => {
  try {
    await ensureAdvancedSettingsSchema();
    const [[user]] = await db.query(
      "SELECT email, display_name, username, delete_requested_at FROM vine_users WHERE id = ? LIMIT 1",
      [req.user.id]
    );
    if (!user?.delete_requested_at) {
      return res.json({ success: true, pending: false });
    }
    await db.query(
      "UPDATE vine_users SET delete_requested_at = NULL, deactivated_at = NULL WHERE id = ?",
      [req.user.id]
    );
    sendVineDeletionCancelledEmail(
      user?.email,
      user?.display_name || user?.username || "Viner"
    ).catch((err) => console.warn("Deletion cancelled email failed:", err?.message || err));
    res.json({ success: true, pending: false });
  } catch (err) {
    console.error("Cancel deletion error:", err);
    res.status(500).json({ message: "Failed to cancel deletion" });
  }
});

// follow
router.post("/users/:id/poke", authenticate, async (req, res) => {
  try {
    await ensurePokeSchema();
    const actorId = Number(req.user.id);
    const targetId = Number(req.params.id);
    if (!targetId) return res.status(400).json({ message: "Invalid user" });
    if (targetId === actorId) {
      return res.status(400).json({ message: "You cannot poke yourself" });
    }

    const [[targetUser]] = await db.query(
      "SELECT id FROM vine_users WHERE id = ? LIMIT 1",
      [targetId]
    );
    if (!targetUser) return res.status(404).json({ message: "User not found" });

    const [blockedByTarget, blockingTarget] = await Promise.all([
      isUserBlocked(targetId, actorId),
      isUserBlocked(actorId, targetId),
    ]);
    if (blockedByTarget || blockingTarget) {
      return res.status(403).json({ message: "Pokes are unavailable for this profile" });
    }

    const { userLowId, userHighId } = getPokePair(actorId, targetId);
    const [created] = await db.query(
      `
      INSERT IGNORE INTO vine_pokes
        (user_low_id, user_high_id, last_poker_id, last_poked_id, poked_at)
      VALUES (?, ?, ?, ?, NOW())
      `,
      [userLowId, userHighId, actorId, targetId]
    );

    let pokedBack = false;
    if (Number(created.affectedRows || 0) === 0) {
      const [updated] = await db.query(
        `
        UPDATE vine_pokes
        SET last_poker_id = ?, last_poked_id = ?, poked_at = NOW()
        WHERE user_low_id = ?
          AND user_high_id = ?
          AND last_poker_id <> ?
        `,
        [actorId, targetId, userLowId, userHighId, actorId]
      );
      if (Number(updated.affectedRows || 0) === 0) {
        return res.json({ success: true, poke_state: "poked", already_poked: true });
      }
      pokedBack = true;
    }

    if (!(await isMutedBy(targetId, actorId))) {
      await notifyUser({
        userId: targetId,
        actorId,
        type: "poke",
        meta: { poked_back: pokedBack },
      });
    }
    clearVineReadCache("profile-header");
    return res.json({ success: true, poke_state: "poked", poked_back: pokedBack });
  } catch (err) {
    console.error("Poke user error:", err);
    return res.status(500).json({ message: "Failed to poke user" });
  }
});

router.post("/users/:id/follow", authenticate, async (req, res) => {
  try {
    await ensureFollowRequestSchema();
    const targetId = Number(req.params.id);   // person being followed
    const actorId = req.user.id;              // person doing the following

    if (targetId === actorId) {
      return res.status(400).json({ message: "Cannot follow yourself" });
    }
    if (await isUserBlocked(targetId, actorId)) {
      return res.status(403).json({ message: "You have been blocked" });
    }
    const [[targetUser]] = await db.query(
      "SELECT id, is_private FROM vine_users WHERE id = ? LIMIT 1",
      [targetId]
    );
    if (!targetUser) {
      return res.status(404).json({ message: "User not found" });
    }
    const [[alreadyFollowing]] = await db.query(
      "SELECT 1 AS ok FROM vine_follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
      [actorId, targetId]
    );
    if (alreadyFollowing?.ok) {
      return res.json({ success: true, following: true, pending: false });
    }

    if (Number(targetUser.is_private) === 1) {
      await db.query(
        `
        INSERT INTO vine_follow_requests (requester_id, target_id, status, created_at, reviewed_at, reviewed_by)
        VALUES (?, ?, 'pending', NOW(), NULL, NULL)
        ON DUPLICATE KEY UPDATE status = 'pending', created_at = NOW(), reviewed_at = NULL, reviewed_by = NULL
        `,
        [actorId, targetId]
      );
      const muted = await isMutedBy(targetId, actorId);
      if (!muted) {
        await db.query(
          `INSERT INTO vine_notifications (user_id, actor_id, type)
           VALUES (?, ?, 'follow_request')`,
          [targetId, actorId]
        );
        io.to(`user-${targetId}`).emit("notification");
      }
      clearVineReadCache();
      return res.json({ success: true, following: false, pending: true });
    }

    // Insert follow (ignore duplicates)
    const [result] = await db.query(
      "INSERT IGNORE INTO vine_follows (follower_id, following_id) VALUES (?, ?)",
      [actorId, targetId]
    );

    // Only create notification if follow actually happened
    if (result.affectedRows > 0) {
      const muted = await isMutedBy(targetId, actorId);
      if (!muted) {
        await db.query(
          `INSERT INTO vine_notifications (user_id, actor_id, type)
           VALUES (?, ?, 'follow')`,
          [targetId, actorId]
        );

        // 🔥 Real-time push
        io.to(`user-${targetId}`).emit("notification");
      }
    }

    clearVineReadCache();
    res.json({ success: true, following: true, pending: false });

  } catch (err) {
    console.error("FOLLOW ERROR:", err);
    res.status(500).json({ message: "Failed to follow" });
  }
});

// unfollow
router.delete("/users/:id/follow", authenticate, async (req, res) => {
  await ensureFollowRequestSchema();
  await db.query(
    "DELETE FROM vine_follows WHERE follower_id = ? AND following_id = ?",
    [req.user.id, req.params.id]
  );
  await db.query(
    "DELETE FROM vine_follow_requests WHERE requester_id = ? AND target_id = ?",
    [req.user.id, req.params.id]
  );
  clearVineReadCache();
  res.json({ success: true });
});

router.get("/users/me/follow-requests", authenticate, async (req, res) => {
  try {
    await ensureFollowRequestSchema();
    const userId = Number(req.user.id);
    const [rows] = await db.query(
      `
      SELECT
        fr.id,
        fr.requester_id,
        fr.created_at,
        u.username,
        u.display_name,
        u.avatar_url,
        u.is_verified
      FROM vine_follow_requests fr
      JOIN vine_users u ON u.id = fr.requester_id
      WHERE fr.target_id = ?
        AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
      `,
      [userId]
    );
    res.json(rows);
  } catch (err) {
    console.error("Follow requests list error:", err);
    res.status(500).json([]);
  }
});

router.post("/users/follow-requests/:id/respond", authenticate, async (req, res) => {
  try {
    await ensureFollowRequestSchema();
    const requestId = Number(req.params.id);
    const userId = Number(req.user.id);
    const action = String(req.body?.action || "").toLowerCase();
    if (!requestId) return res.status(400).json({ message: "Invalid request id" });
    if (!["accept", "reject"].includes(action)) {
      return res.status(400).json({ message: "Invalid action" });
    }

    const [[requestRow]] = await db.query(
      `
      SELECT id, requester_id, target_id, status
      FROM vine_follow_requests
      WHERE id = ?
      LIMIT 1
      `,
      [requestId]
    );
    if (!requestRow) return res.status(404).json({ message: "Request not found" });
    if (Number(requestRow.target_id) !== userId) {
      return res.status(403).json({ message: "Not allowed" });
    }
    if (String(requestRow.status || "").toLowerCase() !== "pending") {
      return res.status(400).json({ message: "Request already handled" });
    }

    if (action === "accept") {
      await db.query(
        "INSERT IGNORE INTO vine_follows (follower_id, following_id) VALUES (?, ?)",
        [requestRow.requester_id, userId]
      );
      await db.query(
        `
        UPDATE vine_follow_requests
        SET status = 'accepted', reviewed_at = NOW(), reviewed_by = ?
        WHERE id = ?
        `,
        [userId, requestId]
      );
      const muted = await isMutedBy(requestRow.requester_id, userId);
      if (!muted) {
        await db.query(
          `INSERT INTO vine_notifications (user_id, actor_id, type)
           VALUES (?, ?, 'follow_request_accepted')`,
          [requestRow.requester_id, userId]
        );
        io.to(`user-${requestRow.requester_id}`).emit("notification");
      }
      clearVineReadCache();
      return res.json({ success: true, status: "accepted" });
    }

    await db.query(
      `
      UPDATE vine_follow_requests
      SET status = 'rejected', reviewed_at = NOW(), reviewed_by = ?
      WHERE id = ?
      `,
      [userId, requestId]
    );
    clearVineReadCache();
    res.json({ success: true, status: "rejected" });
  } catch (err) {
    console.error("Follow request respond error:", err);
    res.status(500).json({ message: "Failed to respond to request" });
  }
});

// block a user
router.post("/users/:id/block", authenticate, async (req, res) => {
  const blockerId = req.user.id;
  const blockedId = Number(req.params.id);

  if (blockerId === blockedId) {
    return res.status(400).json({ message: "Cannot block yourself" });
  }

  try {
    await db.query(
      "INSERT IGNORE INTO vine_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, NOW())",
      [blockerId, blockedId]
    );
    // remove follow relationships both ways
    await db.query(
      "DELETE FROM vine_follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)",
      [blockerId, blockedId, blockedId, blockerId]
    );
    clearVineReadCache();
    res.json({ success: true });
  } catch (err) {
    console.error("Block error:", err);
    res.status(500).json({ message: "Failed to block user" });
  }
});

// mute a user
router.post("/users/:id/mute", authenticate, async (req, res) => {
  const muterId = req.user.id;
  const mutedId = Number(req.params.id);

  if (muterId === mutedId) {
    return res.status(400).json({ message: "Cannot mute yourself" });
  }

  try {
    await db.query(
      "INSERT IGNORE INTO vine_mutes (muter_id, muted_id, created_at) VALUES (?, ?, NOW())",
      [muterId, mutedId]
    );
    clearVineReadCache();
    res.json({ success: true });
  } catch (err) {
    console.error("Mute error:", err);
    res.status(500).json({ message: "Failed to mute user" });
  }
});

// list muted users for someone else? blocked by design

// unmute a user
router.delete("/users/:id/mute", authenticate, async (req, res) => {
  const muterId = req.user.id;
  const mutedId = Number(req.params.id);

  try {
    await db.query(
      "DELETE FROM vine_mutes WHERE muter_id = ? AND muted_id = ?",
      [muterId, mutedId]
    );
    clearVineReadCache();
    res.json({ success: true });
  } catch (err) {
    console.error("Unmute error:", err);
    res.status(500).json({ message: "Failed to unmute user" });
  }
});

// unblock a user
router.delete("/users/:id/block", authenticate, async (req, res) => {
  const blockerId = req.user.id;
  const blockedId = Number(req.params.id);

  try {
    await db.query(
      "DELETE FROM vine_blocks WHERE blocker_id = ? AND blocked_id = ?",
      [blockerId, blockedId]
    );
    clearVineReadCache();
    res.json({ success: true });
  } catch (err) {
    console.error("Unblock error:", err);
    res.status(500).json({ message: "Failed to unblock user" });
  }
});
// Get followers of a user
router.get("/users/:username/followers", authOptional, async (req, res) => {
  try {
    await ensureVinePerformanceSchema();
    const { username } = req.params;
    const viewerId = req.user?.id || null;
    const cacheKey = buildVineCacheKey("followers", username.toLowerCase(), viewerId || 0);

    const [[user]] = await db.query(
      "SELECT id FROM vine_users WHERE username = ?",
      [username]
    );
    if (!user) return res.status(404).json({ message: "Not found" });

    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.followers, async () => {
      const [results] = await db.query(`
        SELECT 
          u.id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.bio,
          ${
            viewerId
              ? `(SELECT COUNT(*) > 0 FROM vine_follows 
                  WHERE follower_id = ${viewerId} AND following_id = u.id)`
              : "0"
          } AS is_following,
          ${
            viewerId
              ? `(SELECT COUNT(*) > 0 FROM vine_follow_requests fr
                  WHERE fr.requester_id = ${viewerId}
                    AND fr.target_id = u.id
                    AND fr.status = 'pending')`
              : "0"
          } AS is_follow_requested
        FROM vine_follows f
        JOIN vine_users u ON f.follower_id = u.id
        WHERE f.following_id = ?
          ${
            viewerId
              ? `AND NOT EXISTS (
                  SELECT 1 FROM vine_blocks b
                  WHERE (b.blocker_id = u.id AND b.blocked_id = ${viewerId})
                     OR (b.blocker_id = ${viewerId} AND b.blocked_id = u.id)
                )`
              : ""
          }
      `, [user.id]);
      return results;
    });

    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: "Failed to load followers" });
  }
});
// Get users someone is following
router.get("/users/:username/following", authOptional, async (req, res) => {
  try {
    await ensureVinePerformanceSchema();
    const { username } = req.params;
    const viewerId = req.user?.id || null;
    const cacheKey = buildVineCacheKey("following", username.toLowerCase(), viewerId || 0);

    const [[user]] = await db.query(
      "SELECT id FROM vine_users WHERE username = ?",
      [username]
    );
    if (!user) return res.status(404).json({ message: "Not found" });

    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.following, async () => {
      const [results] = await db.query(`
        SELECT 
          u.id,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.bio,
          ${
            viewerId
              ? `(SELECT COUNT(*) > 0 FROM vine_follows 
                  WHERE follower_id = ${viewerId} AND following_id = u.id)`
              : "0"
          } AS is_following,
          ${
            viewerId
              ? `(SELECT COUNT(*) > 0 FROM vine_follow_requests fr
                  WHERE fr.requester_id = ${viewerId}
                    AND fr.target_id = u.id
                    AND fr.status = 'pending')`
              : "0"
          } AS is_follow_requested
        FROM vine_follows f
        JOIN vine_users u ON f.following_id = u.id
        WHERE f.follower_id = ?
          ${
            viewerId
              ? `AND NOT EXISTS (
                  SELECT 1 FROM vine_blocks b
                  WHERE (b.blocker_id = u.id AND b.blocked_id = ${viewerId})
                     OR (b.blocker_id = ${viewerId} AND b.blocked_id = u.id)
                )`
              : ""
          }
      `, [user.id]);
      return results;
    });

    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: "Failed to load following" });
  }
});

let vineAnalyticsRouter = null;
router.use((req, res, next) => {
  if (!vineAnalyticsRouter) {
    vineAnalyticsRouter = createVineAnalyticsRouter({
      db,
      authenticate,
      isModeratorAccount,
      ensureLifecycleAnalyticsSchema,
      ensureVinePostSourceSchema,
      getDbName,
      hasTable,
      hasColumn,
      analyticsDaySql,
      analyticsTodaySql,
      analyticsSessionDurationSql,
      buildAnalyticsUnionSql,
      ANALYTICS_ACTIVITY_SOURCES,
      ANALYTICS_ENGAGEMENT_SOURCES,
      VINE_ANALYTICS_TIMEZONE,
      calculatePct,
      getGuardianAnalyticsRange,
      buildGuardianActivitySnapshot,
      runVinePerfRoute,
      getGuardianPerfSnapshot,
      vinePerfLogsEnabled: VINE_PERF_LOGS_ENABLED,
      vinePerfConsoleLogsEnabled: VINE_PERF_CONSOLE_LOGS_ENABLED,
      vineSlowRouteMs: VINE_SLOW_ROUTE_MS,
      vineSlowQueryMs: VINE_SLOW_QUERY_MS,
    });
  }
  return vineAnalyticsRouter(req, res, next);
});

// Report content (post/comment) to Guardian
router.post("/reports", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    const reporterId = Number(req.user.id);
    const { post_id, comment_id, reason } = req.body || {};
    let postId = post_id ? Number(post_id) : null;
    const commentId = comment_id ? Number(comment_id) : null;
    const cleanReason = String(reason || "").trim().slice(0, 500);

    if (!postId && !commentId) {
      return res.status(400).json({ message: "post_id or comment_id is required" });
    }
    if (!cleanReason) {
      return res.status(400).json({ message: "Reason is required" });
    }

    let reportedUserId = null;
    if (commentId) {
      const [[comment]] = await db.query(
        "SELECT id, user_id, post_id FROM vine_comments WHERE id = ?",
        [commentId]
      );
      if (!comment) return res.status(404).json({ message: "Comment not found" });
      if (!postId && comment.post_id) {
        postId = Number(comment.post_id);
      }
      reportedUserId = Number(comment.user_id);
    } else if (postId) {
      const [[post]] = await db.query(
        "SELECT id, user_id FROM vine_posts WHERE id = ?",
        [postId]
      );
      if (!post) return res.status(404).json({ message: "Post not found" });
      reportedUserId = Number(post.user_id);
    }

    const [insertResult] = await db.query(
      `
      INSERT INTO vine_reports
      (reporter_id, reported_user_id, post_id, comment_id, reason, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'open', NOW())
      `,
      [reporterId, reportedUserId, postId, commentId, cleanReason]
    );

    await notifyGuardians({
      actorId: reporterId,
      type: commentId ? "report_comment" : "report_post",
      postId,
      commentId,
      meta: { report_id: insertResult.insertId, reason: cleanReason, reported_user_id: reportedUserId },
    });

    res.json({ success: true, report_id: insertResult.insertId });
  } catch (err) {
    console.error("Create report error:", err);
    res.status(500).json({ message: "Failed to submit report", details: String(err?.message || "") });
  }
});

// Guardian moderation queue
router.get("/moderation/reports", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }

    const [rows] = await db.query(
      `
      SELECT
        r.id,
        r.reporter_id,
        r.reported_user_id,
        r.post_id,
        r.comment_id,
        r.reason,
        r.status,
        r.created_at,
        ru.username AS reporter_username,
        ru.display_name AS reporter_display_name,
        tu.username AS reported_username,
        tu.display_name AS reported_display_name
      FROM vine_reports r
      JOIN vine_users ru ON ru.id = r.reporter_id
      LEFT JOIN vine_users tu ON tu.id = r.reported_user_id
      WHERE r.status = 'open'
      ORDER BY r.created_at DESC
      LIMIT 300
      `
    );
    res.json(rows);
  } catch (err) {
    console.error("Load reports error:", err);
    res.status(500).json({ message: "Failed to load reports" });
  }
});

router.get("/moderation/appeals", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }

    const [rows] = await db.query(
      `
      SELECT
        a.id,
        a.user_id,
        a.message,
        a.status,
        a.created_at,
        u.username,
        u.display_name
      FROM vine_appeals a
      JOIN vine_users u ON u.id = a.user_id
      WHERE a.status = 'open'
      ORDER BY a.created_at DESC
      LIMIT 300
      `
    );
    res.json(rows);
  } catch (err) {
    console.error("Load appeals error:", err);
    res.status(500).json({ message: "Failed to load appeals" });
  }
});

router.post("/moderation/reports/:id/resolve", authenticate, async (req, res) => {
  try {
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }
    const reportId = Number(req.params.id);
    const { status = "resolved" } = req.body || {};
    const nextStatus = ["resolved", "dismissed"].includes(String(status))
      ? String(status)
      : "resolved";
    await db.query(
      "UPDATE vine_reports SET status = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
      [nextStatus, req.user.id, reportId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Resolve report error:", err);
    res.status(500).json({ message: "Failed to resolve report" });
  }
});

router.post("/moderation/appeals/:id/resolve", authenticate, async (req, res) => {
  try {
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }
    const appealId = Number(req.params.id);
    const { status = "resolved" } = req.body || {};
    const nextStatus = ["resolved", "dismissed"].includes(String(status))
      ? String(status)
      : "resolved";
    await db.query(
      "UPDATE vine_appeals SET status = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
      [nextStatus, req.user.id, appealId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Resolve appeal error:", err);
    res.status(500).json({ message: "Failed to resolve appeal" });
  }
});

router.post("/moderation/suspend", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }
    const { user_id, duration = "day", reason = "", report_id = null } = req.body || {};
    const targetUserId = Number(user_id);
    if (!targetUserId) return res.status(400).json({ message: "user_id is required" });

    const durationSql = {
      day: "DATE_ADD(NOW(), INTERVAL 1 DAY)",
      week: "DATE_ADD(NOW(), INTERVAL 1 WEEK)",
      month: "DATE_ADD(NOW(), INTERVAL 1 MONTH)",
      "three_months": "DATE_ADD(NOW(), INTERVAL 3 MONTH)",
      indefinite: "NULL",
    };
    const durationLabels = {
      day: "1 day",
      week: "1 week",
      month: "1 month",
      "three_months": "3 months",
      indefinite: "indefinite",
    };
    const normalizedDuration = Object.prototype.hasOwnProperty.call(durationSql, duration)
      ? duration
      : "day";

    const endsExpr = durationSql[normalizedDuration];
    await db.query(
      "UPDATE vine_user_suspensions SET is_active = 0 WHERE user_id = ? AND is_active = 1",
      [targetUserId]
    );

    if (endsExpr === "NULL") {
      await db.query(
        `
        INSERT INTO vine_user_suspensions
        (user_id, scope, reason, starts_at, ends_at, is_active, created_by, created_at)
        VALUES (?, 'all', ?, NOW(), NULL, 1, ?, NOW())
        `,
        [targetUserId, String(reason || "").slice(0, 500), req.user.id]
      );
    } else {
      await db.query(
        `
        INSERT INTO vine_user_suspensions
        (user_id, scope, reason, starts_at, ends_at, is_active, created_by, created_at)
        VALUES (?, 'all', ?, NOW(), ${endsExpr}, 1, ?, NOW())
        `,
        [targetUserId, String(reason || "").slice(0, 500), req.user.id]
      );
    }

    if (report_id) {
      await db.query(
        "UPDATE vine_reports SET status = 'resolved', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
        [req.user.id, Number(report_id)]
      );
    }

    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
      VALUES (?, ?, 'account_suspended', NULL, NULL)
      `,
      [targetUserId, req.user.id]
    );
    io.to(`user-${targetUserId}`).emit("notification");
    clearVineReadCache(
      "profile-header",
      "profile-posts",
      "profile-likes",
      "profile-photos",
      "profile-bookmarks"
    );

    const [[targetUser]] = await db.query(
      "SELECT email, username FROM vine_users WHERE id = ? LIMIT 1",
      [targetUserId]
    );
    if (targetUser?.email) {
      sendVineSuspensionEmail(
        targetUser.email,
        targetUser.username,
        durationLabels[normalizedDuration] || normalizedDuration,
        String(reason || "")
      ).catch((err) => {
        console.warn("Suspension email failed:", err.message);
      });
    }

    const suspension = await getActiveInteractionSuspension(targetUserId);
    res.json({ success: true, suspension });
  } catch (err) {
    console.error("Suspend user error:", err);
    res.status(500).json({ message: "Failed to suspend user" });
  }
});

router.post("/moderation/warn", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }

    const {
      user_id,
      report_id = null,
      reason = "",
      post_id = null,
      comment_id = null,
    } = req.body || {};
    const targetUserId = Number(user_id);
    if (!targetUserId) return res.status(400).json({ message: "user_id is required" });

    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
      VALUES (?, ?, 'guardian_warning', ?, ?)
      `,
      [targetUserId, req.user.id, post_id ? Number(post_id) : null, comment_id ? Number(comment_id) : null]
    );
    io.to(`user-${targetUserId}`).emit("notification");

    if (report_id) {
      await db.query(
        "UPDATE vine_reports SET status = 'resolved', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
        [req.user.id, Number(report_id)]
      );
    }

    const [[targetUser]] = await db.query(
      "SELECT email, username FROM vine_users WHERE id = ? LIMIT 1",
      [targetUserId]
    );
    if (targetUser?.email) {
      sendVineWarningEmail(targetUser.email, targetUser.username, String(reason || "")).catch((err) => {
        console.warn("Warning email failed:", err.message);
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error("Warn user error:", err);
    res.status(500).json({ message: "Failed to warn user", details: String(err?.message || "") });
  }
});

router.post("/moderation/unsuspend", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    if (!isModeratorAccount(req.user)) {
      return res.status(403).json({ message: "Moderator access required" });
    }

    const { user_id, appeal_id = null, reason = "Appeal approved by Guardian" } = req.body || {};
    const targetUserId = Number(user_id);
    if (!targetUserId) return res.status(400).json({ message: "user_id is required" });

    await db.query(
      `
      UPDATE vine_user_suspensions
      SET is_active = 0, ends_at = NOW()
      WHERE user_id = ? AND is_active = 1
      `,
      [targetUserId]
    );

    if (appeal_id) {
      await db.query(
        "UPDATE vine_appeals SET status = 'resolved', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
        [req.user.id, Number(appeal_id)]
      );
    }

    await db.query(
      `
      INSERT INTO vine_notifications (user_id, actor_id, type, post_id, comment_id)
      VALUES (?, ?, 'account_unsuspended', NULL, NULL)
      `,
      [targetUserId, req.user.id]
    );
    io.to(`user-${targetUserId}`).emit("notification");
    clearVineReadCache(
      "profile-header",
      "profile-posts",
      "profile-likes",
      "profile-photos",
      "profile-bookmarks"
    );

    const [[targetUser]] = await db.query(
      "SELECT email, username FROM vine_users WHERE id = ? LIMIT 1",
      [targetUserId]
    );
    if (targetUser?.email) {
      sendVineUnsuspensionEmail(targetUser.email, targetUser.username).catch((err) => {
        console.warn("Unsuspension email failed:", err.message);
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error("Unsuspend user error:", err);
    res.status(500).json({ message: "Failed to unsuspend user", details: String(err?.message || "") });
  }
});

router.get("/users/me/restrictions", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    const suspension = await getActiveInteractionSuspension(req.user.id);
    res.json({ suspended: Boolean(suspension), suspension: suspension || null });
  } catch (err) {
    console.error("Restrictions lookup error:", err);
    res.status(500).json({ suspended: false });
  }
});

router.post("/moderation/appeals", authenticate, async (req, res) => {
  try {
    await ensureModerationSchema();
    const appellantId = Number(req.user.id);
    const { message } = req.body || {};
    const cleanMessage = String(message || "").trim().slice(0, 1000);
    if (!cleanMessage) {
      return res.status(400).json({ message: "Appeal message is required" });
    }

    const [insertResult] = await db.query(
      `
      INSERT INTO vine_appeals (user_id, message, status, created_at)
      VALUES (?, ?, 'open', NOW())
      `,
      [appellantId, cleanMessage]
    );

    await notifyGuardians({
      actorId: appellantId,
      type: "appeal",
      meta: { appeal_id: insertResult.insertId },
    });

    res.json({ success: true, appeal_id: insertResult.insertId });
  } catch (err) {
    console.error("Submit appeal error:", err);
    res.status(500).json({ message: "Failed to submit appeal", details: String(err?.message || "") });
  }
});

let vineNotificationRouter = null;
router.use((req, res, next) => {
  if (!vineNotificationRouter) {
    vineNotificationRouter = createVineNotificationRouter({
      db,
      authenticate,
      cleanupExpiredReadNotifications,
      ensureVinePerformanceSchema,
      getDbName,
      hasColumn,
      io,
      runVinePerfRoute,
      timedVineQuery,
      clearVineReadCache,
      readNotificationRetentionDays: VINE_READ_NOTIFICATION_RETENTION_DAYS,
    });
  }
  return vineNotificationRouter(req, res, next);
});

// Update banner position
router.post("/users/banner-position", requireVineAuth, async (req, res) => {
  const userId = req.user.id;
  const { offsetY } = req.body;

  await db.query(
    "UPDATE vine_users SET banner_offset_y = ? WHERE id = ?",
    [offsetY, userId]
  );

  clearVineReadCache();
  res.json({ success: true });
});
// ❤️ GET liked posts by a user (Profile Likes tab)
router.get("/users/:username/likes", authOptional, async (req, res) => {
  const { username } = req.params;
  const viewerId = req.user?.id || null;

  try {
    await ensureVinePerformanceSchema();
    // 1️⃣ Resolve user ID from username
    const [[user]] = await db.query(
      "SELECT id, is_private FROM vine_users WHERE username = ?",
      [username]
    );

    if (!user) {
      return res.status(200).json([]);
    }

    if (await getActiveInteractionSuspension(user.id)) {
      return res.status(200).json([]);
    }

    if (await isUserBlocked(user.id, viewerId)) {
      return res.status(200).json([]);
    }

    if (user.is_private && Number(user.id) !== Number(viewerId || 0)) {
      const [follow] = await db.query(
        "SELECT 1 FROM vine_follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
        [viewerId, user.id]
      );
      if (!follow.length) return res.status(200).json([]);
    }

    // 2️⃣ Fetch liked posts (feed-compatible)
    const cacheKey = buildVineCacheKey(
      "profile-likes",
      username.toLowerCase(),
      Number(viewerId || 0)
    );
    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.profileLikes, async () => {
      const [baseRows] = await db.query(
        `
        SELECT DISTINCT
          p.id,
          CONCAT('post-', p.id) AS feed_id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          l.created_at AS sort_time,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.hide_like_counts,
          NULL AS reviner_username,
          0 AS revined_by
        FROM vine_likes l
        JOIN vine_posts p ON l.post_id = p.id
        JOIN vine_users u ON p.user_id = u.id
        WHERE l.user_id = ?
        ORDER BY sort_time DESC, p.id DESC
        `,
        [user.id]
      );
      return enrichVinePostRows(baseRows, viewerId);
    });

    // 3️⃣ Return feed-ready rows
    res.status(200).json(rows);
  } catch (err) {
    console.error("Fetch liked posts error:", err);
    res.status(500).json([]);
  }
});
// 📸 GET photo posts by a user (Profile Photos tab)
router.get("/users/:username/photos", authOptional, async (req, res) => {
  const { username } = req.params;
  const viewerId = req.user?.id || null;

  try {
    await ensureVinePerformanceSchema();
    await ensurePostTagSchema();
    // 1️⃣ Resolve user
    const [[user]] = await db.query(
      "SELECT id, is_private FROM vine_users WHERE username = ?",
      [username]
    );

    if (!user) {
      return res.status(200).json([]);
    }

    if (await getActiveInteractionSuspension(user.id)) {
      return res.status(200).json([]);
    }

    if (await isUserBlocked(user.id, viewerId)) {
      return res.status(200).json([]);
    }

    if (user.is_private && Number(user.id) !== Number(viewerId || 0)) {
      const [follow] = await db.query(
        "SELECT 1 FROM vine_follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
        [viewerId, user.id]
      );
      if (!follow.length) return res.status(200).json([]);
    }

    // 2️⃣ Fetch posts with images only
    const cacheKey = buildVineCacheKey(
      "profile-photos",
      username.toLowerCase(),
      Number(viewerId || 0)
    );
    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.profilePhotos, async () => {
      const [baseRows] = await db.query(
        `
        (
          SELECT
            p.id,
            CONCAT('post-', p.id) AS feed_id,
            p.user_id,
            p.community_id,
            p.topic_tag,
            p.content,
            p.image_url,
            p.link_preview,
            p.post_source_label,
            p.created_at,
            p.created_at AS sort_time,
            u.username,
            u.display_name,
            u.avatar_url,
            u.is_verified,
            u.badge_type,
            u.hide_like_counts,
            NULL AS reviner_username,
            0 AS revined_by
          FROM vine_posts p
          JOIN vine_users u ON p.user_id = u.id
          WHERE p.user_id = ?
            AND p.image_url IS NOT NULL
        )
        UNION ALL
        (
          SELECT
            p.id,
            CONCAT('tagged-photo-', p.id, '-', pt.tagged_user_id) AS feed_id,
            p.user_id,
            p.community_id,
            p.topic_tag,
            p.content,
            p.image_url,
            p.link_preview,
            p.post_source_label,
            p.created_at,
            p.created_at AS sort_time,
            u.username,
            u.display_name,
            u.avatar_url,
            u.is_verified,
            u.badge_type,
            u.hide_like_counts,
            NULL AS reviner_username,
            0 AS revined_by
          FROM vine_post_tags pt
          JOIN vine_posts p ON pt.post_id = p.id
          JOIN vine_users u ON p.user_id = u.id
          WHERE pt.tagged_user_id = ?
            AND p.user_id <> ?
            AND p.image_url IS NOT NULL
        )
        ORDER BY sort_time DESC, feed_id DESC
        `,
        [user.id, user.id, user.id]
      );
      const enrichedRows = await enrichVinePostRows(baseRows, viewerId);
      return enrichedRows.map((row) => ({
        ...row,
        like_count: Number(row.likes || 0),
        comment_count: Number(row.comments || 0),
      }));
    });

    res.status(200).json(rows);
  } catch (err) {
    console.error("Fetch photo posts error:", err);
    res.status(500).json([]);
  }
});

// 🔖 Saved posts (bookmarks) — only for self
router.get("/users/:username/bookmarks", authOptional, async (req, res) => {
  try {
    await ensureVinePerformanceSchema();
    const { username } = req.params;
    const viewerId = req.user?.id || null;

    const [[user]] = await db.query(
      "SELECT id FROM vine_users WHERE username = ?",
      [username]
    );

    if (!user || !viewerId || Number(user.id) !== Number(viewerId)) {
      return res.json([]);
    }

    const cacheKey = buildVineCacheKey("profile-bookmarks", viewerId);
    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.profileBookmarks, async () => {
      const [baseRows] = await db.query(
        `
        SELECT 
          p.id,
          CONCAT('post-', p.id) AS feed_id,
          p.user_id,
          p.community_id,
          p.topic_tag,
          p.content,
          p.image_url,
          p.link_preview,
          p.post_source_label,
          p.created_at,
          p.created_at AS sort_time,
          u.username,
          u.display_name,
          u.avatar_url,
          u.is_verified,
          u.badge_type,
          u.hide_like_counts,
          NULL AS reviner_username,
          0 AS revined_by
        FROM vine_bookmarks b
        JOIN vine_posts p ON b.post_id = p.id
        JOIN vine_users u ON p.user_id = u.id
        WHERE b.user_id = ?
        ORDER BY b.created_at DESC, b.post_id DESC
        `,
        [viewerId]
      );
      const enrichedRows = await enrichVinePostRows(baseRows, viewerId);
      return enrichedRows.map((row) => ({ ...row, user_bookmarked: 1 }));
    });

    res.json(rows);
  } catch (err) {
    console.error("Fetch bookmarks error:", err);
    res.status(500).json([]);
  }
});

// 🔇 List muted users for current user
router.get("/users/me/mutes", authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    await ensureVinePerformanceSchema();
    const cacheKey = buildVineCacheKey("muted-users", Number(userId));
    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.mutedUsers, async () => {
      const [muteRows] = await db.query(
        `
        SELECT u.id, u.username, u.display_name, u.avatar_url, u.is_verified
        FROM vine_mutes m
        JOIN vine_users u ON u.id = m.muted_id
        WHERE m.muter_id = ?
        ORDER BY m.created_at DESC
        `,
        [userId]
      );
      return muteRows;
    });
    res.json(rows);
  } catch (err) {
    console.error("Muted list error:", err);
    res.status(500).json([]);
  }
});

// ⛔ List blocked users for current user
router.get("/users/me/blocks", authenticate, async (req, res) => {
  try {
    const userId = req.user.id;
    await ensureVinePerformanceSchema();
    const cacheKey = buildVineCacheKey("blocked-users", Number(userId));
    const rows = await readThroughVineCache(cacheKey, VINE_CACHE_TTLS.blockedUsers, async () => {
      const [blockRows] = await db.query(
        `
        SELECT u.id, u.username, u.display_name, u.avatar_url, u.is_verified
        FROM vine_blocks b
        JOIN vine_users u ON u.id = b.blocked_id
        WHERE b.blocker_id = ?
        ORDER BY b.created_at DESC
        `,
        [userId]
      );
      return blockRows;
    });
    res.json(rows);
  } catch (err) {
    console.error("Blocked list error:", err);
    res.status(500).json([]);
  }
});
// 🗑️ Delete comment or reply (author, post owner, or moderator)
router.delete("/comments/:id", requireVineAuth, async (req, res) => {
  try {
    const commentId = req.params.id;
    const userId = req.user.id;

    const [[comment]] = await db.query(
      `
      SELECT c.user_id, p.user_id AS post_owner_id
      FROM vine_comments c
      JOIN vine_posts p ON p.id = c.post_id
      WHERE c.id = ?
      `,
      [commentId]
    );

    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }

    const isModerator = isModeratorAccount(req.user);
    const canDelete =
      Number(comment.user_id) === Number(userId) ||
      Number(comment.post_owner_id) === Number(userId) ||
      isModerator;

    if (!canDelete) {
      return res.status(403).json({ message: "Not allowed" });
    }

    // delete replies first (safe for threaded)
    await db.query(
      "DELETE FROM vine_comments WHERE parent_comment_id = ?",
      [commentId]
    );

    await db.query(
      "DELETE FROM vine_comments WHERE id = ?",
      [commentId]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Delete comment failed:", err);
    res.status(500).json({ message: "Delete failed" });
  }
});
// Toggle pin / unpin
router.post("/posts/:id/pin", requireVineAuth, async (req, res) => {
  const postId = req.params.id;
  const userId = req.user.id;

  // Check current state
  const [[post]] = await db.query(
    "SELECT is_pinned FROM vine_posts WHERE id = ? AND user_id = ?",
    [postId, userId]
  );

  if (!post) {
    return res.status(404).json({ message: "Post not found" });
  }

  if (post.is_pinned === 1) {
    // 🔓 UNPIN (allow empty profile)
    await db.query(
      "UPDATE vine_posts SET is_pinned = 0 WHERE id = ? AND user_id = ?",
      [postId, userId]
    );

    return res.json({ is_pinned: 0 });
  }

  // 📌 PIN (clear others first)
  await db.query(
    "UPDATE vine_posts SET is_pinned = 0 WHERE user_id = ?",
    [userId]
  );

  await db.query(
    "UPDATE vine_posts SET is_pinned = 1 WHERE id = ? AND user_id = ?",
    [postId, userId]
  );

  res.json({ is_pinned: 1 });
});

  export default router;
