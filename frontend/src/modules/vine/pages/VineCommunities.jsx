import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { socket } from "../../../socket";
import VineEClass from "../components/VineEClass";
import CommunityQuests from "../components/CommunityQuests";
import AssignmentCommandCenter from "../components/AssignmentCommandCenter";
import AssignmentGradeHistory from "../components/AssignmentGradeHistory";
import AssignmentGradebookExport from "../components/AssignmentGradebookExport";
import AssignmentSubmissionNavigator from "../components/AssignmentSubmissionNavigator";
import VineVerificationBadge from "../components/VineVerificationBadge";
import VinePostCard from "./VinePostCard";
import "./VineCommunities.css";
import { loadPdfTools } from "../../../utils/loadPdfTools";
import { touchVineActivity } from "../utils/vineAuth";
import { createClientRequestId } from "../../../utils/requestId";
import { getCurrentVinePostSource } from "../utils/postSource";
import { useSiteVisuals } from "../../../utils/siteVisuals";
import {
  buildLibraryFolderUploadEntries,
  getLibraryFolderBreadcrumbs,
  getLibraryFolderPaths,
  getLibraryFolderView,
  getLibraryItemFolderPath,
} from "../utils/libraryFolders";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const POST_MAX_LENGTH = 5000;
const LIBRARY_DOCUMENT_ACCEPT = [
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
].join(",");
const LIBRARY_DOCUMENT_TYPES = {
  pdf: { extension: "pdf", label: "PDF", tone: "pdf", action: "Open PDF" },
  doc: { extension: "doc", label: "DOC", tone: "word", action: "Download" },
  docx: { extension: "docx", label: "DOCX", tone: "word", action: "Download" },
  xls: { extension: "xls", label: "XLS", tone: "sheet", action: "Download" },
  xlsx: { extension: "xlsx", label: "XLSX", tone: "sheet", action: "Download" },
};
const LIBRARY_DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;
const LIBRARY_FOLDER_MAX_FILES = 100;
const LIBRARY_FOLDER_MAX_BYTES = 200 * 1024 * 1024;
const LIBRARY_SUPPORT_ACCEPT = [
  ".zip",
  ".7z",
  ".rar",
  "application/zip",
  "application/x-zip-compressed",
  "application/x-7z-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
].join(",");
const LIBRARY_SUPPORT_TYPES = {
  zip: { extension: "zip", label: "ZIP", tone: "zip" },
  "7z": { extension: "7z", label: "7Z", tone: "seven" },
  rar: { extension: "rar", label: "RAR", tone: "rar" },
};
const LIBRARY_SUPPORT_MAX_BYTES = 200 * 1024 * 1024;
const COMMUNITY_MEMORY_WALL_TAG = "memorywall";
const MEMORY_WALL_MAX_FILES = 30;
const MEMORY_WALL_PROMPTS = ["Holiday check-in", "Photo drop", "Term memory"];
const MEMBER_LOCKED_COMMUNITY_TABS = new Set([
  "announcements",
  "memorywall",
  "attendance",
  "eclass",
  "members",
  "assignments",
  "quests",
  "library",
  "about",
]);
const MEMBER_LOCKED_TAB_LABELS = {
  announcements: "Community Pulse",
  memorywall: "Memory Wall",
  attendance: "Attendance",
  eclass: "Vine eClass",
  members: "Members",
  assignments: "Assignments",
  quests: "Community Quests",
  library: "Library",
  about: "About",
};
const LEARNING_BADGE_ORDER = {
  "🎯 Perfect Score": 0,
  "🏅 High Achiever": 1,
  "🔥 On-Time Streak": 2,
  "📚 Consistent Learner": 3,
};

const sortLearningBadges = (badges) =>
  [...(Array.isArray(badges) ? badges : [])].sort((a, b) => {
    const aRank = LEARNING_BADGE_ORDER[a] ?? 99;
    const bRank = LEARNING_BADGE_ORDER[b] ?? 99;
    if (aRank !== bRank) return aRank - bRank;
    return String(a).localeCompare(String(b));
  });

const getLearningBadgeTone = (badge) => {
  const normalized = String(badge || "").toLowerCase();
  if (normalized.includes("perfect")) return "perfect";
  if (normalized.includes("high achiever")) return "achiever";
  if (normalized.includes("streak")) return "streak";
  if (normalized.includes("consistent")) return "consistent";
  return "standard";
};

const sortCommunityAssignments = (rows) =>
  [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
    const bCreated = new Date(b?.created_at || 0).getTime();
    const aCreated = new Date(a?.created_at || 0).getTime();
    const safeBCreated = Number.isNaN(bCreated) ? 0 : bCreated;
    const safeACreated = Number.isNaN(aCreated) ? 0 : aCreated;
    if (safeBCreated !== safeACreated) return safeBCreated - safeACreated;
    return Number(b?.id || 0) - Number(a?.id || 0);
  });

const parseAnswers = (value) => {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const padDateInputPart = (value) => String(value).padStart(2, "0");

const getTodayDateInputValue = () => {
  const now = new Date();
  return `${now.getFullYear()}-${padDateInputPart(now.getMonth() + 1)}-${padDateInputPart(now.getDate())}`;
};

const formatAttendanceSessionDate = (dateInput) => {
  if (!dateInput) return "Today";
  const parsed = new Date(`${dateInput}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return "Today";
  return parsed.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
};

const buildDateTimeFromToday = (dateInput, timeInput) => {
  if (!dateInput || !timeInput) return "";
  const [year, month, day] = String(dateInput).split("-").map(Number);
  const [hour, minute] = String(timeInput).split(":").map(Number);
  const localDate = new Date(year, month - 1, day, hour, minute || 0, 0, 0);
  return Number.isNaN(localDate.getTime()) ? "" : localDate.toISOString();
};

const buildDateTimeFromLocalInput = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const [datePart, timePart = ""] = raw.split("T");
  const [year, month, day] = String(datePart || "").split("-").map(Number);
  const [hour, minute] = String(timePart || "").split(":").map(Number);
  const localDate = new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
  return Number.isNaN(localDate.getTime()) ? "" : localDate.toISOString();
};

const formatAttendanceSessionDay = (value) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Upcoming session";
  return parsed.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
};

const formatAttendanceSessionTimeRange = (startsAt, endsAt) => {
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) return "";
  const timeFormat = { hour: "numeric", minute: "2-digit" };
  const startLabel = start.toLocaleTimeString([], timeFormat);
  const end = endsAt ? new Date(endsAt) : null;
  if (!end || Number.isNaN(end.getTime())) {
    return startLabel;
  }
  return `${startLabel} - ${end.toLocaleTimeString([], timeFormat)}`;
};

const getAttendanceSessionStatus = (startsAt, endsAt, nowMs = Date.now()) => {
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) {
    return { label: "Upcoming", tone: "upcoming" };
  }
  const now = new Date(nowMs);
  const end = endsAt ? new Date(endsAt) : null;
  const endMs = end && !Number.isNaN(end.getTime()) ? end.getTime() : null;
  const startMs = start.getTime();
  const isSameDayAsToday =
    start.getFullYear() === now.getFullYear() &&
    start.getMonth() === now.getMonth() &&
    start.getDate() === now.getDate();

  if (endMs !== null && endMs <= nowMs) {
    return { label: "Closed", tone: "closed" };
  }

  if (isSameDayAsToday && startMs <= nowMs && (endMs === null || endMs > nowMs)) {
    return { label: "Live today", tone: "live" };
  }

  return { label: "Upcoming", tone: "upcoming" };
};

const getCommunityJoinPolicyMeta = (community) => {
  const policy = String(community?.join_policy || "open").toLowerCase();
  if (policy === "approval") {
    return { label: "Approval required", tone: "approval" };
  }
  if (policy === "closed") {
    return { label: "Invite only", tone: "closed" };
  }
  return { label: "Open join", tone: "open" };
};

const getCommunityJoinActionLabel = (community) => {
  if (Number(community?.is_member) === 1) return "Joined";
  if (String(community?.join_request_status || "") === "pending") return "Request sent";
  const policy = String(community?.join_policy || "open").toLowerCase();
  if (policy === "approval") return "Request access";
  if (policy === "closed") return "Invite only";
  return "Join now";
};

const getCommunityVisibilityMeta = (community) =>
  Number(community?.is_private) === 1
    ? { label: "Private circle", tone: "private" }
    : { label: "Public space", tone: "public" };

const getCommunityMembershipMeta = (community) => {
  const role = String(community?.viewer_role || "").toLowerCase();
  if (role === "owner") return { label: "You lead this", tone: "owner" };
  if (role === "moderator") return { label: "You moderate", tone: "moderator" };
  return { label: "You are in", tone: "member" };
};

const getCommunityTeaser = (community) => {
  const description = String(community?.description || "").replace(/\s+/g, " ").trim();
  if (description) return description;
  const policy = String(community?.join_policy || "open").toLowerCase();
  if (policy === "approval") return "A close-knit circle where new members join through quick approval.";
  if (policy === "closed") return "A private circle curated for invited members and special access.";
  return "Step in, meet the circle, and discover what this community is growing around.";
};

const toCommunityMediaUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.startsWith("http") || raw.startsWith("blob:") || raw.startsWith("data:")) return raw;
  return `${API}${raw}`;
};

const getLibraryDocumentMeta = (source, fallbackToPdf = true) => {
  const name = String(
    source?.file_name || source?.name || source?.file_url || source?.pdf_url || ""
  )
    .split(/[?#]/)[0]
    .toLowerCase();
  const extension = name.match(/\.([a-z0-9]+)$/)?.[1] || "";
  if (LIBRARY_DOCUMENT_TYPES[extension]) return LIBRARY_DOCUMENT_TYPES[extension];

  const mime = String(source?.file_mime || source?.type || "").toLowerCase();
  if (mime === "application/pdf") return LIBRARY_DOCUMENT_TYPES.pdf;
  if (mime === "application/msword") return LIBRARY_DOCUMENT_TYPES.doc;
  if (mime.includes("wordprocessingml")) return LIBRARY_DOCUMENT_TYPES.docx;
  if (mime === "application/vnd.ms-excel") return LIBRARY_DOCUMENT_TYPES.xls;
  if (mime.includes("spreadsheetml")) return LIBRARY_DOCUMENT_TYPES.xlsx;
  return fallbackToPdf ? LIBRARY_DOCUMENT_TYPES.pdf : null;
};

const getLibrarySupportMeta = (source) => {
  const name = String(source?.file_name || source?.name || source?.file_url || "")
    .split(/[?#]/)[0]
    .toLowerCase();
  const extension = name.match(/\.([a-z0-9]+)$/)?.[1] || "";
  return LIBRARY_SUPPORT_TYPES[extension] || null;
};

const formatLibraryFileSize = (value) => {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return "Compressed folder";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
};

const openLibraryDocument = (item) => {
  const rawUrl = String(item?.file_url || item?.pdf_url || "").trim();
  if (!rawUrl) return;
  const url = toCommunityMediaUrl(rawUrl);
  const documentMeta = getLibraryDocumentMeta(item);
  if (documentMeta.extension === "pdf") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  const link = document.createElement("a");
  link.href = url;
  link.download = String(
    item?.file_name || `${item?.title || "community-resource"}.${documentMeta.extension}`
  );
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
};

const isAssignmentImageAttachment = (assignment) => {
  const mime = String(assignment?.attachment_mime || "").toLowerCase();
  const name = String(assignment?.attachment_name || assignment?.attachment_url || "").toLowerCase();
  return mime.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif)(?:$|\?)/i.test(name);
};

const isVineGuardianUser = (user) => {
  if (!user) return false;
  if (Number(user.is_admin) === 1) return true;
  if (String(user.role || "").toLowerCase() === "moderator") return true;
  if (String(user.badge_type || "").toLowerCase() === "guardian") return true;
  return ["vine guardian", "vine_guardian"].includes(String(user.username || "").toLowerCase());
};

export default function VineCommunities() {
  const COMMUNITY_DISCOVERY_DRAWER_STORAGE_KEY = "vine_community_discovery_drawer_open";
  const token = localStorage.getItem("vine_token");
  const currentUser = (() => {
    try {
      return JSON.parse(localStorage.getItem("vine_user") || "{}");
    } catch {
      return {};
    }
  })();
  const navigate = useNavigate();
  const { slug } = useParams();
  const [searchParams] = useSearchParams();
  const siteVisuals = useSiteVisuals();
  const DEFAULT_AVATAR = "/default-avatar.png";
  const [communities, setCommunities] = useState([]);
  const [mobileCommunitySearch, setMobileCommunitySearch] = useState("");
  const [showDiscoverCommunities, setShowDiscoverCommunities] = useState(() => {
    try {
      return localStorage.getItem(COMMUNITY_DISCOVERY_DRAWER_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [activeCommunity, setActiveCommunity] = useState(null);
  const [posts, setPosts] = useState([]);
  const [memoryWallPosts, setMemoryWallPosts] = useState([]);
  const [members, setMembers] = useState([]);
  const [inviteSuggestions, setInviteSuggestions] = useState([]);
  const [inviteSuggestionsLoading, setInviteSuggestionsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("announcements");
  const [joinPolicy, setJoinPolicy] = useState("open");
  const [autoWelcomeEnabled, setAutoWelcomeEnabled] = useState(true);
  const [welcomeMessage, setWelcomeMessage] = useState("");
  const [pendingRequests, setPendingRequests] = useState([]);
  const [communityGroupChat, setCommunityGroupChat] = useState(null);
  const [communityGroupChatLoading, setCommunityGroupChatLoading] = useState(false);
  const [communityGroupChatSaving, setCommunityGroupChatSaving] = useState(false);
  const [postText, setPostText] = useState("");
  const [communityFiles, setCommunityFiles] = useState([]);
  const [isSubmittingCommunityPost, setIsSubmittingCommunityPost] = useState(false);
  const [memoryWallText, setMemoryWallText] = useState("");
  const [memoryWallFiles, setMemoryWallFiles] = useState([]);
  const [memoryWallPreviews, setMemoryWallPreviews] = useState([]);
  const [isSubmittingMemoryWallPost, setIsSubmittingMemoryWallPost] = useState(false);
  const [scheduledAt, setScheduledAt] = useState("");
  const [scheduledPosts, setScheduledPosts] = useState([]);
  const [rules, setRules] = useState([]);
  const [newRule, setNewRule] = useState("");
  const [questions, setQuestions] = useState([]);
  const [newQuestion, setNewQuestion] = useState("");
  const [events, setEvents] = useState([]);
  const [eventTitle, setEventTitle] = useState("");
  const [eventStartsAt, setEventStartsAt] = useState("");
  const [eventLocation, setEventLocation] = useState("");
  const [eventDescription, setEventDescription] = useState("");
  const [sessions, setSessions] = useState([]);
  const [sessionTitle, setSessionTitle] = useState("");
  const [sessionStartsAt, setSessionStartsAt] = useState("");
  const [sessionEndsAt, setSessionEndsAt] = useState("");
  const [sessionNotes, setSessionNotes] = useState("");
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [attendanceRows, setAttendanceRows] = useState([]);
  const [attendanceDrafts, setAttendanceDrafts] = useState({});
  const [attendanceSummary, setAttendanceSummary] = useState({ lessons_attended: 0 });
  const [attendanceRecords, setAttendanceRecords] = useState([]);
  const [mediaPosts, setMediaPosts] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [eclassLiveSession, setEClassLiveSession] = useState(null);
  const [assignmentTitle, setAssignmentTitle] = useState("");
  const [assignmentInstructions, setAssignmentInstructions] = useState("");
  const [assignmentType, setAssignmentType] = useState("theory");
  const [assignmentDueAt, setAssignmentDueAt] = useState("");
  const [assignmentPoints, setAssignmentPoints] = useState(100);
  const [assignmentRubric, setAssignmentRubric] = useState("");
  const [assignmentFile, setAssignmentFile] = useState(null);
  const [isAssignmentStudioOpen, setIsAssignmentStudioOpen] = useState(false);
  const [libraryItems, setLibraryItems] = useState([]);
  const [libraryTitle, setLibraryTitle] = useState("");
  const [libraryFile, setLibraryFile] = useState(null);
  const [isUploadingLibraryFile, setIsUploadingLibraryFile] = useState(false);
  const [libraryUploadMode, setLibraryUploadMode] = useState("document");
  const [libraryFolderFiles, setLibraryFolderFiles] = useState([]);
  const [libraryFolderPath, setLibraryFolderPath] = useState("");
  const [libraryFolderUploadProgress, setLibraryFolderUploadProgress] = useState({
    completed: 0,
    total: 0,
  });
  const [movingLibraryItemId, setMovingLibraryItemId] = useState(null);
  const [librarySupportFiles, setLibrarySupportFiles] = useState([]);
  const [librarySupportTitle, setLibrarySupportTitle] = useState("");
  const [librarySupportFile, setLibrarySupportFile] = useState(null);
  const [isUploadingLibrarySupportFile, setIsUploadingLibrarySupportFile] = useState(false);
  const [submissionDrafts, setSubmissionDrafts] = useState({});
  const [submissionFiles, setSubmissionFiles] = useState({});
  const [savedDraftsMap, setSavedDraftsMap] = useState({});
  const [selectedAssignmentId, setSelectedAssignmentId] = useState(null);
  const [assignmentSubmissions, setAssignmentSubmissions] = useState([]);
  const [assignmentSubmissionReaderIndex, setAssignmentSubmissionReaderIndex] = useState(0);
  const [gradebookPdfAssignmentId, setGradebookPdfAssignmentId] = useState("");
  const [isExportingGradebookPdf, setIsExportingGradebookPdf] = useState(false);
  const [gradingDrafts, setGradingDrafts] = useState({});
  const [gradingSubmissionId, setGradingSubmissionId] = useState(null);
  const [remindingAssignmentId, setRemindingAssignmentId] = useState(null);
  const [downloadingSubmissionFileKey, setDownloadingSubmissionFileKey] = useState("");
  const [deletingSubmissionFileKey, setDeletingSubmissionFileKey] = useState("");
  const [submissionFileDeleteTarget, setSubmissionFileDeleteTarget] = useState(null);
  const [deletingSubmissionId, setDeletingSubmissionId] = useState(null);
  const [badgesStreaks, setBadgesStreaks] = useState([]);
  const [progressRows, setProgressRows] = useState([]);
  const [deadlineEdits, setDeadlineEdits] = useState({});
  const [reputation, setReputation] = useState([]);
  const [reports, setReports] = useState([]);
  const [topicFilter, setTopicFilter] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [communityNameDraft, setCommunityNameDraft] = useState("");
  const [communityDescriptionDraft, setCommunityDescriptionDraft] = useState("");
  const [communityAvatarFile, setCommunityAvatarFile] = useState(null);
  const [communityBannerFile, setCommunityBannerFile] = useState(null);
  const [communityAvatarPreviewUrl, setCommunityAvatarPreviewUrl] = useState("");
  const [communityBannerPreviewUrl, setCommunityBannerPreviewUrl] = useState("");
  const [communityBannerOffset, setCommunityBannerOffset] = useState(0);
  const [isAdjustingCommunityBanner, setIsAdjustingCommunityBanner] = useState(false);
  const [showCreateCommunity, setShowCreateCommunity] = useState(false);
  const [announcementText, setAnnouncementText] = useState("");
  const [editingAnnouncementId, setEditingAnnouncementId] = useState(null);
  const [editingAnnouncementText, setEditingAnnouncementText] = useState("");
  const [sessionCreateNotice, setSessionCreateNotice] = useState("");
  const [assignmentDeleteTarget, setAssignmentDeleteTarget] = useState(null);
  const [communitySuccessModal, setCommunitySuccessModal] = useState(null);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(null);
  const [seenAnnouncementIds, setSeenAnnouncementIds] = useState({});
  const communityBannerDragStart = useRef(0);
  const communityBannerOffsetStart = useRef(0);
  const sessionCreateNoticeTimerRef = useRef(null);
  const communityPostRef = useRef(null);
  const communityPostRequestIdRef = useRef("");
  const communityPostFingerprintRef = useRef("");
  const memoryWallRequestIdRef = useRef("");
  const memoryWallFingerprintRef = useRef("");
  const memoryWallFileInputRef = useRef(null);
  const communityAvatarInputRef = useRef(null);
  const communityBannerInputRef = useRef(null);
  const assignmentFileInputRef = useRef(null);
  const libraryFileInputRef = useRef(null);
  const libraryFolderInputRef = useRef(null);
  const librarySupportFileInputRef = useRef(null);
  const gradingSubmissionRequestRef = useRef(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const canManageCommunitySettings = ["owner", "moderator"].includes(
    String(activeCommunity?.viewer_role || "").toLowerCase()
  );
  const pendingRequestCount = pendingRequests.length;
  const activeCommunityMemberCount = Math.max(
    0,
    Number(activeCommunity?.member_count ?? members.length ?? 0) || 0
  );
  const libraryFolderPaths = useMemo(
    () => getLibraryFolderPaths(libraryItems),
    [libraryItems]
  );
  const libraryFolderView = useMemo(
    () => getLibraryFolderView(libraryItems, libraryFolderPath),
    [libraryItems, libraryFolderPath]
  );
  const libraryBreadcrumbs = useMemo(
    () => getLibraryFolderBreadcrumbs(libraryFolderPath),
    [libraryFolderPath]
  );
  const memberBadgesById = badgesStreaks.reduce((acc, row) => {
    acc[Number(row.id)] = sortLearningBadges(row.badges);
    return acc;
  }, {});

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(
    () => () => {
      if (sessionCreateNoticeTimerRef.current) {
        window.clearTimeout(sessionCreateNoticeTimerRef.current);
      }
    },
    []
  );

  const showSessionCreateNotice = (message) => {
    if (sessionCreateNoticeTimerRef.current) {
      window.clearTimeout(sessionCreateNoticeTimerRef.current);
      sessionCreateNoticeTimerRef.current = null;
    }
    setSessionCreateNotice(message);
    sessionCreateNoticeTimerRef.current = window.setTimeout(() => {
      setSessionCreateNotice("");
      sessionCreateNoticeTimerRef.current = null;
    }, 3200);
  };

  const showCommunitySuccessModal = (title, message, options = {}) => {
    setCommunitySuccessModal({
      title: String(title || "Done"),
      message: String(message || "").trim(),
      kicker: String(options.kicker || "All set"),
      buttonLabel: String(options.buttonLabel || "Okay"),
      tone: options.tone === "warning" ? "warning" : "success",
      details: Array.isArray(options.details)
        ? options.details
            .map((detail) => ({
              label: String(detail?.label || "").trim(),
              value: String(detail?.value || "").trim(),
            }))
            .filter((detail) => detail.label && detail.value)
        : [],
    });
  };

  useEffect(() => {
    if (activeCommunity?.name) {
      document.title = `Vine — ${activeCommunity.name}`;
      return;
    }
    document.title = "Vine — Communities";
  }, [activeCommunity?.name]);

  const communityPostFingerprint = [
    postText.trim(),
    communityFiles.map((file) => `${file?.name || ""}:${file?.size || 0}:${file?.lastModified || 0}`).join("|"),
    String(activeCommunity?.id || ""),
  ].join("::");
  const memoryWallFingerprint = [
    memoryWallText.trim(),
    memoryWallFiles.map((file) => `${file?.name || ""}:${file?.size || 0}:${file?.lastModified || 0}`).join("|"),
    String(activeCommunity?.id || ""),
  ].join("::");

  useEffect(() => {
    if (
      communityPostFingerprintRef.current &&
      communityPostFingerprintRef.current !== communityPostFingerprint
    ) {
      communityPostRequestIdRef.current = "";
    }
    communityPostFingerprintRef.current = communityPostFingerprint;
  }, [communityPostFingerprint]);

  useEffect(() => {
    if (
      memoryWallFingerprintRef.current &&
      memoryWallFingerprintRef.current !== memoryWallFingerprint
    ) {
      memoryWallRequestIdRef.current = "";
    }
    memoryWallFingerprintRef.current = memoryWallFingerprint;
  }, [memoryWallFingerprint]);

  useEffect(() => {
    if (!memoryWallFiles.length) {
      setMemoryWallPreviews([]);
      return undefined;
    }
    const nextPreviews = memoryWallFiles.map((file) => ({
      fileKey: `${file.name}-${file.size}-${file.lastModified}`,
      name: file.name,
      kind: String(file.type || "").startsWith("video/") ? "video" : "image",
      url: URL.createObjectURL(file),
    }));
    setMemoryWallPreviews(nextPreviews);
    return () => {
      nextPreviews.forEach((preview) => URL.revokeObjectURL(preview.url));
    };
  }, [memoryWallFiles]);

  useEffect(() => {
    if (!communityAvatarFile) {
      setCommunityAvatarPreviewUrl("");
      return undefined;
    }
    const nextUrl = URL.createObjectURL(communityAvatarFile);
    setCommunityAvatarPreviewUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [communityAvatarFile]);

  useEffect(() => {
    if (!communityBannerFile) {
      setCommunityBannerPreviewUrl("");
      return undefined;
    }
    const nextUrl = URL.createObjectURL(communityBannerFile);
    setCommunityBannerPreviewUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [communityBannerFile]);

  const loadCommunities = async () => {
    try {
      const res = await fetch(`${API}/api/vine/communities`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setCommunities(Array.isArray(data) ? data : []);
    } catch {
      setCommunities([]);
    }
  };

  const mergePostIntoList = (list, nextPost) => {
    const alreadyThere = list.some((row) => Number(row?.id) === Number(nextPost?.id));
    if (alreadyThere) {
      return list.map((row) =>
        Number(row?.id) === Number(nextPost?.id) ? { ...row, ...nextPost } : row
      );
    }
    return [nextPost, ...list];
  };

  const loadMemoryWallPosts = async (communitySlug = slug) => {
    if (!communitySlug) {
      setMemoryWallPosts([]);
      return;
    }
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/posts?topic=${COMMUNITY_MEMORY_WALL_TAG}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => []);
      setMemoryWallPosts(Array.isArray(data) ? data : []);
    } catch {
      setMemoryWallPosts([]);
    }
  };

  const loadCommunityDetail = async (communitySlug, nextTopic = "") => {
    if (!communitySlug) {
      setActiveCommunity(null);
      setPosts([]);
      setMemoryWallPosts([]);
      setLibraryItems([]);
      setEClassLiveSession(null);
      setCommunityNameDraft("");
      setCommunityDescriptionDraft("");
      return;
    }
    try {
      const cRes = await fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const cData = await cRes.json().catch(() => null);
      if (!cRes.ok || !cData?.id) {
        setActiveCommunity(null);
        setPosts([]);
        setMemoryWallPosts([]);
        setMembers([]);
        setRules([]);
        setQuestions([]);
        setEvents([]);
        setMediaPosts([]);
        setLibraryItems([]);
        setLibrarySupportFiles([]);
        setEClassLiveSession(null);
        setLibraryVideos([]);
        setCommunityNameDraft("");
        setCommunityDescriptionDraft("");
        return;
      }

      const isMember = Number(cData?.is_member) === 1 || isVineGuardianUser(currentUser);

      const [pRes, mRes, rulesRes, questionsRes, eventsRes, mediaRes, assignmentsRes, libraryRes, supportFilesRes, eclassRes] = await Promise.all([
        isMember
          ? fetch(
              `${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/posts${nextTopic ? `?topic=${encodeURIComponent(nextTopic)}` : ""}`,
              { headers: { Authorization: `Bearer ${token}` } }
            )
          : Promise.resolve(null),
        isMember
          ? fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/members?limit=500`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          : Promise.resolve(null),
        isMember
          ? fetch(`${API}/api/vine/communities/${cData.id}/rules`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          : Promise.resolve(null),
        fetch(`${API}/api/vine/communities/${cData.id}/questions`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/events`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/media`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        isMember
          ? fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/assignments`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          : Promise.resolve(null),
        isMember
          ? fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/library`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          : Promise.resolve(null),
        isMember
          ? fetch(`${API}/api/vine/communities/${encodeURIComponent(communitySlug)}/library/support-files`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          : Promise.resolve(null),
        Number(cData?.is_member) === 1
          ? fetch(`${API}/api/vine/communities/${cData.id}/eclass/live`, {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            })
          : Promise.resolve(null),
      ]);
      const pData = pRes ? await pRes.json().catch(() => []) : [];
      const mData = mRes ? await mRes.json().catch(() => []) : [];
      const rulesData = rulesRes ? await rulesRes.json().catch(() => []) : [];
      const qData = await questionsRes.json().catch(() => []);
      const eventsData = await eventsRes.json().catch(() => []);
      const mediaData = await mediaRes.json().catch(() => []);
      const assignmentsData = assignmentsRes ? await assignmentsRes.json().catch(() => []) : [];
      const libraryData = libraryRes ? await libraryRes.json().catch(() => []) : [];
      const supportFilesData = supportFilesRes ? await supportFilesRes.json().catch(() => []) : [];
      const eclassData = eclassRes ? await eclassRes.json().catch(() => ({})) : {};
      setActiveCommunity(cData);
      setPosts(Array.isArray(pData) ? pData : []);
      setMemoryWallPosts(
        Array.isArray(pData)
          ? pData.filter((post) => String(post?.topic_tag || "").toLowerCase() === COMMUNITY_MEMORY_WALL_TAG)
          : []
      );
      setMembers(Array.isArray(mData) ? mData : []);
      setRules(Array.isArray(rulesData) ? rulesData : []);
      setQuestions(Array.isArray(qData) ? qData : []);
      setEvents(Array.isArray(eventsData) ? eventsData : []);
      setMediaPosts(Array.isArray(mediaData) ? mediaData : []);
      const safeAssignments = sortCommunityAssignments(assignmentsData);
      setAssignments(safeAssignments);
      setLibraryItems(Array.isArray(libraryData) ? libraryData : []);
      setLibrarySupportFiles(Array.isArray(supportFilesData) ? supportFilesData : []);
      setEClassLiveSession(eclassRes?.ok ? eclassData.session || null : null);
      const persisted = {};
      for (const a of safeAssignments) {
        if (a.viewer_draft_content && !a.viewer_submission_content) {
          persisted[a.id] = a.viewer_draft_content;
        }
      }
      setSavedDraftsMap(persisted);
      setJoinPolicy(cData?.join_policy || "open");
      setAutoWelcomeEnabled(Number(cData?.auto_welcome_enabled ?? 1) === 1);
      setWelcomeMessage(cData?.welcome_message || "");
      setCommunityNameDraft(cData?.name || "");
      setCommunityDescriptionDraft(cData?.description || "");
      setCommunityBannerOffset(Number(cData?.banner_offset_y || 0));
      setIsAdjustingCommunityBanner(false);
      setSessions([]);
      setSelectedSessionId(null);
      setAttendanceRows([]);
      setAttendanceDrafts({});
      setAttendanceSummary({ lessons_attended: 0 });
      setAttendanceRecords([]);
    } catch {
      setActiveCommunity(null);
      setPosts([]);
      setMemoryWallPosts([]);
      setMembers([]);
      setRules([]);
      setQuestions([]);
      setEvents([]);
      setSessions([]);
      setSelectedSessionId(null);
      setAttendanceRows([]);
      setAttendanceDrafts({});
      setAttendanceSummary({ lessons_attended: 0 });
      setAttendanceRecords([]);
      setMediaPosts([]);
      setAssignments([]);
      setLibraryItems([]);
      setLibrarySupportFiles([]);
      setEClassLiveSession(null);
      setLibraryVideos([]);
      setSavedDraftsMap({});
      setCommunityNameDraft("");
      setCommunityDescriptionDraft("");
      setCommunityBannerOffset(0);
      setIsAdjustingCommunityBanner(false);
    }
  };

  useEffect(() => {
    loadCommunities();
  }, []);

  useEffect(() => {
    loadCommunityDetail(slug, topicFilter);
  }, [slug, topicFilter]);

  useEffect(() => {
    setLibraryFolderPath("");
    setLibraryFolderFiles([]);
    setLibraryFolderUploadProgress({ completed: 0, total: 0 });
    if (libraryFolderInputRef.current) libraryFolderInputRef.current.value = "";
  }, [slug]);

  useEffect(() => {
    if (!libraryFolderPath || libraryFolderPaths.includes(libraryFolderPath)) return;
    const parentPath = libraryFolderPath.split("/").slice(0, -1).join("/");
    setLibraryFolderPath(parentPath);
  }, [libraryFolderPath, libraryFolderPaths]);

  // Keep the reader on a valid learner when a submission is deleted or refreshed.
  useEffect(() => {
    setAssignmentSubmissionReaderIndex((current) =>
      Math.min(Math.max(current, 0), Math.max(0, assignmentSubmissions.length - 1))
    );
  }, [assignmentSubmissions.length]);

  // Default PDF exports to the newest assignment; the full archive remains an explicit choice.
  useEffect(() => {
    setGradebookPdfAssignmentId((current) => {
      if (assignments.length === 0) return "";
      if (current === "all") return current;
      if (assignments.some((assignment) => String(assignment.id) === String(current))) {
        return current;
      }
      return String(assignments[0].id);
    });
  }, [assignments]);

  useEffect(() => {
    if (activeTab === "memorywall") {
      loadMemoryWallPosts(slug);
    }
  }, [activeTab, slug]);

  useEffect(() => {
    setMemoryWallText("");
    setMemoryWallFiles([]);
    setMemoryWallPreviews([]);
    memoryWallRequestIdRef.current = "";
    memoryWallFingerprintRef.current = "";
    if (memoryWallFileInputRef.current) {
      memoryWallFileInputRef.current.value = "";
    }
  }, [activeCommunity?.id]);

  useEffect(() => {
    const tab = String(searchParams.get("tab") || "").toLowerCase();
    const allowed = new Set([
      "about",
      "members",
      "attendance",
      "eclass",
      "assignments",
      "quests",
      "library",
      "memorywall",
      "settings",
      "announcements",
    ]);
    if (allowed.has(tab)) {
      setActiveTab(tab);
    } else {
      setActiveTab("announcements");
    }
  }, [searchParams]);

  useEffect(() => {
    const handleEClassStarted = (payload = {}) => {
      if (Number(payload.community_id || payload.communityId) !== Number(activeCommunity?.id)) return;
      setEClassLiveSession(payload.session || payload);
    };
    const handleEClassEnded = (payload = {}) => {
      if (Number(payload.sessionId) !== Number(eclassLiveSession?.id)) return;
      setEClassLiveSession(null);
    };
    socket.on("eclass_started", handleEClassStarted);
    socket.on("eclass_ended", handleEClassEnded);
    return () => {
      socket.off("eclass_started", handleEClassStarted);
      socket.off("eclass_ended", handleEClassEnded);
    };
  }, [activeCommunity?.id, eclassLiveSession?.id]);

  const createCommunity = async () => {
    const trimmedName = name.trim();
    if (trimmedName.length < 3) {
      alert("Community name must be at least 3 characters");
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: trimmedName,
          description: description.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to create community");
        return;
      }
      setName("");
      setDescription("");
      await loadCommunities();
      navigate(`/vine/communities/${data.slug}`);
    } catch {
      alert("Failed to create community");
    }
  };

  const toggleJoin = async (community) => {
    try {
      if (String(community.join_request_status || "") === "pending" && Number(community.is_member) !== 1) {
        return;
      }
      const isMember = Number(community.is_member) === 1;
      if (!isMember && String(community.join_policy || "").toLowerCase() === "closed") {
        alert("This community is invite only right now.");
        return;
      }
      let answers = [];
      if (!isMember && String(community.join_policy || "") === "approval") {
        try {
          const qRes = await fetch(`${API}/api/vine/communities/${community.id}/questions`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const qData = await qRes.json().catch(() => []);
          if (Array.isArray(qData) && qData.length > 0) {
            answers = qData.map((q) => window.prompt(q.question_text || "Answer") || "").filter((x) => String(x).trim() !== "");
          }
        } catch {
          answers = [];
        }
      }
      const res = await fetch(`${API}/api/vine/communities/${community.id}/${isMember ? "leave" : "join"}`, {
        method: isMember ? "DELETE" : "POST",
        headers: isMember
          ? { Authorization: `Bearer ${token}` }
          : {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
        body: isMember ? undefined : JSON.stringify({ answers }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.message || "Action failed");
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (data.status === "pending") {
        alert("Join request sent. Waiting for admin approval.");
      }
      await loadCommunities();
      if (activeCommunity?.id === community.id) {
        await loadCommunityDetail(community.slug);
      }
    } catch {
      // no-op
    }
  };

  const loadRequests = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/requests`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setPendingRequests(Array.isArray(data) ? data : []);
    } catch {
      setPendingRequests([]);
    }
  };

  const loadScheduledPosts = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/scheduled-posts`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setScheduledPosts(Array.isArray(data) ? data : []);
    } catch {
      setScheduledPosts([]);
    }
  };

  const loadReputation = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/reputation`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setReputation(Array.isArray(data) ? data : []);
    } catch {
      setReputation([]);
    }
  };

  const loadInviteSuggestions = async () => {
    if (!activeCommunity?.id || Number(activeCommunity?.is_member) !== 1) {
      setInviteSuggestions([]);
      return;
    }
    try {
      setInviteSuggestionsLoading(true);
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/invite-suggestions?limit=12`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => []);
      setInviteSuggestions(Array.isArray(data) ? data : []);
    } catch {
      setInviteSuggestions([]);
    } finally {
      setInviteSuggestionsLoading(false);
    }
  };

  const loadReports = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/reports`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setReports(Array.isArray(data) ? data : []);
    } catch {
      setReports([]);
    }
  };

  const loadBadgesStreaks = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/badges-streaks`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setBadgesStreaks(Array.isArray(data) ? data : []);
    } catch {
      setBadgesStreaks([]);
    }
  };

  const loadProgress = async () => {
    if (!activeCommunity?.id) return;
    const role = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (!["owner", "moderator"].includes(role)) {
      setProgressRows([]);
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/progress`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setProgressRows(Array.isArray(data) ? data : []);
    } catch {
      setProgressRows([]);
    }
  };

  const loadAssignmentSubmissions = async (assignmentId) => {
    if (!activeCommunity?.id || !assignmentId) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      setAssignmentSubmissions([]);
      setGradingDrafts({});
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submissions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      const rows = Array.isArray(data) ? data : [];
      setAssignmentSubmissions(rows);
      const initialDrafts = {};
      rows.forEach((row) => {
        const normalized = String(row.status || "").toLowerCase();
        const safeStatus = ["graded", "needs_revision", "missing"].includes(normalized)
          ? normalized
          : "graded";
        initialDrafts[row.id] = {
          score: row.score ?? "",
          feedback: row.feedback || "",
          status: safeStatus,
        };
      });
      setGradingDrafts(initialDrafts);
    } catch {
      setAssignmentSubmissions([]);
      setGradingDrafts({});
    }
  };

  useEffect(() => {
    if (activeTab === "settings" && activeCommunity && ["owner", "moderator"].includes(String(activeCommunity.viewer_role || "").toLowerCase())) {
      loadRequests();
      if (String(activeCommunity.viewer_role || "").toLowerCase() === "owner") {
        loadScheduledPosts();
      }
    }
  }, [activeTab, activeCommunity?.id, activeCommunity?.viewer_role]);

  useEffect(() => {
    const communityId = Number(activeCommunity?.id || 0);
    const isOwner = String(activeCommunity?.viewer_role || "").toLowerCase() === "owner";
    if (activeTab !== "settings" || !communityId || !isOwner) {
      setCommunityGroupChat(null);
      setCommunityGroupChatLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setCommunityGroupChatLoading(true);
    fetch(`${API}/api/dms/community-groups/${communityId}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load the community group chat");
        setCommunityGroupChat(data);
      })
      .catch((err) => {
        if (err?.name !== "AbortError") {
          setCommunityGroupChat({ error: err.message || "Could not load the community group chat" });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCommunityGroupChatLoading(false);
      });

    return () => controller.abort();
  }, [activeTab, activeCommunity?.id, activeCommunity?.viewer_role, token]);

  useEffect(() => {
    if (!activeCommunity?.id || !canManageCommunitySettings) {
      setPendingRequests([]);
      return;
    }
    loadRequests();
    const interval = setInterval(loadRequests, 25000);
    return () => clearInterval(interval);
  }, [activeCommunity?.id, canManageCommunitySettings]);

  useEffect(() => {
    const memberAccess = Number(activeCommunity?.is_member) === 1;
    if (
      memberAccess &&
      (activeTab === "announcements" || activeTab === "assignments" || activeTab === "members") &&
      activeCommunity?.id
    ) {
      loadBadgesStreaks();
    }
    if (memberAccess && activeTab === "members" && activeCommunity?.id) {
      loadInviteSuggestions();
    }
    if (memberAccess && activeTab === "announcements" && activeCommunity?.id) {
      loadProgress();
      loadReputation();
    }
    if (memberAccess && activeTab === "assignments" && activeCommunity?.id) {
      loadSessions();
      loadAttendanceRecords();
    }
    if (memberAccess && activeTab === "attendance" && activeCommunity?.id) {
      const role = String(activeCommunity.viewer_role || "").toLowerCase();
      if (["owner", "moderator"].includes(role)) {
        loadSessions();
        if (role === "moderator") loadAttendanceRecords();
      } else {
        loadAttendanceRecords();
      }
    }
    if (activeTab === "reports" && activeCommunity && ["owner", "moderator"].includes(String(activeCommunity.viewer_role || "").toLowerCase())) {
      loadReports();
    }
  }, [activeTab, activeCommunity?.id, activeCommunity?.viewer_role, activeCommunity?.is_member]);

  useEffect(() => {
    const now = new Date();
    setCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1));
  }, [activeCommunity?.id]);

  useEffect(() => {
    if (!activeCommunity?.id || !currentUser?.id) {
      setSeenAnnouncementIds({});
      return;
    }
    try {
      const key = `vine_announcements_seen_${currentUser.id}_${activeCommunity.id}`;
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : {};
      setSeenAnnouncementIds(parsed && typeof parsed === "object" ? parsed : {});
    } catch {
      setSeenAnnouncementIds({});
    }
  }, [activeCommunity?.id, currentUser?.id]);

  const saveSettings = async () => {
    if (!activeCommunity?.id) return;
    try {
      const normalizedName = communityNameDraft.trim().slice(0, 80);
      const normalizedDescription = communityDescriptionDraft.trim().slice(0, 280);
      if (!normalizedName) {
        showCommunitySuccessModal(
          "Community name needed",
          "Add a name before saving these settings.",
          { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/settings`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: normalizedName,
          description: normalizedDescription,
          join_policy: joinPolicy,
          post_permission: "mods_only",
          auto_welcome_enabled: autoWelcomeEnabled ? 1 : 0,
          welcome_message: welcomeMessage,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCommunitySuccessModal(
          "We couldn't save that just yet",
          data.message || "Something got in the way while saving these community settings.",
          { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }
      setActiveCommunity((prev) =>
        prev
          ? {
              ...prev,
              name: data.name || normalizedName,
              description: normalizedDescription || null,
              join_policy: joinPolicy,
              post_permission: "mods_only",
              auto_welcome_enabled: autoWelcomeEnabled ? 1 : 0,
              welcome_message: welcomeMessage,
            }
          : prev
      );
      setCommunities((prev) =>
        prev.map((community) =>
          Number(community?.id) === Number(activeCommunity.id)
            ? {
                ...community,
                name: data.name || normalizedName,
                description: normalizedDescription || null,
                join_policy: joinPolicy,
              }
            : community
        )
      );
      await loadCommunities();
      showCommunitySuccessModal(
        "Group settings saved",
        "Your community details and join rules are now updated for everyone who visits."
      );
    } catch {
      showCommunitySuccessModal(
        "We couldn't save that just yet",
        "Something got in the way while saving these community settings.",
        { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
      );
    }
  };

  const syncCommunityGroupChat = async () => {
    const communityId = Number(activeCommunity?.id || 0);
    if (!communityId || communityGroupChatSaving) return;
    try {
      setCommunityGroupChatSaving(true);
      const res = await fetch(`${API}/api/dms/community-groups/${communityId}/sync`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCommunitySuccessModal(
          "The group chat was not changed",
          data.error || "Something got in the way while preparing this community group chat.",
          { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }

      setCommunityGroupChat({ ...data, enabled: true });
      const addedCount = Number(data.added_count || 0);
      const removedCount = Number(data.removed_count || 0);
      const notifiedCount = Number(data.notified_count || 0);
      const noMembershipChanges = !data.created && addedCount === 0 && removedCount === 0;
      showCommunitySuccessModal(
        data.created ? "Community group chat created" : "Community group chat updated",
        data.created
          ? `${data.group_name || activeCommunity.name} is ready in Vine DMs for the community.`
          : noMembershipChanges
            ? "This group chat was already fully up to date with the community member list."
            : "The group chat now matches the current community member list.",
        {
          kicker: data.created ? "Chat ready" : "Members synced",
          details: [
            { label: "Members in chat", value: String(data.group_member_count || 0) },
            { label: "Added now", value: String(addedCount) },
            { label: "Removed now", value: String(removedCount) },
            { label: "Notified", value: String(notifiedCount) },
          ],
        }
      );
    } catch {
      showCommunitySuccessModal(
        "The group chat was not changed",
        "Something got in the way while preparing this community group chat.",
        { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
      );
    } finally {
      setCommunityGroupChatSaving(false);
    }
  };

  const uploadCommunityAvatar = async () => {
    if (!activeCommunity?.id || !communityAvatarFile) return;
    const formData = new FormData();
    formData.append("avatar", communityAvatarFile);
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/avatar`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showCommunitySuccessModal(
        "Avatar upload failed",
        data.message || "We couldn't update this community avatar right now.",
        { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
      );
      return;
    }
    setCommunityAvatarFile(null);
    if (communityAvatarInputRef.current) {
      communityAvatarInputRef.current.value = "";
    }
    await loadCommunityDetail(activeCommunity.slug, topicFilter);
    await loadCommunities();
    showCommunitySuccessModal(
      "Community avatar updated",
      "Your community now has a fresh new face across Vine."
    );
  };

  const uploadCommunityBanner = async () => {
    if (!activeCommunity?.id || !communityBannerFile) return;
    const formData = new FormData();
    formData.append("banner", communityBannerFile);
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/banner`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showCommunitySuccessModal(
        "Banner upload failed",
        data.message || "We couldn't update this community banner right now.",
        { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
      );
      return;
    }
    setCommunityBannerFile(null);
    if (communityBannerInputRef.current) {
      communityBannerInputRef.current.value = "";
    }
    await loadCommunityDetail(activeCommunity.slug, topicFilter);
    await loadCommunities();
    showCommunitySuccessModal(
      "Community banner updated",
      "Your community banner is now live and ready for everyone who visits."
    );
  };

  const startCommunityBannerDrag = (e) => {
    if (!isAdjustingCommunityBanner) return;
    communityBannerDragStart.current = e.touches ? e.touches[0].clientY : e.clientY;
    communityBannerOffsetStart.current = Number(communityBannerOffset || 0);
  };

  const onCommunityBannerDrag = (e) => {
    if (!isAdjustingCommunityBanner) return;
    const y = e.touches ? e.touches[0].clientY : e.clientY;
    const delta = y - communityBannerDragStart.current;
    const next = Math.max(-260, Math.min(260, communityBannerOffsetStart.current + delta));
    setCommunityBannerOffset(next);
  };

  const stopCommunityBannerDrag = async () => {
    if (!isAdjustingCommunityBanner || !activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/banner-position`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ offsetY: Math.round(communityBannerOffset) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCommunitySuccessModal(
          "Banner position not saved",
          data.message || "We couldn't save this banner position right now.",
          { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }
      setCommunityBannerOffset(Number(data.banner_offset_y ?? Math.round(communityBannerOffset)));
      setIsAdjustingCommunityBanner(false);
      setActiveCommunity((prev) =>
        prev
          ? {
              ...prev,
              banner_offset_y: Number(data.banner_offset_y ?? Math.round(communityBannerOffset)),
            }
          : prev
      );
      await loadCommunities();
      showCommunitySuccessModal(
        "Banner position saved",
        "Your community banner now sits exactly where you placed it."
      );
    } catch {
      showCommunitySuccessModal(
        "Banner position not saved",
        "We couldn't save this banner position right now.",
        { kicker: "Try again", tone: "warning", buttonLabel: "Close" }
      );
    }
  };

  const applyCommunityFormat = (leftToken, rightToken = leftToken) => {
    const el = communityPostRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const before = postText.slice(0, start);
    const selected = postText.slice(start, end);
    const after = postText.slice(end);
    const next = `${before}${leftToken}${selected}${rightToken}${after}`;
    setPostText(next);
    requestAnimationFrame(() => {
      el.focus();
      if (selected.length > 0) {
        el.setSelectionRange(start + leftToken.length, end + leftToken.length);
      } else {
        const cursor = start + leftToken.length;
        el.setSelectionRange(cursor, cursor);
      }
    });
  };

  const moderateRequest = async (requestId, action) => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/requests/${requestId}/${action}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || `Failed to ${action} request`);
        return;
      }
      await loadRequests();
      await loadCommunityDetail(activeCommunity.slug);
      await loadCommunities();
    } catch {
      alert(`Failed to ${action} request`);
    }
  };

  const submitCommunityPost = async () => {
    if (isSubmittingCommunityPost) return;
    if ((!postText.trim() && communityFiles.length === 0) || !activeCommunity?.id) return;
    try {
      setIsSubmittingCommunityPost(true);
      const formData = new FormData();
      if (postText.trim()) formData.append("content", postText.trim());
      const postSourceLabel = getCurrentVinePostSource();
      if (postSourceLabel) formData.append("post_source_label", postSourceLabel);
      formData.append("community_id", String(activeCommunity.id));
      const clientRequestId =
        communityPostRequestIdRef.current || createClientRequestId("community-post");
      communityPostRequestIdRef.current = clientRequestId;
      formData.append("client_request_id", clientRequestId);
      communityFiles.forEach((file) => formData.append("images", file));

      const res = await fetch(`${API}/api/vine/posts`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const responsePost = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(responsePost.message || "Failed to post");
        return;
      }
      const data =
        postSourceLabel && !responsePost?.post_source_label
          ? { ...responsePost, post_source_label: postSourceLabel }
          : responsePost;
      setPostText("");
      setCommunityFiles([]);
      setPosts((prev) => mergePostIntoList(prev, data));
      communityPostRequestIdRef.current = "";
      communityPostFingerprintRef.current = "";
    } catch {
      alert("Failed to post");
    } finally {
      setIsSubmittingCommunityPost(false);
    }
  };

  const addMemoryWallPrompt = (prompt) => {
    const safePrompt = String(prompt || "").trim();
    if (!safePrompt) return;
    setMemoryWallText((prev) => {
      if (!prev.trim()) return `${safePrompt}: `;
      if (prev.includes(safePrompt)) return prev;
      return `${prev.trim()}\n${safePrompt}: `;
    });
  };

  const submitMemoryWallPost = async () => {
    if (isSubmittingMemoryWallPost) return;
    if ((!memoryWallText.trim() && memoryWallFiles.length === 0) || !activeCommunity?.id) return;
    try {
      setIsSubmittingMemoryWallPost(true);
      const formData = new FormData();
      if (memoryWallText.trim()) formData.append("content", memoryWallText.trim());
      const postSourceLabel = getCurrentVinePostSource();
      if (postSourceLabel) formData.append("post_source_label", postSourceLabel);
      const clientRequestId =
        memoryWallRequestIdRef.current || createClientRequestId("community-memory-wall");
      memoryWallRequestIdRef.current = clientRequestId;
      formData.append("client_request_id", clientRequestId);
      memoryWallFiles.forEach((file) => formData.append("images", file));

      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/memory-wall`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const responsePost = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(responsePost.message || "Failed to post to Memory Wall");
        return;
      }
      const data =
        postSourceLabel && !responsePost?.post_source_label
          ? { ...responsePost, post_source_label: postSourceLabel }
          : responsePost;
      setMemoryWallText("");
      setMemoryWallFiles([]);
      setMemoryWallPreviews([]);
      if (memoryWallFileInputRef.current) {
        memoryWallFileInputRef.current.value = "";
      }
      setMemoryWallPosts((prev) => mergePostIntoList(prev, data));
      setPosts((prev) => mergePostIntoList(prev, data));
      memoryWallRequestIdRef.current = "";
      memoryWallFingerprintRef.current = "";
    } catch {
      alert("Failed to post to Memory Wall");
    } finally {
      setIsSubmittingMemoryWallPost(false);
    }
  };

  const createAssignment = async () => {
    if (!activeCommunity?.id || !assignmentTitle.trim()) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      alert("Only community owner can create assignments");
      return;
    }
    try {
      const formData = new FormData();
      formData.append("title", assignmentTitle.trim());
      formData.append("instructions", assignmentInstructions.trim());
      formData.append("assignment_type", assignmentType);
      formData.append("due_at", buildDateTimeFromLocalInput(assignmentDueAt));
      formData.append("points", String(Number(assignmentPoints || 100)));
      formData.append("rubric", assignmentRubric.trim());
      if (assignmentFile) formData.append("assignment_file", assignmentFile);

      setAssignmentFile(null);
      if (assignmentFileInputRef.current) {
        assignmentFileInputRef.current.value = "";
      }

      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/assignments`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to create assignment");
        return;
      }
      setAssignmentTitle("");
      setAssignmentInstructions("");
      setAssignmentType("theory");
      setAssignmentDueAt("");
      setAssignmentPoints(100);
      setAssignmentRubric("");
      setAssignmentFile(null);
      setIsAssignmentStudioOpen(false);
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      showSessionCreateNotice("Assignment created. Learners can now see it under Assignments.");
    } catch {
      alert("Failed to create assignment");
    }
  };

  const addPracticalSubmissionFiles = (assignmentId, fileList) => {
    const incomingFiles = Array.from(fileList || []).filter(Boolean);
    if (!assignmentId || incomingFiles.length === 0) return;
    setSubmissionFiles((prev) => {
      const currentFiles = Array.isArray(prev[assignmentId]) ? prev[assignmentId] : [];
      const seen = new Set(
        currentFiles.map((file) => `${file.name || ""}:${file.size || 0}:${file.lastModified || 0}`)
      );
      const merged = [...currentFiles];
      incomingFiles.forEach((file) => {
        const key = `${file.name || ""}:${file.size || 0}:${file.lastModified || 0}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(file);
        }
      });
      return { ...prev, [assignmentId]: merged.slice(0, 10) };
    });
  };

  const submitAssignment = async (assignmentId, assignmentTypeValue = "theory") => {
    if (!activeCommunity?.id || !assignmentId) return;
    const text = String(submissionDrafts[assignmentId] || savedDraftsMap[assignmentId] || "").trim();
    const files = Array.isArray(submissionFiles[assignmentId]) ? submissionFiles[assignmentId] : [];
    const isPractical = String(assignmentTypeValue || "theory").toLowerCase() === "practical";
    if (!text && files.length === 0) {
      showCommunitySuccessModal(
        isPractical ? "Attach your practical files first" : "Write your answer first",
        isPractical
          ? "Attach one or more files before submitting this practical assignment."
          : "Add your answer before submitting this assignment.",
        { kicker: "Heads up", tone: "warning" }
      );
      return;
    }
    try {
      const formData = new FormData();
      formData.append("assignment_type", isPractical ? "practical" : "theory");
      if (text) formData.append("content", text);
      if (isPractical && files.length > 0) {
        files.forEach((file) => formData.append("submission_files", file));
      }
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submissions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to submit assignment");
        return;
      }
      setSubmissionDrafts((prev) => ({ ...prev, [assignmentId]: "" }));
      setSavedDraftsMap((prev) => ({ ...prev, [assignmentId]: "" }));
      setSubmissionFiles((prev) => ({ ...prev, [assignmentId]: [] }));
      showCommunitySuccessModal(
        isPractical ? "Practical files uploaded" : "Assignment submitted",
        isPractical
          ? "Your files were uploaded successfully and are ready for the class owner to review."
          : "Your work is now safely in and ready for the class owner to review.",
        isPractical
          ? {
              details: [
                {
                  label: "Files received",
                  value: `${files.length} file${files.length === 1 ? "" : "s"}`,
                },
                {
                  label: "Upload",
                  value: files.map((file) => file.name).filter(Boolean).join(", "),
                },
              ],
            }
          : undefined
      );
      try {
        await loadCommunityDetail(activeCommunity.slug, topicFilter);
      } catch (refreshError) {
        console.error("Refresh assignments after submission failed:", refreshError);
      }
    } catch {
      alert("Failed to submit assignment");
    }
  };

  const saveAssignmentDraft = async (assignmentId) => {
    if (!activeCommunity?.id || !assignmentId) return;
    const text = String(submissionDrafts[assignmentId] || "").trim();
    if (!text) {
      showCommunitySuccessModal(
        "Write your answer first",
        "Add your answer before saving this draft.",
        { kicker: "Heads up", tone: "warning" }
      );
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/draft`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ content: text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to save draft");
        return;
      }
      setSavedDraftsMap((prev) => ({ ...prev, [assignmentId]: text }));
      showCommunitySuccessModal(
        "Draft saved",
        "Your work is safely saved. You can come back and finish it anytime."
      );
    } catch {
      alert("Failed to save draft");
    }
  };

  const deleteAssignment = async (assignment) => {
    const assignmentId = Number(
      typeof assignment === "object" && assignment !== null ? assignment.id : assignment
    );
    if (!activeCommunity?.id || !assignmentId) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      alert("Only community owner can delete assignments");
      return;
    }
    setAssignmentDeleteTarget({
      id: assignmentId,
      title:
        typeof assignment === "object" && assignment !== null
          ? String(assignment.title || "").trim()
          : "",
    });
  };

  const confirmDeleteAssignment = async () => {
    const assignmentId = Number(assignmentDeleteTarget?.id || 0);
    if (!activeCommunity?.id || !assignmentId) {
      setAssignmentDeleteTarget(null);
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to delete assignment");
        return;
      }
      if (Number(selectedAssignmentId) === Number(assignmentId)) {
        setSelectedAssignmentId(null);
        setAssignmentSubmissions([]);
        setAssignmentSubmissionReaderIndex(0);
        setGradingDrafts({});
      }
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      setAssignmentDeleteTarget(null);
      showSessionCreateNotice("Assignment deleted. It has been removed from the class.");
    } catch {
      alert("Failed to delete assignment");
    }
  };

  const downloadPracticalSubmissionFile = async ({
    assignmentId,
    fileId = null,
    submissionId = null,
    fileName = "submitted-file",
  }) => {
    if (!activeCommunity?.id || !assignmentId || (!fileId && !submissionId)) return;
    const downloadKey = fileId ? `file-${fileId}` : `submission-${submissionId}`;
    if (downloadingSubmissionFileKey === downloadKey) return;
    setDownloadingSubmissionFileKey(downloadKey);

    try {
      const endpoint = fileId
        ? `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submission-files/${fileId}/download`
        : `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submissions/${submissionId}/attachment/download`;
      const res = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showCommunitySuccessModal(
          "Download unavailable",
          data.message || "The submitted file could not be downloaded.",
          { kicker: "File not downloaded", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = String(fileName || "submitted-file");
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      showCommunitySuccessModal(
        "Download failed",
        "The submitted file could not be downloaded. Please try again.",
        { kicker: "Connection interrupted", tone: "warning", buttonLabel: "Close" }
      );
    } finally {
      setDownloadingSubmissionFileKey("");
    }
  };

  const downloadPracticalSubmissionArchive = async ({ assignmentId, submissionId, learnerName }) => {
    if (!activeCommunity?.id || !assignmentId || !submissionId) return;
    const downloadKey = `archive-${submissionId}`;
    if (downloadingSubmissionFileKey === downloadKey) return;
    setDownloadingSubmissionFileKey(downloadKey);

    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submissions/${submissionId}/files/archive`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showCommunitySuccessModal(
          "Archive unavailable",
          data.message || "The learner's submitted files could not be packaged.",
          { kicker: "ZIP not downloaded", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }

      const safeLearnerName = String(learnerName || "learner-submission")
        .replace(/[\\/:*?"<>|]/g, "-")
        .split("")
        .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
        .join("")
        .trim()
        .replace(/\.zip$/i, "") || "learner-submission";
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `${safeLearnerName}.zip`;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      showCommunitySuccessModal(
        "Download failed",
        "The ZIP archive could not be downloaded. Please try again.",
        { kicker: "Connection interrupted", tone: "warning", buttonLabel: "Close" }
      );
    } finally {
      setDownloadingSubmissionFileKey("");
    }
  };

  const requestPracticalSubmissionFileDelete = ({
    assignmentId,
    fileId = null,
    submissionId = null,
    fileName = "this file",
    ownerView = false,
  }) => {
    if (!activeCommunity?.id || !assignmentId || (!fileId && !submissionId)) return;
    setSubmissionFileDeleteTarget({ assignmentId, fileId, submissionId, fileName, ownerView });
  };

  const confirmDeletePracticalSubmissionFile = async () => {
    const target = submissionFileDeleteTarget;
    if (!activeCommunity?.id || !target?.assignmentId || (!target.fileId && !target.submissionId)) {
      setSubmissionFileDeleteTarget(null);
      return;
    }
    const deleteKey = target.fileId ? `file-${target.fileId}` : `submission-${target.submissionId}`;
    setDeletingSubmissionFileKey(deleteKey);
    try {
      const endpoint = target.fileId
        ? `${API}/api/vine/communities/${activeCommunity.id}/assignments/${target.assignmentId}/submission-files/${target.fileId}`
        : `${API}/api/vine/communities/${activeCommunity.id}/assignments/${target.assignmentId}/submissions/${target.submissionId}/attachment`;
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to delete file");
        return;
      }
      setSubmissionFileDeleteTarget(null);
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      if (target.ownerView || Number(selectedAssignmentId) === Number(target.assignmentId)) {
        await loadAssignmentSubmissions(target.assignmentId);
      }
      showSessionCreateNotice("File removed. The rest of the learner's submission is unchanged.");
    } catch {
      alert("Failed to delete file");
    } finally {
      setDeletingSubmissionFileKey("");
    }
  };

  const deleteAssignmentSubmission = async (assignmentId, submission) => {
    const submissionId = Number(submission?.id || 0);
    if (!activeCommunity?.id || !assignmentId || !submissionId) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      alert("Only community owner can delete submissions");
      return;
    }
    const learnerName = submission?.display_name || submission?.username || "this learner";
    const confirmed = window.confirm(`Delete ${learnerName}'s submission? This will remove their answer and uploaded files.`);
    if (!confirmed) return;

    setDeletingSubmissionId(submissionId);
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/submissions/${submissionId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to delete submission");
        return;
      }

      setAssignmentSubmissions((prev) => prev.filter((s) => Number(s.id) !== submissionId));
      setGradingDrafts((prev) => {
        const next = { ...prev };
        delete next[submissionId];
        return next;
      });
      setAssignments((prev) =>
        sortCommunityAssignments(
          prev.map((row) =>
            Number(row.id) === Number(assignmentId)
              ? { ...row, submission_count: Math.max(0, Number(row.submission_count || 0) - 1) }
              : row
          )
        )
      );
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      await loadAssignmentSubmissions(assignmentId);
      showSessionCreateNotice("Submission deleted. The learner can submit again if the assignment is still open.");
    } catch {
      alert("Failed to delete submission");
    } finally {
      setDeletingSubmissionId(null);
    }
  };

  const gradeSubmission = async (submissionId) => {
    if (!activeCommunity?.id || !submissionId) return;
    if (Number(gradingSubmissionRequestRef.current) === Number(submissionId)) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      showCommunitySuccessModal(
        "Grade not saved",
        "Only the community owner can finalize assignment grades.",
        { kicker: "Permission required", tone: "warning", buttonLabel: "Close" }
      );
      return;
    }
    const draft = gradingDrafts[submissionId] || {};
    const submission = assignmentSubmissions.find((row) => Number(row.id) === Number(submissionId));
    const assignment = assignments.find((row) => Number(row.id) === Number(submission?.assignment_id || selectedAssignmentId));
    const wasFinalized =
      Boolean(submission?.graded_at) ||
      (submission?.score !== null && submission?.score !== undefined) ||
      ["graded", "needs_revision", "missing"].includes(String(submission?.status || "").toLowerCase());
    gradingSubmissionRequestRef.current = submissionId;
    setGradingSubmissionId(submissionId);
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/submissions/${submissionId}/grade`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          score: draft.score,
          feedback: draft.feedback,
          status: draft.status || "graded",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCommunitySuccessModal(
          "Grade not saved",
          data.message || "The grade could not be saved.",
          { kicker: "Review required", tone: "warning", buttonLabel: "Review grade" }
        );
        return;
      }
      setAssignmentSubmissions((prev) =>
        prev.map((s) =>
          s.id === submissionId
            ? {
                ...s,
                score: draft.score === "" || draft.score === null || draft.score === undefined ? null : Number(draft.score),
                feedback: draft.feedback || "",
                status: draft.status || "graded",
                graded_at: new Date().toISOString(),
              }
            : s
          )
      );
      const scoreLabel = draft.score === "" || draft.score === null || draft.score === undefined
        ? "No numeric score"
        : `${draft.score}${Number(assignment?.points) > 0 ? ` / ${assignment.points}` : ""}`;
      showCommunitySuccessModal(
        wasFinalized ? "Grade updated" : "Grade saved and learner locked",
        wasFinalized
          ? "The revised grade is live. The learner's submission remains locked."
          : "The learner has been graded. No further files or resubmissions can be added to this assignment.",
        {
          kicker: wasFinalized ? "Assessment revised" : "Assessment finalized",
          buttonLabel: "Done",
          details: [
            { label: "Learner", value: submission?.display_name || submission?.username || "Learner" },
            { label: "Score", value: scoreLabel },
            { label: "Status", value: String(draft.status || "graded").replace(/_/g, " ") },
          ],
        }
      );
      if (selectedAssignmentId) {
        await loadAssignmentSubmissions(selectedAssignmentId);
      }
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
    } catch {
      showCommunitySuccessModal(
        "Grade not saved",
        "The grade could not be saved. Please check the connection and try again.",
        { kicker: "Connection interrupted", tone: "warning", buttonLabel: "Review grade" }
      );
    } finally {
      gradingSubmissionRequestRef.current = null;
      setGradingSubmissionId(null);
    }
  };

  const exportGradebookCsv = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/gradebook?format=csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        alert("Failed to export CSV");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `community-${activeCommunity.id}-gradebook.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("Failed to export CSV");
    }
  };

  const exportGradebookPdf = async () => {
    if (!activeCommunity?.id || !gradebookPdfAssignmentId || isExportingGradebookPdf) return;
    const selectedAssignment = assignments.find(
      (assignment) => String(assignment.id) === String(gradebookPdfAssignmentId)
    );
    const query = gradebookPdfAssignmentId === "all"
      ? ""
      : `?assignment_id=${encodeURIComponent(gradebookPdfAssignmentId)}`;
    setIsExportingGradebookPdf(true);
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/gradebook${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        alert("Failed to export PDF");
        return;
      }
      const rows = await res.json().catch(() => []);
      const { jsPDF, autoTable } = await loadPdfTools();
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const safeRows = Array.isArray(rows) ? rows : [];
      const grouped = safeRows.reduce((acc, row) => {
        const key = String(row.assignment_id || "0");
        if (!acc[key]) acc[key] = [];
        acc[key].push(row);
        return acc;
      }, {});
      const sections = Object.values(grouped);

      const pageWidth = doc.internal.pageSize.getWidth();
      doc.setFontSize(14);
      doc.setTextColor(6, 78, 59);
      doc.text("ST. PHILLIPS EQUATORIAL SECONDARY SCHOOL", pageWidth / 2, 26, { align: "center" });
      doc.setFontSize(9);
      doc.setTextColor(30, 64, 175);
      doc.text("info@stphillipsequatorial.com", pageWidth / 2, 40, { align: "center" });
      doc.setDrawColor(167, 243, 208);
      doc.line(40, 48, pageWidth - 40, 48);
      doc.setTextColor(15, 23, 42);
      doc.setFontSize(12);
      doc.text(`${activeCommunity?.name || "Community"} — Gradebook`, 40, 62);
      let gradebookBodyStartY = 80;
      if (selectedAssignment) {
        doc.setFontSize(9);
        doc.setTextColor(71, 85, 105);
        const selectedTitleLines = doc.splitTextToSize(
          `Selected assignment: ${selectedAssignment.title}`,
          pageWidth - 80
        );
        doc.text(selectedTitleLines, 40, 74);
        gradebookBodyStartY = 74 + (selectedTitleLines.length * 10) + 8;
      }

      if (sections.length === 0) {
        doc.setFontSize(11);
        doc.text("No gradebook records available.", 40, gradebookBodyStartY);
      } else {
        let cursorY = gradebookBodyStartY;
        sections.forEach((group, index) => {
          const first = group[0] || {};
          const assignmentTitle = first.assignment_title || `Assignment ${first.assignment_id || ""}`;
          const dueText = first.assignment_due_at
            ? new Date(first.assignment_due_at).toLocaleString()
            : "No due date";
          const pointsText = first.assignment_points ?? "-";
          const submittedLearners = group
            .filter((r) => r.submission_id !== null && r.submission_id !== undefined)
            .map((r) => r.learner_display_name || r.learner_username || "Unknown");
          const missingLearners = group
            .filter((r) => r.submission_id === null || r.submission_id === undefined)
            .map((r) => r.learner_display_name || r.learner_username || "Unknown");

          if (index > 0) {
            doc.addPage();
            const nextPageWidth = doc.internal.pageSize.getWidth();
            doc.setFontSize(14);
            doc.setTextColor(6, 78, 59);
            doc.text("ST. PHILLIPS EQUATORIAL SECONDARY SCHOOL", nextPageWidth / 2, 26, { align: "center" });
            doc.setFontSize(9);
            doc.setTextColor(30, 64, 175);
            doc.text("info@stphillipsequatorial.com", nextPageWidth / 2, 40, { align: "center" });
            doc.setDrawColor(167, 243, 208);
            doc.line(40, 48, nextPageWidth - 40, 48);
            doc.setTextColor(15, 23, 42);
            cursorY = 66;
          }

          doc.setFontSize(11);
          doc.text(`Assignment: ${assignmentTitle}`, 40, cursorY);
          doc.setFontSize(9);
          doc.text(`Due: ${dueText}   •   Points: ${pointsText}`, 40, cursorY + 14);

          autoTable(doc, {
            startY: cursorY + 22,
            head: [["Learner", "Score", "Status", "Submitted", "Graded"]],
            body: group.map((r) => {
              const hasSubmission = r.submission_id !== null && r.submission_id !== undefined;
              const dueAt = r.assignment_due_at ? new Date(r.assignment_due_at) : null;
              const deadlinePassed = dueAt && !Number.isNaN(dueAt.getTime()) && dueAt.getTime() < Date.now();
              const submittedText = hasSubmission
                ? (r.submitted_at ? new Date(r.submitted_at).toLocaleString() : "-")
                : (deadlinePassed ? "Missed assignment" : "-");
              const gradedText = r.graded_at
                ? new Date(r.graded_at).toLocaleString()
                : (!hasSubmission && deadlinePassed ? "Ungraded" : "Pending");
              const statusText = hasSubmission
                ? (r.submission_status || "pending")
                : (deadlinePassed ? "missing" : "pending");

              return [
                r.learner_display_name || r.learner_username || "",
                r.submission_score ?? "-",
                statusText,
                submittedText,
                gradedText,
              ];
            }),
            styles: { fontSize: 8, cellPadding: 4 },
            headStyles: { fillColor: [6, 95, 70] },
          });

          const tableEndY = doc.lastAutoTable?.finalY || (cursorY + 22);
          const totalLearners = group.length;
          const submittedCount = submittedLearners.length;
          const missingCount = missingLearners.length;
          doc.setFontSize(8);
          doc.text(
            `Class stats — Total learners: ${totalLearners} | Submitted: ${submittedCount} | Never submitted: ${missingCount}`,
            40,
            tableEndY + 14
          );
          const submittedText = `Submitted by: ${submittedLearners.length ? submittedLearners.join(", ") : "None"}`;
          const missedText = `Never submitted: ${missingLearners.length ? missingLearners.join(", ") : "None"}`;
          const submittedLines = doc.splitTextToSize(submittedText, 515);
          const missedLines = doc.splitTextToSize(missedText, 515);
          doc.text(submittedLines, 40, tableEndY + 28);
          doc.text(missedLines, 40, tableEndY + 28 + (submittedLines.length * 10));
        });
      }
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    } catch {
      alert("Failed to export PDF");
    } finally {
      setIsExportingGradebookPdf(false);
    }
  };

  const exportSubmittedWorkPdf = async (assignment) => {
    if (!activeCommunity?.id || !assignment?.id) return;
    if (String(activeCommunity?.viewer_role || "").toLowerCase() !== "owner") {
      alert("Only community owner can export submitted work");
      return;
    }
    if (String(assignment.assignment_type || "theory").toLowerCase() !== "theory") {
      alert("Submitted work PDF is available for theory assignments only");
      return;
    }
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignment.id}/submissions`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        alert("Failed to load submissions");
        return;
      }
      const rows = await res.json().catch(() => []);
      const submissions = Array.isArray(rows) ? rows : [];
      const { jsPDF, autoTable } = await loadPdfTools();
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();
      const drawSchoolHeader = () => {
        doc.setFontSize(14);
        doc.setTextColor(6, 78, 59);
        doc.text("ST. PHILLIPS EQUATORIAL SECONDARY SCHOOL", pageWidth / 2, 24, { align: "center" });
        doc.setFontSize(9);
        doc.setTextColor(30, 64, 175);
        doc.text("info@stphillipsequatorial.com", pageWidth / 2, 38, { align: "center" });
        doc.setDrawColor(167, 243, 208);
        doc.line(40, 46, pageWidth - 40, 46);
        doc.setTextColor(15, 23, 42);
      };

      if (submissions.length === 0) {
        drawSchoolHeader();
        doc.setFontSize(13);
        doc.text(`${assignment.title || "Assignment"} — Submitted Work`, pageWidth / 2, 66, { align: "center" });
        doc.setFontSize(11);
        doc.text("No submissions yet.", 40, 96);
      } else {
        submissions.forEach((s, idx) => {
          if (idx > 0) doc.addPage();
          drawSchoolHeader();
          doc.setFontSize(13);
          doc.text(`${assignment.title || "Assignment"} — Submitted Work`, pageWidth / 2, 62, { align: "center" });
          doc.setFontSize(10);
          doc.text(`Learner: ${s.display_name || s.username || "Unknown"} (@${s.username || "-"})`, 40, 86);
          doc.text(`Submitted: ${s.submitted_at ? new Date(s.submitted_at).toLocaleString() : "-"}`, 40, 102);
          doc.text(`Score: ${s.score === null || s.score === undefined ? "Pending" : s.score}`, 40, 118);
          doc.text(`Status: ${s.status || "submitted"}`, 40, 134);
          autoTable(doc, {
            startY: 150,
            head: [["Submitted Work"]],
            body: [[String(s.content || "No written content submitted.")]],
            styles: { fontSize: 10, cellPadding: 8, valign: "top" },
            headStyles: { fillColor: [6, 95, 70] },
            bodyStyles: { minCellHeight: 330 },
          });
          const tableEndY = doc.lastAutoTable?.finalY || 500;
          doc.setFontSize(10);
          doc.text("Teacher Comment:", 40, tableEndY + 20);
          const feedbackText = String(s.feedback || "").trim() || "No comment.";
          const feedbackLines = doc.splitTextToSize(feedbackText, pageWidth - 80);
          doc.setFontSize(9);
          doc.text(feedbackLines, 40, tableEndY + 36);
        });
      }

      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    } catch {
      alert("Failed to export submitted work");
    }
  };

  const markAnnouncementRead = (postId) => {
    if (!activeCommunity?.id || !currentUser?.id || !postId) return;
    const next = { ...seenAnnouncementIds, [postId]: Date.now() };
    setSeenAnnouncementIds(next);
    try {
      const key = `vine_announcements_seen_${currentUser.id}_${activeCommunity.id}`;
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // no-op
    }
  };

  const createAnnouncement = async () => {
    if (!activeCommunity?.id || !announcementText.trim()) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") {
      alert("Only the community owner can create announcements");
      return;
    }
    try {
      const formData = new FormData();
      formData.append("content", announcementText.trim());
      formData.append("community_id", String(activeCommunity.id));

      const postRes = await fetch(`${API}/api/vine/posts`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const postData = await postRes.json().catch(() => ({}));
      if (!postRes.ok || !postData?.id) {
        alert(postData.message || "Failed to create announcement");
        return;
      }

      const pinRes = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/posts/${postData.id}/pin`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!pinRes.ok) {
        alert("Announcement posted, but failed to pin.");
      }
      setAnnouncementText("");
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
    } catch {
      alert("Failed to create announcement");
    }
  };

  const toDatetimeLocalValue = (value) => {
    if (!value) return "";
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  };

  const extendAssignmentDeadline = async (assignmentId, options = {}) => {
    if (!activeCommunity?.id || !assignmentId) return;
    const resurrect = options.resurrect === true;
    const nextDueAt = buildDateTimeFromLocalInput(deadlineEdits[assignmentId]);
    if (!nextDueAt) {
      alert("Pick a new deadline first");
      return;
    }
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignmentId}/deadline`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ due_at: nextDueAt, ...(resurrect ? { resurrect: true } : {}) }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || (resurrect ? "Failed to resurrect deadline" : "Failed to extend deadline"));
        return;
      }
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      alert(resurrect ? "Deadline resurrected" : "Deadline extended");
    } catch {
      alert(resurrect ? "Failed to resurrect deadline" : "Failed to extend deadline");
    }
  };

  const postLibraryDocument = async ({ file, title, folderPath }) => {
    const formData = new FormData();
    formData.append("title", title);
    formData.append("folder_path", folderPath || "");
    formData.append("library_file", file);
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/library`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Failed to upload document");
    return data;
  };

  const uploadLibraryFile = async () => {
    if (!activeCommunity?.id || isUploadingLibraryFile) return;
    if (!libraryTitle.trim() || !libraryFile) {
      alert("Add a title and choose a document");
      return;
    }
    const documentMeta = getLibraryDocumentMeta(libraryFile, false);
    if (!documentMeta) {
      alert("Choose a PDF, Word document, or Excel spreadsheet");
      return;
    }
    if (Number(libraryFile.size || 0) > LIBRARY_DOCUMENT_MAX_BYTES) {
      alert("Library documents can be up to 15 MB each");
      return;
    }
    const uploadedTitle = libraryTitle.trim();
    const uploadedFileName = String(libraryFile.name || `Document.${documentMeta.extension}`);
    setIsUploadingLibraryFile(true);
    try {
      await postLibraryDocument({
        file: libraryFile,
        title: uploadedTitle,
        folderPath: libraryFolderPath,
      });
      setLibraryTitle("");
      setLibraryFile(null);
      if (libraryFileInputRef.current) libraryFileInputRef.current.value = "";
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      showCommunitySuccessModal(
        "Document posted",
        `“${uploadedTitle}” is now in the community Library and available for learners to view or download.`,
        {
          kicker: "Library updated",
          buttonLabel: "Done",
          details: [
            { label: "File name", value: uploadedFileName },
            { label: "Document type", value: documentMeta.label },
            { label: "Folder", value: libraryFolderPath || "Root shelf" },
            { label: "Access", value: "Available to learners" },
          ],
        }
      );
    } catch (error) {
      alert(error?.message || "Failed to upload document");
    } finally {
      setIsUploadingLibraryFile(false);
    }
  };

  const selectLibraryFolderFiles = (fileList) => {
    const selectedFiles = Array.from(fileList || []);
    if (selectedFiles.length === 0) {
      setLibraryFolderFiles([]);
      return;
    }

    const supportedFiles = selectedFiles.filter((file) => {
      const documentMeta = getLibraryDocumentMeta(file, false);
      return documentMeta && Number(file.size || 0) <= LIBRARY_DOCUMENT_MAX_BYTES;
    });
    const totalBytes = supportedFiles.reduce((sum, file) => sum + Number(file.size || 0), 0);
    if (supportedFiles.length === 0) {
      alert("That folder has no supported PDF, Word, or Excel documents under 15 MB");
      setLibraryFolderFiles([]);
      return;
    }
    if (supportedFiles.length > LIBRARY_FOLDER_MAX_FILES) {
      alert(`Choose a folder with no more than ${LIBRARY_FOLDER_MAX_FILES} supported documents`);
      setLibraryFolderFiles([]);
      return;
    }
    if (totalBytes > LIBRARY_FOLDER_MAX_BYTES) {
      alert("A folder upload can contain up to 200 MB of supported documents");
      setLibraryFolderFiles([]);
      return;
    }

    setLibraryFolderFiles(supportedFiles);
    setLibraryFolderUploadProgress({ completed: 0, total: supportedFiles.length });
  };

  const uploadLibraryFolder = async () => {
    if (!activeCommunity?.id || isUploadingLibraryFile || libraryFolderFiles.length === 0) return;
    const entries = buildLibraryFolderUploadEntries(libraryFolderFiles, libraryFolderPath);
    const firstRelativePath = String(libraryFolderFiles[0]?.webkitRelativePath || "");
    const selectedFolderName = firstRelativePath.split("/").filter(Boolean)[0] || "Folder";
    const failures = [];
    let uploadedCount = 0;

    setIsUploadingLibraryFile(true);
    setLibraryFolderUploadProgress({ completed: 0, total: entries.length });
    for (const entry of entries) {
      try {
        await postLibraryDocument({
          file: entry.file,
          title: entry.title,
          folderPath: entry.folderPath,
        });
        uploadedCount += 1;
      } catch (error) {
        failures.push({ name: entry.file?.name || entry.title, message: error?.message });
      } finally {
        setLibraryFolderUploadProgress((current) => ({
          ...current,
          completed: current.completed + 1,
        }));
      }
    }

    try {
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      if (uploadedCount > 0) {
        setLibraryFolderFiles([]);
        if (libraryFolderInputRef.current) libraryFolderInputRef.current.value = "";
        showCommunitySuccessModal(
          failures.length > 0 ? "Folder partly uploaded" : "Folder posted",
          failures.length > 0
            ? `${uploadedCount} documents were added. ${failures.length} could not be uploaded.`
            : `“${selectedFolderName}” is now available in the community Library.`,
          {
            kicker: "Library updated",
            buttonLabel: "Done",
            details: [
              { label: "Documents added", value: String(uploadedCount) },
              { label: "Destination", value: libraryFolderPath || "Root shelf" },
              { label: "Access", value: "Available to learners" },
            ],
          }
        );
      } else {
        alert(failures[0]?.message || "No documents could be uploaded");
      }
    } finally {
      setIsUploadingLibraryFile(false);
    }
  };

  const moveLibraryItem = async (item, nextFolderPath) => {
    if (!activeCommunity?.id || !item?.id || movingLibraryItemId) return;
    const currentFolderPath = getLibraryItemFolderPath(item);
    if (currentFolderPath === nextFolderPath) return;

    setMovingLibraryItemId(Number(item.id));
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/library/${item.id}/folder`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ folder_path: nextFolderPath }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Failed to move document");
      setLibraryItems((current) =>
        current.map((row) =>
          Number(row.id) === Number(item.id)
            ? { ...row, folder_path: data.folder_path || "" }
            : row
        )
      );
    } catch (error) {
      alert(error?.message || "Failed to move document");
    } finally {
      setMovingLibraryItemId(null);
    }
  };

  const selectLibrarySupportFile = (file) => {
    if (!file) return false;
    const supportMeta = getLibrarySupportMeta(file);
    if (!supportMeta) {
      alert("Choose a ZIP, 7Z, or RAR compressed folder");
      return false;
    }
    if (Number(file.size || 0) > LIBRARY_SUPPORT_MAX_BYTES) {
      alert("Support files can be up to 200 MB");
      return false;
    }
    setLibrarySupportFile(file);
    setLibrarySupportTitle((current) => {
      if (current.trim()) return current;
      return String(file.name || "Support files")
        .replace(/\.(zip|7z|rar)$/i, "")
        .replace(/[_-]+/g, " ")
        .trim()
        .slice(0, 180) || "Support files";
    });
    return true;
  };

  const pasteLibrarySupportFile = (event) => {
    const file = Array.from(event.clipboardData?.files || [])[0] || null;
    if (!file) return;
    event.preventDefault();
    selectLibrarySupportFile(file);
  };

  const dropLibrarySupportFile = (event) => {
    event.preventDefault();
    const file = Array.from(event.dataTransfer?.files || [])[0] || null;
    if (file) selectLibrarySupportFile(file);
  };

  const uploadLibrarySupportFile = async () => {
    if (!activeCommunity?.id || isUploadingLibrarySupportFile) return;
    if (!librarySupportTitle.trim() || !librarySupportFile) {
      alert("Add a title and choose a compressed folder");
      return;
    }
    const supportMeta = getLibrarySupportMeta(librarySupportFile);
    if (!supportMeta) {
      alert("Choose a ZIP, 7Z, or RAR compressed folder");
      return;
    }
    const uploadedTitle = librarySupportTitle.trim();
    const uploadedFileName = String(librarySupportFile.name || `support-files.${supportMeta.extension}`);
    setIsUploadingLibrarySupportFile(true);
    try {
      const formData = new FormData();
      formData.append("title", uploadedTitle);
      formData.append("support_file", librarySupportFile);
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/library/support-files`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to upload support file");
        return;
      }
      setLibrarySupportTitle("");
      setLibrarySupportFile(null);
      if (librarySupportFileInputRef.current) librarySupportFileInputRef.current.value = "";
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
      showCommunitySuccessModal(
        "Support pack added",
        `“${uploadedTitle}” is now on the Support files shelf for community members to download.`,
        {
          kicker: "Library updated",
          buttonLabel: "Done",
          details: [
            { label: "Archive", value: uploadedFileName },
            { label: "Format", value: supportMeta.label },
            { label: "Access", value: "Available to community members" },
          ],
        }
      );
    } catch {
      alert("Failed to upload support file");
    } finally {
      setIsUploadingLibrarySupportFile(false);
    }
  };

  const deleteLibraryItem = async (itemId) => {
    if (!activeCommunity?.id || !itemId) return;
    const ok = window.confirm("Remove this document from the library?");
    if (!ok) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/library/${itemId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        alert("Failed to remove document");
        return;
      }
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
    } catch {
      alert("Failed to remove document");
    }
  };

  const deleteLibrarySupportFile = async (itemId) => {
    if (!activeCommunity?.id || !itemId) return;
    const ok = window.confirm("Remove this support file from the library?");
    if (!ok) return;
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/library/support-files/${itemId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to remove support file");
        return;
      }
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
    } catch {
      alert("Failed to remove support file");
    }
  };

  const toggleAssignmentReview = async (assignmentId, options = {}) => {
    if (!assignmentId) return;
    const viewerRole = String(activeCommunity?.viewer_role || "").toLowerCase();
    if (viewerRole !== "owner") return;
    if (Number(selectedAssignmentId) === Number(assignmentId)) {
      setSelectedAssignmentId(null);
      setAssignmentSubmissions([]);
      setAssignmentSubmissionReaderIndex(0);
      setGradingDrafts({});
      return;
    }
    setAssignmentSubmissionReaderIndex(0);
    setSelectedAssignmentId(assignmentId);
    await loadAssignmentSubmissions(assignmentId);
    if (options.scrollIntoView) {
      window.requestAnimationFrame(() => {
        document.getElementById(`assignment-${assignmentId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  };

  const selectAssignmentSubmissionPage = (assignmentId, nextIndex) => {
    setAssignmentSubmissionReaderIndex(Math.max(0, Number(nextIndex) || 0));
    window.requestAnimationFrame(() => {
      document
        .getElementById(`assignment-submission-reader-${assignmentId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const sendAssignmentReminder = async (assignment) => {
    if (!activeCommunity?.id || !assignment?.id) return;
    if (Number(remindingAssignmentId) === Number(assignment.id)) return;
    setRemindingAssignmentId(assignment.id);
    try {
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/assignments/${assignment.id}/reminders`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showCommunitySuccessModal(
          "Reminder not sent",
          data.message || "The reminder could not be sent.",
          { kicker: "Assignment command center", tone: "warning", buttonLabel: "Close" }
        );
        return;
      }
      const sentCount = Number(data.sent_count || 0);
      showCommunitySuccessModal(
        sentCount > 0 ? "Reminder sent" : "No reminder needed",
        sentCount > 0
          ? `${sentCount} ${sentCount === 1 ? "learner was" : "learners were"} notified about ${assignment.title || "this assignment"}.`
          : data.message || "Every learner has already submitted this assignment.",
        {
          kicker: "Assignment command center",
          buttonLabel: "Done",
          details: sentCount > 0
            ? [
                { label: "Assignment", value: assignment.title || "Untitled assignment" },
                { label: "Recipients", value: sentCount },
              ]
            : [],
        }
      );
      await loadCommunityDetail(activeCommunity.slug, topicFilter);
    } catch {
      showCommunitySuccessModal(
        "Reminder not sent",
        "The reminder could not be sent. Check the connection and try again.",
        { kicker: "Connection interrupted", tone: "warning", buttonLabel: "Close" }
      );
    } finally {
      setRemindingAssignmentId(null);
    }
  };

  const scheduleCommunityPost = async () => {
    if (!postText.trim() || !scheduledAt || !activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/scheduled-posts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          content: postText.trim(),
          run_at: scheduledAt,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to schedule post");
        return;
      }
      setPostText("");
      setScheduledAt("");
      loadScheduledPosts();
    } catch {
      alert("Failed to schedule post");
    }
  };

  const addRule = async () => {
    if (!newRule.trim() || !activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/rules`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ rule_text: newRule.trim(), sort_order: rules.length }),
    });
    if (!res.ok) return;
    setNewRule("");
    loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const removeRule = async (ruleId) => {
    if (!activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/rules/${ruleId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const addQuestion = async () => {
    if (!newQuestion.trim() || !activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/questions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ question_text: newQuestion.trim(), sort_order: questions.length }),
    });
    if (!res.ok) return;
    setNewQuestion("");
    loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const removeQuestion = async (questionId) => {
    if (!activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/questions/${questionId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const updateMemberRole = async (memberId, role) => {
    if (!activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/members/${memberId}/role`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ role }),
    });
    if (res.ok) loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const kickMember = async (memberId, username) => {
    if (!activeCommunity?.id || !memberId) return;
    const ok = window.confirm(`Remove @${username} from this community?`);
    if (!ok) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/members/${memberId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.message || "Failed to remove member");
      return;
    }
    loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const createEvent = async () => {
    if (!activeCommunity?.id || !eventTitle.trim() || !eventStartsAt) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: eventTitle.trim(),
        starts_at: eventStartsAt,
        location: eventLocation.trim(),
        description: eventDescription.trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.message || "Failed to create event");
      return;
    }
    setEventTitle("");
    setEventStartsAt("");
    setEventLocation("");
    setEventDescription("");
    loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const loadSessions = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => []);
      setSessions(Array.isArray(data) ? data : []);
    } catch {
      setSessions([]);
    }
  };

  const createSession = async () => {
    const todayDate = getTodayDateInputValue();
    const startsAt = buildDateTimeFromToday(todayDate, sessionStartsAt);
    const endsAt = sessionEndsAt ? buildDateTimeFromToday(todayDate, sessionEndsAt) : null;
    if (!activeCommunity?.id || !sessionTitle.trim() || !startsAt) return;
    if (endsAt && new Date(endsAt).getTime() < new Date(startsAt).getTime()) {
      alert("End time must be later than the start time.");
      return;
    }
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/sessions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: sessionTitle.trim(),
          starts_at: startsAt,
          ends_at: endsAt,
          notes: sessionNotes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to create class");
        return;
      }
      setSessionTitle("");
      setSessionStartsAt("");
      setSessionEndsAt("");
      setSessionNotes("");
      await loadSessions();
      showSessionCreateNotice("Class session created. Learners can now see it in Attendance.");
    } catch {
      alert("Failed to create class");
    }
  };

  const loadAttendance = async (sessionId) => {
    if (!activeCommunity?.id || !sessionId) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/sessions/${sessionId}/attendance`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => []);
      const rows = Array.isArray(data) ? data : [];
      setAttendanceRows(rows);
      const nextDrafts = {};
      for (const r of rows) {
        nextDrafts[r.user_id] = r.status || "absent";
      }
      setAttendanceDrafts(nextDrafts);
    } catch {
      setAttendanceRows([]);
      setAttendanceDrafts({});
    }
  };

  const loadAttendanceSummary = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/attendance/summary`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({ lessons_attended: 0 }));
      setAttendanceSummary({ lessons_attended: Number(data?.lessons_attended || 0) });
    } catch {
      setAttendanceSummary({ lessons_attended: 0 });
    }
  };

  const loadAttendanceRecords = async () => {
    if (!activeCommunity?.id) return;
    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/attendance/my-records`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({ lessons_attended: 0, lessons_missed: 0, rows: [] }));
      setAttendanceSummary({
        lessons_attended: Number(data?.lessons_attended || 0),
        lessons_missed: Number(data?.lessons_missed || 0),
      });
      setAttendanceRecords(Array.isArray(data?.rows) ? data.rows : []);
    } catch {
      setAttendanceRecords([]);
      setAttendanceSummary({ lessons_attended: 0, lessons_missed: 0 });
    }
  };

  const saveAttendance = async () => {
    if (!activeCommunity?.id || !selectedSessionId) return;
    if (isSelectedSessionClosed) {
      alert("This session has ended. Attendance is locked.");
      return;
    }
    try {
      const entries = Object.entries(attendanceDrafts).map(([user_id, status]) => ({
        user_id: Number(user_id),
        status,
      }));
      const res = await fetch(
        `${API}/api/vine/communities/${activeCommunity.id}/sessions/${selectedSessionId}/attendance/bulk`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ entries }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to save attendance");
        return;
      }
      await loadAttendance(selectedSessionId);
      await loadSessions();
      if (String(activeCommunity?.viewer_role || "").toLowerCase() === "moderator") {
        await loadAttendanceRecords();
      }
      alert("Attendance saved");
    } catch {
      alert("Failed to save attendance");
    }
  };

  const markAllPresent = () => {
    if (!attendanceRows.length) return;
    const next = {};
    for (const row of attendanceRows) next[row.user_id] = "present";
    setAttendanceDrafts(next);
  };

  const exportAttendanceCsv = () => {
    if (!selectedSessionId) return;
    const session = sessions.find((s) => Number(s.id) === Number(selectedSessionId));
    const header = ["display_name", "username", "role", "status"];
    const rows = attendanceRows.map((row) => [
      String(row.display_name || row.username || ""),
      String(row.username || ""),
      String(row.community_role || "member"),
      String(attendanceDrafts[row.user_id] || row.status || "absent"),
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeTitle = String(session?.title || "session").replace(/[^a-z0-9-_]+/gi, "_");
    a.download = `attendance_${safeTitle}_${selectedSessionId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAttendancePdf = async () => {
    if (!selectedSessionId) return;
    const session = sessions.find((s) => Number(s.id) === Number(selectedSessionId));
    const { jsPDF, autoTable } = await loadPdfTools();
    const doc = new jsPDF({ unit: "pt", format: "a4" });
    const normalizedRows = attendanceRows.filter(
      (row) => String(row.community_role || "").toLowerCase() !== "owner"
    );
    const withStatus = normalizedRows.map((row) => ({
      ...row,
      _status: String(attendanceDrafts[row.user_id] || row.status || "absent").toLowerCase(),
    }));
    const formatAttendanceStatus = (value) => {
      const normalized = String(value || "absent").toLowerCase();
      if (!normalized) return "Absent";
      return normalized.charAt(0).toUpperCase() + normalized.slice(1);
    };
    const presentRows = withStatus.filter((row) => row._status === "present");
    const lateRows = withStatus.filter((row) => row._status === "late");
    const excusedRows = withStatus.filter((row) => row._status === "excused");
    const absentRows = withStatus.filter((row) => row._status === "absent");
    const ownerRow = attendanceRows.find(
      (row) => String(row.community_role || "").toLowerCase() === "owner"
    );
    const teacherName = ownerRow?.display_name || ownerRow?.username || "Class Teacher";
    const moderatorName = currentUser?.display_name || currentUser?.username || "Moderator";
    const totalLearners = normalizedRows.length;
    const totalPresent = presentRows.length;
    const totalLate = lateRows.length;
    const totalExcused = excusedRows.length;
    const totalAbsent = absentRows.length;

    doc.setFontSize(16);
    doc.text("ST. PHILLIPS EQUATORIAL SECONDARY SCHOOL", 40, 42);
    doc.setFontSize(11);
    doc.text(`${activeCommunity?.name || "Community"} - Register`, 40, 62);
    doc.text(`Session: ${session?.title || "Untitled"}`, 40, 78);
    doc.text(`Date: ${session?.starts_at ? new Date(session.starts_at).toLocaleString() : ""}`, 40, 94);
    const signingBody = presentRows.map((row, idx) => [
      idx + 1,
      row.display_name || row.username || "",
      `@${row.username || ""}`,
      "Present",
      "__________________________",
    ]);

    autoTable(doc, {
      startY: 108,
      head: [["No", "Name", "Username", "Status", "Signature"]],
      body: signingBody.length ? signingBody : [["-", "No present learners to sign", "-", "-", "-"]],
      theme: "grid",
      styles: {
        fontSize: 10,
        cellPadding: 7,
        lineColor: [120, 120, 120],
        lineWidth: 0.6,
        textColor: [0, 0, 0],
      },
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        lineColor: [120, 120, 120],
        lineWidth: 0.6,
      },
      bodyStyles: { minCellHeight: 24 },
      columnStyles: {
        0: { cellWidth: 36, halign: "center" },
        3: { cellWidth: 68, halign: "center" },
        4: { cellWidth: 180 },
      },
    });

    const signTableEndY = doc.lastAutoTable?.finalY || 108;
    doc.setFontSize(12);
    doc.text("Follow-up List", 40, signTableEndY + 24);
    const followUpBody = withStatus
      .filter((row) => row._status !== "present")
      .map((row, idx) => [
        idx + 1,
        row.display_name || row.username || "",
        `@${row.username || ""}`,
        formatAttendanceStatus(row._status),
      ]);
    autoTable(doc, {
      startY: signTableEndY + 32,
      head: [["No", "Name", "Username", "Status"]],
      body: followUpBody.length ? followUpBody : [["-", "No follow-up needed", "-", "-"]],
      theme: "grid",
      styles: {
        fontSize: 10,
        cellPadding: 7,
        lineColor: [120, 120, 120],
        lineWidth: 0.6,
        textColor: [0, 0, 0],
      },
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        lineColor: [120, 120, 120],
        lineWidth: 0.6,
      },
      columnStyles: {
        0: { cellWidth: 36, halign: "center" },
        3: { cellWidth: 68, halign: "center" },
      },
    });

    const absentTableEndY = doc.lastAutoTable?.finalY || signTableEndY + 32;
    doc.setFontSize(11);
    doc.text(`Total learners (group members): ${totalLearners}`, 40, absentTableEndY + 26);
    doc.text(`Learners present: ${totalPresent}`, 40, absentTableEndY + 44);
    doc.text(`Learners late: ${totalLate}`, 40, absentTableEndY + 62);
    doc.text(`Learners excused: ${totalExcused}`, 40, absentTableEndY + 80);
    doc.text(`Learners absent: ${totalAbsent}`, 40, absentTableEndY + 98);
    doc.text(`Class teacher signature: ${teacherName} ____________________`, 40, absentTableEndY + 126);
    doc.text(`Moderator (${moderatorName}) signature: ____________________`, 40, absentTableEndY + 148);

    const blob = doc.output("blob");
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
  };

  const reportToMods = async (postId) => {
    if (!activeCommunity?.id) return;
    const reason = window.prompt("Report reason");
    if (!reason || !reason.trim()) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/reports`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ post_id: postId, reason: reason.trim() }),
    });
    if (res.ok) alert("Reported to group mods");
  };

  const updateReportStatus = async (reportId, status) => {
    if (!activeCommunity?.id) return;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/reports/${reportId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status }),
    });
    if (res.ok) loadReports();
  };

  const togglePin = async (post) => {
    if (!activeCommunity?.id) return;
    const isPinned = Number(post.is_community_pinned) === 1;
    const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}/posts/${post.id}/pin`, {
      method: isPinned ? "DELETE" : "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) loadCommunityDetail(activeCommunity.slug, topicFilter);
  };

  const deleteCommunity = async () => {
    if (!activeCommunity?.id) return;
    const canDeleteCommunity =
      String(activeCommunity?.viewer_role || "").toLowerCase() === "owner" ||
      isVineGuardianUser(currentUser);
    if (!canDeleteCommunity) {
      alert("Only the community owner or guardian can delete this community.");
      return;
    }
    const communityName = String(activeCommunity.name || "").trim();
    const typed = window.prompt(
      `This permanently deletes ${communityName || "this community"} and removes it from Vine. Type DELETE to continue.`
    );
    if (typed !== "DELETE") return;
    const secondCheck = window.confirm(
      `Delete ${communityName || "this community"} now? This removes posts, members, assignments, library items, and submissions.`
    );
    if (!secondCheck) return;

    try {
      const res = await fetch(`${API}/api/vine/communities/${activeCommunity.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to delete community");
        return;
      }
      setCommunities((prev) => prev.filter((community) => Number(community.id) !== Number(activeCommunity.id)));
      setActiveCommunity(null);
      setPosts([]);
      setMembers([]);
      setRules([]);
      setAssignments([]);
      setLibraryItems([]);
      showCommunitySuccessModal("Community deleted", "The community has been removed from Vine.");
      navigate("/vine/communities");
      await loadCommunities();
    } catch {
      alert("Failed to delete community");
    }
  };

  const isCommunityMod = ["owner", "moderator"].includes(String(activeCommunity?.viewer_role || "").toLowerCase());
  const isCommunityOwner = String(activeCommunity?.viewer_role || "").toLowerCase() === "owner";
  const isCommunityModerator = String(activeCommunity?.viewer_role || "").toLowerCase() === "moderator";
  const isVineGuardian = isVineGuardianUser(currentUser);
  const canDeleteCommunity = isCommunityOwner || isVineGuardian;
  const isCommunityMember = Number(activeCommunity?.is_member) === 1;
  const isAttendanceManager = ["owner", "moderator"].includes(String(activeCommunity?.viewer_role || "").toLowerCase());
  const attendanceSessionDate = getTodayDateInputValue();
  const attendanceSessionDateLabel = formatAttendanceSessionDate(attendanceSessionDate);
  const selectedSession = sessions.find((s) => Number(s.id) === Number(selectedSessionId));
  const isSelectedSessionClosed = Boolean(
    selectedSession?.ends_at &&
      !Number.isNaN(new Date(selectedSession.ends_at).getTime()) &&
      new Date(selectedSession.ends_at).getTime() <= nowMs
  );
  const showSidebarCreateCommunity =
    Boolean(siteVisuals?.create_community_enabled) &&
    !(activeCommunity?.id && activeTab === "announcements");
  const activeTabRequiresMembership = MEMBER_LOCKED_COMMUNITY_TABS.has(activeTab);
  const activeTabMembershipLabel = MEMBER_LOCKED_TAB_LABELS[activeTab] || "this community section";
  const showCommunityMembershipGate = Boolean(activeCommunity?.id) &&
    !isCommunityMember &&
    activeTabRequiresMembership &&
    (!isVineGuardian || activeTab === "eclass");
  const communityDescriptionPreview = getCommunityTeaser({
    ...activeCommunity,
    description: communityDescriptionDraft,
    join_policy: joinPolicy,
  });
  const communityAvatarPreviewSrc = communityAvatarPreviewUrl || toCommunityMediaUrl(activeCommunity?.avatar_url);
  const communityBannerPreviewSrc = communityBannerPreviewUrl || toCommunityMediaUrl(activeCommunity?.banner_url);
  const joinedCommunities = communities.filter((community) => Number(community?.is_member) === 1);
  const discoverCommunities = communities.filter((community) => Number(community?.is_member) !== 1);
  const communitySearchTerm = mobileCommunitySearch.trim().toLowerCase();
  const matchesMobileCommunitySearch = (community) => !communitySearchTerm || `${community.name || ""} ${community.description || ""}`.toLowerCase().includes(communitySearchTerm);
  const communityListSections = joinedCommunities.length
    ? [
        {
          key: "joined",
          title: "Your communities",
          subtitle: "The circles you already belong to.",
          items: joinedCommunities,
          emptyMessage: "",
        },
      ]
    : [];
  const shouldCollapseDiscoverCommunities = joinedCommunities.length > 0;
  const isDiscoverCommunityActive = discoverCommunities.some((community) => community?.slug === slug);
  const isDiscoverDrawerOpen =
    !shouldCollapseDiscoverCommunities || showDiscoverCommunities || isDiscoverCommunityActive || Boolean(communitySearchTerm);
  const discoverDrawerTitle = joinedCommunities.length ? "More communities to join" : "Communities networkwide";
  const discoverDrawerSubtitle = joinedCommunities.length
    ? "Shelved here are the other circles across Vine waiting for you."
    : "See every community available across Vine.";
  const discoverDrawerPreview = discoverCommunities.slice(0, 3);
  useEffect(() => {
    try {
      localStorage.setItem(
        COMMUNITY_DISCOVERY_DRAWER_STORAGE_KEY,
        showDiscoverCommunities ? "1" : "0"
      );
    } catch {
      // Ignore storage failures and keep the drawer working in-memory.
    }
  }, [showDiscoverCommunities]);
  const isLockedCommunityTab = (tabKey) =>
    Boolean(activeCommunity?.id) && !isCommunityMember && MEMBER_LOCKED_COMMUNITY_TABS.has(tabKey);
  const getCommunityTabClassName = (tabKey) =>
    [activeTab === tabKey ? "active" : "", isLockedCommunityTab(tabKey) ? "tab-locked" : ""].filter(Boolean).join(" ");
  const renderCommunityTabLabel = (tabKey, label) => {
    const showLock = isLockedCommunityTab(tabKey);
    return (
      <>
        <span>{label}</span>
        {showLock && (
          <span className="tab-lock-emoji" aria-hidden="true" title="Members only">
            🔒
          </span>
        )}
      </>
    );
  };
  const isAssignmentPastDue = (assignment) => {
    if (!assignment?.due_at) return false;
    const due = new Date(assignment.due_at);
    if (Number.isNaN(due.getTime())) return false;
    return due.getTime() < nowMs;
  };

  const formatAssignmentCreatedAt = (value) => {
    if (!value) return "Unknown";
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return "Unknown";
    return dt.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  const formatAssignmentCountdown = (dueAt) => {
    if (!dueAt) return "No deadline";
    const due = new Date(dueAt);
    if (Number.isNaN(due.getTime())) return "No deadline";
    const diff = due.getTime() - nowMs;
    if (diff <= 0) return "Deadline passed";
    const totalMinutes = Math.floor(diff / (60 * 1000));
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) return `${days}d ${hours}h remaining`;
    if (hours > 0) return `${hours}h ${minutes}m remaining`;
    return `${minutes}m remaining`;
  };

  const formatSubmissionRelativeTime = (value) => {
    if (!value) return "";
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return "";
    const diffMs = Date.now() - dt.getTime();
    const minuteMs = 60 * 1000;
    const hourMs = 60 * minuteMs;
    const dayMs = 24 * hourMs;
    if (diffMs < hourMs) {
      const mins = Math.max(1, Math.floor(diffMs / minuteMs));
      return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
    }
    if (diffMs < dayMs) {
      const hrs = Math.max(1, Math.floor(diffMs / hourMs));
      return `${hrs} ${hrs === 1 ? "hour" : "hours"} ago`;
    }
    const days = Math.max(1, Math.floor(diffMs / dayMs));
    return `${days} ${days === 1 ? "day" : "days"} ago`;
  };

  const formatSimpleDate = (value) => {
    if (!value) return "";
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  const formatShortDate = (value) => {
    if (!value) return "";
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
  };

  const getUserDisplayName = (user) => user?.display_name || user?.username || "Member";
  const getUserAvatar = (user) =>
    user?.avatar_url
      ? user.avatar_url.startsWith("http")
        ? user.avatar_url
        : `${API}${user.avatar_url}`
      : DEFAULT_AVATAR;
  const getReputationScore = (row) =>
    Number(row?.posts_count || 0) * 3 +
    Number(row?.comments_count || 0) +
    Number(row?.likes_received || 0);
  const buildCommunityInviteText = (targetUser = null) => {
    const inviteeName = targetUser ? getUserDisplayName(targetUser) : "friend";
    return `Hey ${inviteeName}, join me in ${activeCommunity?.name || "this Vine community"}: ${communityInviteUrl}`;
  };
  const communityInviteUrl =
    activeCommunity?.slug && typeof window !== "undefined"
      ? `${window.location.origin}/vine/communities/${encodeURIComponent(activeCommunity.slug)}`
      : "";

  const copyCommunityInviteLink = async (targetUser = null) => {
    if (!communityInviteUrl) return;
    const copiedText = targetUser ? buildCommunityInviteText(targetUser) : communityInviteUrl;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(copiedText);
      } else {
        const helper = document.createElement("textarea");
        helper.value = copiedText;
        helper.setAttribute("readonly", "readonly");
        helper.style.position = "absolute";
        helper.style.left = "-9999px";
        document.body.appendChild(helper);
        helper.select();
        document.execCommand("copy");
        document.body.removeChild(helper);
      }
      showCommunitySuccessModal(
        targetUser ? "Invite copied" : "Invite link copied",
        targetUser
          ? `Invite text for ${getUserDisplayName(targetUser)} is ready to send.`
          : `You can now send this community link around for ${activeCommunity?.name}.`,
        { kicker: "Invite ready", buttonLabel: "Nice" }
      );
    } catch {
      alert("Failed to copy invite link");
    }
  };

  const shareCommunityInviteLink = async (targetUser = null) => {
    if (!communityInviteUrl) return;
    const sharePayload = {
      title: `${activeCommunity?.name || "Vine Community"} invite`,
      text: buildCommunityInviteText(targetUser),
      url: communityInviteUrl,
    };
    if (navigator?.share) {
      try {
        await navigator.share(sharePayload);
        return;
      } catch {
        // fall back to copy below
      }
    }
    await copyCommunityInviteLink(targetUser);
  };

  const getInviteMutualLabel = (user) => {
    const mutualCount = Number(user?.mutual_follower_count || 0);
    if (mutualCount > 0) {
      return `${mutualCount} mutual follower${mutualCount === 1 ? "" : "s"}`;
    }
    if (Number(user?.viewer_is_following) === 1 && Number(user?.follows_viewer) === 1) {
      return "You follow each other";
    }
    if (Number(user?.follows_viewer) === 1) {
      return "Follows you";
    }
    if (Number(user?.viewer_is_following) === 1) {
      return "You follow them";
    }
    return "Invite to the community";
  };

  const getAssignmentDeadlineMeta = (value) => {
    const due = new Date(value);
    if (Number.isNaN(due.getTime())) return { label: "", tone: "ok" };
    const diffDays = Math.ceil((due.getTime() - nowMs) / (24 * 60 * 60 * 1000));
    if (diffDays < 0) return { label: "Overdue", tone: "overdue" };
    if (diffDays === 0) return { label: "Today", tone: "due" };
    if (diffDays === 1) return { label: "Tomorrow", tone: "soon" };
    if (diffDays <= 6) return { label: `In ${diffDays}d`, tone: diffDays <= 2 ? "soon" : "watch" };
    return { label: `In ${diffDays}d`, tone: "ok" };
  };

  const getAttendanceStatusMeta = (status) => {
    const normalized = String(status || "absent").toLowerCase();
    if (normalized === "present") return { label: "Attended", tone: "attended" };
    if (normalized === "late") return { label: "Late", tone: "attended" };
    if (normalized === "excused") return { label: "Excused", tone: "excused" };
    return { label: "Missed", tone: "missed" };
  };

  const announcementPosts = posts.filter((p) => Number(p.is_community_pinned) === 1).slice(0, 5);
  const memoryWallCount =
    memoryWallPosts.length || posts.filter((p) => String(p?.topic_tag || "").toLowerCase() === COMMUNITY_MEMORY_WALL_TAG).length;
  const newAnnouncementCount = announcementPosts.filter((p) => !seenAnnouncementIds[p.id]).length;
  const announcementBadgeCount = isCommunityOwner ? 0 : newAnnouncementCount;
  const badgeHighlightRows = [...badgesStreaks].sort(
    (a, b) =>
      Number(b.current_streak || 0) - Number(a.current_streak || 0) ||
      (Array.isArray(b.badges) ? b.badges.length : 0) - (Array.isArray(a.badges) ? a.badges.length : 0) ||
      Number(b.avg_percent || 0) - Number(a.avg_percent || 0)
  );
  const activeBadgeStreakCount = badgeHighlightRows.filter((row) => Number(row.current_streak || 0) > 0).length;
  const earnedLearningBadgeCount = badgeHighlightRows.reduce(
    (total, row) => total + (Array.isArray(row.badges) ? row.badges.length : 0),
    0
  );
  const spotlightUsedIds = new Set();
  const pickUnusedSpotlight = (rows, predicate = () => true) => {
    const safeRows = Array.isArray(rows) ? rows : [];
    const chosen =
      safeRows.find((row) => predicate(row) && !spotlightUsedIds.has(Number(row?.id || 0))) ||
      safeRows.find((row) => predicate(row)) ||
      null;
    if (chosen) spotlightUsedIds.add(Number(chosen.id || 0));
    return chosen;
  };
  const topVoiceMember = pickUnusedSpotlight(
    [...reputation].sort((a, b) => getReputationScore(b) - getReputationScore(a)),
    (row) => getReputationScore(row) > 0
  );
  const streakLeaderMember = pickUnusedSpotlight(
    [...badgesStreaks].sort(
      (a, b) =>
        Number(b.current_streak || 0) - Number(a.current_streak || 0) ||
        (Array.isArray(b.badges) ? b.badges.length : 0) - (Array.isArray(a.badges) ? a.badges.length : 0) ||
        Number(b.avg_percent || 0) - Number(a.avg_percent || 0)
    ),
    (row) =>
      Number(row?.current_streak || 0) > 0 ||
      (Array.isArray(row?.badges) && row.badges.length > 0) ||
      Number(row?.submission_count || 0) > 0
  );
  const newestFaceMember = pickUnusedSpotlight(
    [...members].sort(
      (a, b) => new Date(b?.joined_at || 0).getTime() - new Date(a?.joined_at || 0).getTime()
    ),
    (row) => Number(row?.id || 0) !== Number(activeCommunity?.creator_id || 0)
  );
  const spotlightCards = [
    topVoiceMember
      ? {
          key: "top-voice",
          title: "Top voice",
          tone: "voice",
          member: topVoiceMember,
          stat: `${getReputationScore(topVoiceMember)} impact`,
          meta: `${Number(topVoiceMember.posts_count || 0)} posts • ${Number(topVoiceMember.comments_count || 0)} comments`,
          caption:
            Number(topVoiceMember.likes_received || 0) > 0
              ? `${Number(topVoiceMember.likes_received || 0)} likes pulled from the community`
              : "Already shaping the room with posts and replies",
        }
      : null,
    streakLeaderMember
      ? {
          key: "streak-star",
          title: "Streak star",
          tone: "streak",
          member: streakLeaderMember,
          stat:
            Number(streakLeaderMember.current_streak || 0) > 0
              ? `${Number(streakLeaderMember.current_streak || 0)} streak`
              : `${Number(streakLeaderMember.submission_count || 0)} submissions`,
          meta:
            Array.isArray(streakLeaderMember.badges) && streakLeaderMember.badges.length > 0
              ? streakLeaderMember.badges[0]
              : "Quiet consistency is turning into momentum",
          caption:
            streakLeaderMember.avg_percent !== null && streakLeaderMember.avg_percent !== undefined
              ? `${Number(streakLeaderMember.avg_percent || 0).toFixed(0)}% average across submitted work`
              : "Keeping the rhythm alive inside the community",
        }
      : null,
    newestFaceMember
      ? {
          key: "new-face",
          title: "Newest face",
          tone: "new",
          member: newestFaceMember,
          stat: newestFaceMember.role || "member",
          meta: newestFaceMember.joined_at ? `Joined ${formatShortDate(newestFaceMember.joined_at)}` : "Fresh into the circle",
          caption: "A good time to welcome someone new into the community energy",
        }
      : null,
  ].filter(Boolean);
  const calendarItems = [
    ...assignments
      .filter((a) => a?.due_at)
      .map((a) => ({
        id: `a-${a.id}`,
        when: new Date(a.due_at),
        startsAt: a.created_at ? new Date(a.created_at) : null,
        type: "assignment",
        title: a.title || "Assignment",
      })),
    ...sessions
      .filter((s) => s?.starts_at)
      .map((s) => ({
        id: `s-${s.id}`,
        when: new Date(s.starts_at),
        type: "session",
        title: s.title || "Class session",
      })),
  ]
    .filter((item) => !Number.isNaN(item.when.getTime()))
    .sort((a, b) => a.when.getTime() - b.when.getTime());

  const calendarStart = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
  const calendarEnd = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0);
  const firstWeekday = calendarStart.getDay();
  const monthDays = calendarEnd.getDate();
  const monthCells = [];
  for (let i = 0; i < firstWeekday; i += 1) monthCells.push(null);
  for (let d = 1; d <= monthDays; d += 1) monthCells.push(d);

  const calendarItemsByDay = calendarItems.reduce((acc, item) => {
    if (
      item.when.getFullYear() === calendarMonth.getFullYear() &&
      item.when.getMonth() === calendarMonth.getMonth()
    ) {
      const day = item.when.getDate();
      if (!acc[day]) acc[day] = [];
      acc[day].push(item);
    }
    return acc;
  }, {});
  Object.keys(calendarItemsByDay).forEach((k) => {
    calendarItemsByDay[k].sort((a, b) => {
      if (a.type === b.type) return a.when.getTime() - b.when.getTime();
      return a.type === "assignment" ? -1 : 1;
    });
  });
  const assignmentWindowsByDay = assignments.reduce((acc, assignment) => {
    if (!assignment?.due_at) return acc;
    const due = new Date(assignment.due_at);
    const created = assignment.created_at ? new Date(assignment.created_at) : due;
    if (Number.isNaN(due.getTime())) return acc;
    const start = Number.isNaN(created.getTime()) ? due : created;
    const rangeStart = new Date(
      Math.max(
        new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime(),
        calendarStart.getTime()
      )
    );
    const rangeEnd = new Date(
      Math.min(
        new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime(),
        calendarEnd.getTime()
      )
    );
    if (rangeEnd.getTime() < calendarStart.getTime() || rangeStart.getTime() > calendarEnd.getTime()) {
      return acc;
    }
    for (let cursor = new Date(rangeStart); cursor.getTime() <= rangeEnd.getTime(); cursor.setDate(cursor.getDate() + 1)) {
      const day = cursor.getDate();
      if (!acc[day]) acc[day] = [];
      acc[day].push({
        id: assignment.id,
        title: assignment.title || "Assignment",
        isStart: cursor.getFullYear() === start.getFullYear() &&
          cursor.getMonth() === start.getMonth() &&
          cursor.getDate() === start.getDate(),
        isDue: cursor.getFullYear() === due.getFullYear() &&
          cursor.getMonth() === due.getMonth() &&
          cursor.getDate() === due.getDate(),
      });
    }
    return acc;
  }, {});
  const attendanceRecordsByDay = attendanceRecords.reduce((acc, row) => {
    const when = new Date(row.starts_at);
    if (
      !Number.isNaN(when.getTime()) &&
      when.getFullYear() === calendarMonth.getFullYear() &&
      when.getMonth() === calendarMonth.getMonth()
    ) {
      const day = when.getDate();
      if (!acc[day]) acc[day] = [];
      acc[day].push({ ...row, when });
    }
    return acc;
  }, {});
  Object.keys(attendanceRecordsByDay).forEach((k) => {
    attendanceRecordsByDay[k].sort((a, b) => a.when.getTime() - b.when.getTime());
  });
  const getCalendarAttendanceTone = (records = []) => {
    const safeRecords = Array.isArray(records) ? records : [];
    const hasAttended = safeRecords.some((row) => ["present", "late"].includes(String(row.status || "").toLowerCase()));
    const hasMissed = safeRecords.some((row) => String(row.status || "").toLowerCase() === "absent");
    const hasExcused = safeRecords.some((row) => String(row.status || "").toLowerCase() === "excused");
    if (hasAttended && hasMissed) return "mixed";
    if (hasMissed) return "missed";
    if (hasAttended) return "attended";
    if (hasExcused) return "excused";
    return "";
  };
  const upcomingCalendarItems = calendarItems.filter((item) => item.when.getTime() >= nowMs).slice(0, 8);
  const monthCalendarItems = calendarItems.filter((item) =>
    item.when.getFullYear() === calendarMonth.getFullYear() &&
    item.when.getMonth() === calendarMonth.getMonth()
  );
  const monthAssignmentCount = monthCalendarItems.filter((item) => item.type === "assignment").length;
  const monthSessionCount = monthCalendarItems.filter((item) => item.type === "session").length;
  const dueSoonCount = calendarItems.filter((item) => {
    if (item.type !== "assignment") return false;
    const diffMs = item.when.getTime() - nowMs;
    return diffMs >= 0 && diffMs <= 3 * 24 * 60 * 60 * 1000;
  }).length;
  const nowDate = new Date(nowMs);
  const isCurrentMonthView =
    calendarMonth.getFullYear() === nowDate.getFullYear() &&
    calendarMonth.getMonth() === nowDate.getMonth();
  const monthAssignmentDays = assignments
    .filter((a) => a?.due_at)
    .map((a) => new Date(a.due_at))
    .filter((d) =>
      !Number.isNaN(d.getTime()) &&
      d.getFullYear() === calendarMonth.getFullYear() &&
      d.getMonth() === calendarMonth.getMonth()
    )
    .map((d) => d.getDate())
    .sort((a, b) => a - b);
  const timelineStartDay = monthAssignmentDays.length ? monthAssignmentDays[0] : null;
  const timelineEndDay = monthAssignmentDays.length > 1 ? monthAssignmentDays[monthAssignmentDays.length - 1] : timelineStartDay;
  const selectedCalendarDayItems = selectedCalendarDay ? (calendarItemsByDay[selectedCalendarDay] || []) : [];
  const selectedCalendarDayAttendance = selectedCalendarDay ? (attendanceRecordsByDay[selectedCalendarDay] || []) : [];
  const selectedCalendarDayWindows = selectedCalendarDay ? (assignmentWindowsByDay[selectedCalendarDay] || []) : [];
  const selectedCalendarDayDate = selectedCalendarDay
    ? new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), selectedCalendarDay)
    : null;
  const progressSummary = progressRows.reduce(
    (acc, row) => {
      acc.count += 1;
      acc.avgAttendance += Number(row.attendance_rate || 0);
      acc.avgSubmission += Number(row.submission_rate || 0);
      if (row.avg_percent !== null && row.avg_percent !== undefined) {
        acc.masteryCount += 1;
        acc.avgMastery += Number(row.avg_percent || 0);
      }
      if (row.avg_score !== null && row.avg_score !== undefined) {
        acc.scoredCount += 1;
        acc.avgScore += Number(row.avg_score || 0);
      }
      if (String(row.risk_flag || "") === "at_risk") acc.atRisk += 1;
      if (String(row.risk_flag || "") === "watch") acc.watch += 1;
      if (String(row.risk_flag || "") === "on_track") acc.onTrack += 1;
      return acc;
    },
    { count: 0, avgAttendance: 0, avgSubmission: 0, avgMastery: 0, masteryCount: 0, avgScore: 0, scoredCount: 0, atRisk: 0, watch: 0, onTrack: 0 }
  );
  const progressMasteryAverage = progressSummary.masteryCount
    ? Math.round(progressSummary.avgMastery / progressSummary.masteryCount)
    : null;
  const getProgressStatusLabel = (flag) => {
    const normalized = String(flag || "").toLowerCase();
    if (normalized === "at_risk") return "Urgent follow-up";
    if (normalized === "watch") return "Follow up";
    if (normalized === "on_track") return "Doing well";
    return "Not enough data";
  };
  const getProgressNudge = (row) => {
    const mastery = row.avg_percent === null || row.avg_percent === undefined ? null : Number(row.avg_percent);
    const submission = Number(row.submission_rate || 0);
    const attendance = Number(row.attendance_rate || 0);
    const hasSessions = Number(row.total_sessions || 0) > 0;
    const hasDueAssignments = Number(row.due_assignments || 0) > 0;
    const weakAreas = [
      hasSessions && attendance < 75 ? "attendance" : null,
      hasDueAssignments && submission < 80 ? "submissions" : null,
      mastery !== null && mastery < 70 ? "marks" : null,
    ].filter(Boolean);
    if (weakAreas.length >= 2) return `Support ${weakAreas.join(" + ")}`;
    if (hasDueAssignments && submission < 80) return "Catch up missing submissions";
    if (hasSessions && attendance < 75) return "Improve lesson attendance";
    if (mastery !== null && mastery < 70) return "Review marked work";
    if (mastery !== null && mastery >= 80 && attendance >= 80 && (!hasDueAssignments || submission >= 80)) {
      return "Strong attendance and marks";
    }
    if (Number(row.progress_score || 0) >= 76) return "Steady progress";
    return "More records needed";
  };

  return (
    <div className={`vine-communities-page ${slug ? "mobile-community-selected" : "mobile-community-browsing"}`}>
      <div className="communities-top">
        <button
          className="communities-back"
          onClick={() => navigate("/vine/feed")}
          aria-label="Back to feed"
        >
          <span className="communities-back-icon">←</span>
          <span className="communities-back-label">Feed</span>
        </button>
        {slug && <button type="button" className="communities-mobile-browse" onClick={() => navigate("/vine/communities")}>← All communities</button>}
        <div className="communities-top-copy">
          <span className="communities-top-eyebrow">Vine Communities</span>
          <h2>{activeCommunity?.name ? activeCommunity.name : "Find your people"}</h2>
          <p>{activeCommunity?.name ? "A living space for your people, ideas, and momentum." : "Explore the circles shaping your Vine experience."}</p>
        </div>
        <div className="communities-top-stat" aria-label={`${joinedCommunities.length} communities joined`}>
          <strong>{joinedCommunities.length}</strong>
          <span>joined</span>
        </div>
      </div>

      <div className="communities-layout">
        <aside className="communities-sidebar">
          <label className="community-mobile-search">
            <span aria-hidden="true">⌕</span>
            <span className="community-mobile-search-label">Search communities</span>
            <input type="search" value={mobileCommunitySearch} onChange={(event) => setMobileCommunitySearch(event.target.value)} placeholder="Search communities" />
          </label>
          {communitySearchTerm && !communities.some(matchesMobileCommunitySearch) && <p className="community-mobile-no-results">No communities found. Try another search.</p>}
          {showSidebarCreateCommunity && (
            <div className="communities-create">
              <button
                className="communities-create-toggle"
                onClick={() => setShowCreateCommunity((prev) => !prev)}
              >
                {showCreateCommunity ? "Close Create Community" : "Create Community"}
              </button>
              {showCreateCommunity && (
                <div className="communities-create-panel">
                  <h3>Create Community</h3>
                  <input
                    placeholder="Community name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                  />
                  <textarea
                    placeholder="Description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    maxLength={280}
                  />
                  <button onClick={createCommunity}>Create</button>
                </div>
              )}
            </div>
          )}

          <div className="community-list-shell">
            {communityListSections.map((section) => (
              <section key={section.key} className="community-list-section">
                <div className="community-list-section-head">
                  <div>
                    <strong>{section.title}</strong>
                    <p>{section.subtitle}</p>
                  </div>
                  <span className="community-list-section-count">{section.items.length}</span>
                </div>

                {section.items.length ? (
                  <div className="community-list">
                    {section.items.map((c) => {
                      const joinPolicyMeta = getCommunityJoinPolicyMeta(c);
                      const joinActionLabel = getCommunityJoinActionLabel(c);
                      const visibilityMeta = getCommunityVisibilityMeta(c);
                      const membershipMeta = getCommunityMembershipMeta(c);
                      const teaserText = getCommunityTeaser(c);
                      const isJoined = Number(c.is_member) === 1;
                      const isPending = String(c.join_request_status || "") === "pending" && !isJoined;
                      const isClosed = String(c.join_policy || "").toLowerCase() === "closed" && !isJoined;

                      return (
                        <div
                          key={`${section.key}-${c.id}`}
                          className={`community-row ${slug === c.slug ? "active" : ""} ${isJoined ? "joined" : ""} ${matchesMobileCommunitySearch(c) ? "" : "mobile-search-hidden"}`}
                        >
                          <button
                            className="community-link"
                            onClick={() => navigate(`/vine/communities/${c.slug}`)}
                          >
                            <div className="community-link-head">
                              <div className="community-link-avatar">
                                {c.avatar_url ? (
                                  <img
                                    src={c.avatar_url.startsWith("http") ? c.avatar_url : `${API}${c.avatar_url}`}
                                    alt={c.name}
                                  />
                                ) : (
                                  (c.name || "?").trim().charAt(0).toUpperCase()
                                )}
                              </div>
                              <div className="community-link-meta">
                                <strong>{c.name}</strong>
                                <div className="community-link-subline">{c.member_count} members</div>
                              </div>
                            </div>
                            <div className="community-card-pills">
                              <span className={`community-visibility-pill ${visibilityMeta.tone}`}>{visibilityMeta.label}</span>
                              <span className={`community-policy-pill ${joinPolicyMeta.tone}`}>{joinPolicyMeta.label}</span>
                              {isJoined && (
                                <span className={`community-membership-pill ${membershipMeta.tone}`}>{membershipMeta.label}</span>
                              )}
                            </div>
                            <div className="community-link-teaser">{teaserText}</div>
                          </button>

                          <div className="community-row-footer">
                            <span className="community-row-requirement">
                              {String(c.join_policy || "open").toLowerCase() === "approval"
                                ? "Needs a quick approval"
                                : String(c.join_policy || "open").toLowerCase() === "closed"
                                  ? "Invite required to enter"
                                  : "Open for new members"}
                            </span>
                            {isJoined ? (
                              <span className="community-join community-join-static">{joinActionLabel}</span>
                            ) : (
                              <button
                                className={`community-join ${isPending ? "community-join-pending" : ""} ${
                                  isClosed ? "community-join-disabled" : ""
                                }`}
                                onClick={() => toggleJoin(c)}
                                disabled={isClosed}
                              >
                                {joinActionLabel}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="community-list-empty">{section.emptyMessage}</div>
                )}
              </section>
            ))}

            <section className="community-list-section community-discovery-section">
              <div className="community-list-section-head">
                <div>
                  <strong>{discoverDrawerTitle}</strong>
                  <p>{discoverDrawerSubtitle}</p>
                </div>
                <span className="community-list-section-count">{discoverCommunities.length}</span>
              </div>

              {shouldCollapseDiscoverCommunities && discoverCommunities.length > 0 ? (
                <button
                  type="button"
                  className={`community-discovery-drawer-toggle ${isDiscoverDrawerOpen ? "open" : ""}`}
                  onClick={() => setShowDiscoverCommunities((prev) => !prev)}
                  aria-expanded={isDiscoverDrawerOpen}
                >
                  <div className="community-discovery-drawer-copy">
                    <strong>
                      {isDiscoverDrawerOpen ? "Hide the rest for now" : `Browse ${discoverCommunities.length} more communities`}
                    </strong>
                    <p>
                      {isDiscoverDrawerOpen
                        ? "Fold the shelf back up when you want your own circles to take center stage."
                        : "Open the shelf and explore communities you are not part of yet."}
                    </p>
                    {!isDiscoverDrawerOpen && (
                      <div className="community-discovery-preview-pills">
                        {discoverDrawerPreview.map((community) => (
                          <span key={`discover-preview-${community.id}`} className="community-discovery-preview-pill">
                            {community.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="community-discovery-drawer-meta">
                    <span className="community-discovery-drawer-count">{discoverCommunities.length}</span>
                    <span className="community-discovery-drawer-chevron" aria-hidden="true">
                      {isDiscoverDrawerOpen ? "⌃" : "⌄"}
                    </span>
                  </div>
                </button>
              ) : null}

              {discoverCommunities.length === 0 ? (
                <div className="community-list-empty">
                  {joinedCommunities.length
                    ? "You are already part of every visible community right now."
                    : "No communities are live yet."}
                </div>
              ) : isDiscoverDrawerOpen ? (
                <div className="community-list">
                  {discoverCommunities.map((c) => {
                    const joinPolicyMeta = getCommunityJoinPolicyMeta(c);
                    const joinActionLabel = getCommunityJoinActionLabel(c);
                    const visibilityMeta = getCommunityVisibilityMeta(c);
                    const membershipMeta = getCommunityMembershipMeta(c);
                    const teaserText = getCommunityTeaser(c);
                    const isJoined = Number(c.is_member) === 1;
                    const isPending = String(c.join_request_status || "") === "pending" && !isJoined;
                    const isClosed = String(c.join_policy || "").toLowerCase() === "closed" && !isJoined;

                    return (
                      <div
                        key={`discover-${c.id}`}
                        className={`community-row ${slug === c.slug ? "active" : ""} ${isJoined ? "joined" : ""} ${matchesMobileCommunitySearch(c) ? "" : "mobile-search-hidden"}`}
                      >
                        <button
                          className="community-link"
                          onClick={() => navigate(`/vine/communities/${c.slug}`)}
                        >
                          <div className="community-link-head">
                            <div className="community-link-avatar">
                              {c.avatar_url ? (
                                <img
                                  src={c.avatar_url.startsWith("http") ? c.avatar_url : `${API}${c.avatar_url}`}
                                  alt={c.name}
                                />
                              ) : (
                                (c.name || "?").trim().charAt(0).toUpperCase()
                              )}
                            </div>
                            <div className="community-link-meta">
                              <strong>{c.name}</strong>
                              <div className="community-link-subline">{c.member_count} members</div>
                            </div>
                          </div>
                          <div className="community-card-pills">
                            <span className={`community-visibility-pill ${visibilityMeta.tone}`}>{visibilityMeta.label}</span>
                            <span className={`community-policy-pill ${joinPolicyMeta.tone}`}>{joinPolicyMeta.label}</span>
                            {isJoined && (
                              <span className={`community-membership-pill ${membershipMeta.tone}`}>{membershipMeta.label}</span>
                            )}
                          </div>
                          <div className="community-link-teaser">{teaserText}</div>
                        </button>

                        <div className="community-row-footer">
                          <span className="community-row-requirement">
                            {String(c.join_policy || "open").toLowerCase() === "approval"
                              ? "Needs a quick approval"
                              : String(c.join_policy || "open").toLowerCase() === "closed"
                                ? "Invite required to enter"
                                : "Open for new members"}
                          </span>
                          {isJoined ? (
                            <span className="community-join community-join-static">{joinActionLabel}</span>
                          ) : (
                            <button
                              className={`community-join ${isPending ? "community-join-pending" : ""} ${
                                isClosed ? "community-join-disabled" : ""
                              }`}
                              onClick={() => toggleJoin(c)}
                              disabled={isClosed}
                            >
                              {joinActionLabel}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </section>
          </div>
        </aside>

        <main className="communities-main">
          {!activeCommunity ? (
            <div className="community-empty">Pick a community to view posts</div>
          ) : (
            <>
              {sessionCreateNotice ? (
                <div className="community-session-toast" role="status" aria-live="polite">
                  {sessionCreateNotice}
                </div>
              ) : null}
              {assignmentDeleteTarget ? createPortal((
                <div className="community-confirm-backdrop" role="presentation">
                  <div
                    className="community-confirm-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="assignment-delete-title"
                  >
                    <div className="community-confirm-kicker">Confirm action</div>
                    <h4 id="assignment-delete-title">Delete assignment?</h4>
                    <p>
                      {assignmentDeleteTarget.title
                        ? `“${assignmentDeleteTarget.title}” and all its submissions will be removed from this class.`
                        : "This assignment and all its submissions will be removed from this class."}
                    </p>
                    <div className="community-confirm-actions">
                      <button
                        type="button"
                        className="community-confirm-cancel"
                        onClick={() => setAssignmentDeleteTarget(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="community-confirm-danger"
                        onClick={confirmDeleteAssignment}
                      >
                        Delete assignment
                      </button>
                    </div>
                  </div>
                </div>
              ), document.body) : null}
              {submissionFileDeleteTarget ? createPortal((
                <div className="community-confirm-backdrop" role="presentation">
                  <div
                    className="community-confirm-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="submission-file-delete-title"
                  >
                    <div className="community-confirm-kicker">Remove one file</div>
                    <h4 id="submission-file-delete-title">Delete submitted file?</h4>
                    <p>
                      “{submissionFileDeleteTarget.fileName || "This file"}” will be removed permanently.
                      The learner's remaining files, answer, and grade will stay in place.
                    </p>
                    <div className="community-confirm-actions">
                      <button
                        type="button"
                        className="community-confirm-cancel"
                        onClick={() => setSubmissionFileDeleteTarget(null)}
                        disabled={Boolean(deletingSubmissionFileKey)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="community-confirm-danger"
                        onClick={confirmDeletePracticalSubmissionFile}
                        disabled={Boolean(deletingSubmissionFileKey)}
                      >
                        {deletingSubmissionFileKey ? "Removing..." : "Delete file"}
                      </button>
                    </div>
                  </div>
                </div>
              ), document.body) : null}
              {communitySuccessModal ? createPortal((
                <div
                  className="community-confirm-backdrop"
                  role="presentation"
                  onClick={() => setCommunitySuccessModal(null)}
                >
                  <div
                    className="community-confirm-modal community-confirm-modal-success"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="community-success-title"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <div className="community-confirm-kicker">{communitySuccessModal.kicker || "All set"}</div>
                    <h4 id="community-success-title">{communitySuccessModal.title}</h4>
                    <p>{communitySuccessModal.message}</p>
                    {communitySuccessModal.details?.length ? (
                      <dl className="community-confirm-details">
                        {communitySuccessModal.details.map((detail) => (
                          <div key={`${detail.label}-${detail.value}`}>
                            <dt>{detail.label}</dt>
                            <dd>{detail.value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    <div className="community-confirm-actions">
                      <button
                        type="button"
                        className={
                          communitySuccessModal.tone === "warning"
                            ? "community-confirm-warning"
                            : "community-confirm-success"
                        }
                        onClick={() => setCommunitySuccessModal(null)}
                      >
                        {communitySuccessModal.buttonLabel || "Okay"}
                      </button>
                    </div>
                  </div>
                </div>
              ), document.body) : null}
              <div className="community-hero">
                <div
                  className="community-banner"
                  style={
                    activeCommunity.banner_url
                      ? {
                          backgroundImage: `url(${activeCommunity.banner_url})`,
                          backgroundPosition: `center calc(50% + ${communityBannerOffset}px)`,
                          cursor: isAdjustingCommunityBanner ? "grab" : "default",
                        }
                      : undefined
                  }
                  onMouseDown={isAdjustingCommunityBanner ? startCommunityBannerDrag : undefined}
                  onMouseMove={isAdjustingCommunityBanner ? onCommunityBannerDrag : undefined}
                  onMouseUp={isAdjustingCommunityBanner ? stopCommunityBannerDrag : undefined}
                  onMouseLeave={isAdjustingCommunityBanner ? stopCommunityBannerDrag : undefined}
                  onTouchStart={isAdjustingCommunityBanner ? startCommunityBannerDrag : undefined}
                  onTouchMove={isAdjustingCommunityBanner ? onCommunityBannerDrag : undefined}
                  onTouchEnd={isAdjustingCommunityBanner ? stopCommunityBannerDrag : undefined}
                />
                <div className="community-identity">
                  <div className="community-avatar">
                    {activeCommunity.avatar_url ? (
                      <img src={activeCommunity.avatar_url} alt={activeCommunity.name} />
                    ) : (
                      (activeCommunity.name || "?").trim().charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="community-title-wrap">
                    <h3>{activeCommunity.name}</h3>
                    <div className="community-meta-line">
                      <span>{Number(activeCommunity.is_private) === 1 ? "Private community" : "Public community"}</span>
                      <span aria-hidden="true">•</span>
                      {isCommunityMember ? (
                        <button
                          type="button"
                          className="community-member-counter"
                          onClick={() => setActiveTab("members")}
                          aria-label={`View ${activeCommunityMemberCount} community members`}
                        >
                          <span className="community-member-counter-icon" aria-hidden="true" />
                          <strong>{activeCommunityMemberCount.toLocaleString()}</strong>
                          <span>{activeCommunityMemberCount === 1 ? "member" : "members"}</span>
                        </button>
                      ) : (
                        <span
                          className="community-member-counter community-member-counter-static"
                          aria-label={`${activeCommunityMemberCount} community members`}
                        >
                          <span className="community-member-counter-icon" aria-hidden="true" />
                          <strong>{activeCommunityMemberCount.toLocaleString()}</strong>
                          <span>{activeCommunityMemberCount === 1 ? "member" : "members"}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    className="community-join hero-join"
                    onClick={() =>
                      toggleJoin({
                        id: activeCommunity.id,
                        slug: activeCommunity.slug,
                        is_member: activeCommunity.is_member,
                        join_request_status: activeCommunity.join_request_status,
                      })
                    }
                    disabled={
                      Number(activeCommunity.is_member) !== 1 &&
                      String(activeCommunity.join_policy || "").toLowerCase() === "closed"
                    }
                  >
                    {getCommunityJoinActionLabel(activeCommunity)}
                  </button>
                </div>
              </div>

              <div className="community-tabs">
                <button className={getCommunityTabClassName("announcements")} onClick={() => setActiveTab("announcements")}>
                  {renderCommunityTabLabel("announcements", "Community Pulse")}
                  {announcementBadgeCount > 0 && (
                    <span className="tab-count-badge">{announcementBadgeCount}</span>
                  )}
                </button>
                <button className={getCommunityTabClassName("memorywall")} onClick={() => setActiveTab("memorywall")}>
                  {renderCommunityTabLabel("memorywall", "Memory Wall")}
                  {memoryWallCount > 0 && (
                    <span className="tab-count-badge">{memoryWallCount}</span>
                  )}
                </button>
                <button className={getCommunityTabClassName("attendance")} onClick={() => setActiveTab("attendance")}>
                  {renderCommunityTabLabel("attendance", "Attendance")}
                </button>
                <button className={getCommunityTabClassName("eclass")} onClick={() => setActiveTab("eclass")}>
                  {renderCommunityTabLabel("eclass", "Vine eClass")}
                  {eclassLiveSession ? <span className="eclass-tab-live"><i /> Live</span> : null}
                </button>
                <button className={getCommunityTabClassName("members")} onClick={() => setActiveTab("members")}>
                  {renderCommunityTabLabel("members", "Members")}
                </button>
                <button className={getCommunityTabClassName("assignments")} onClick={() => setActiveTab("assignments")}>
                  {renderCommunityTabLabel("assignments", "Assignments")}
                </button>
                <button className={getCommunityTabClassName("quests")} onClick={() => setActiveTab("quests")}>
                  {renderCommunityTabLabel("quests", "Quests 🏆")}
                </button>
                <button className={getCommunityTabClassName("library")} onClick={() => setActiveTab("library")}>
                  {renderCommunityTabLabel("library", "Library")}
                </button>
                {canManageCommunitySettings && (
                  <button className={activeTab === "settings" ? "active" : ""} onClick={() => setActiveTab("settings")}>
                    <span>Settings</span>
                    {pendingRequestCount > 0 && (
                      <span className="tab-count-badge">{pendingRequestCount}</span>
                    )}
                  </button>
                )}
                <button className={getCommunityTabClassName("about")} onClick={() => setActiveTab("about")}>
                  {renderCommunityTabLabel("about", "About")}
                </button>
              </div>

              <div
                className={`community-body-grid ${
                  activeTab === "discussion" ? "discussion-only" : ""
                } ${activeTab === "assignments" ? "assignments-only" : ""} ${
                  activeTab === "attendance" ? "attendance-only" : ""
                } ${activeTab === "eclass" ? "eclass-only" : ""
                } ${activeTab === "quests" ? "quests-only" : ""
                }`}
              >
                {showCommunityMembershipGate && (
                  <section className="community-join-note">
                    <span className="community-join-note-lock" aria-hidden="true">
                      🔒 Members only
                    </span>
                    <span>Join this community first to view {activeTabMembershipLabel}.</span>
                  </section>
                )}
                {activeTab === "discussion" && (
                  <section className="community-discussion">
                      <div className="discussion-top">
                        <h4>Discussion</h4>
                        <div className="discussion-hint">
                          Topic:
                          <select
                            value={topicFilter}
                            onChange={(e) => setTopicFilter(e.target.value)}
                            className="topic-filter"
                          >
                            <option value="">All</option>
                            {[...new Set(posts.map((p) => p.topic_tag).filter(Boolean))].map((tag) => (
                              <option key={tag} value={tag}>
                                #{tag}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="community-posts">
                        {posts.length === 0 ? (
                          <div className="community-empty">No posts in this community yet.</div>
                        ) : (
                          posts.map((post) => (
                            <div key={post.feed_id || post.id} className="community-post-wrap">
                              <div className="community-post-tools">
                                {["owner", "moderator"].includes(String(activeCommunity.viewer_role || "").toLowerCase()) && (
                                  <button onClick={() => togglePin(post)}>
                                    {Number(post.is_community_pinned) === 1 ? "Unpin" : "Pin"}
                                  </button>
                                )}
                                {post.topic_tag && <span className="topic-chip">#{post.topic_tag}</span>}
                                <button onClick={() => reportToMods(post.id)}>Report to Mods</button>
                              </div>
                              <VinePostCard
                                post={post}
                                mediaLayout="collage"
                                communityInteractionLocked={Number(activeCommunity.is_member) !== 1}
                                onDeletePost={(deletedId) =>
                                  setPosts((prev) => prev.filter((p) => p.id !== deletedId))
                                }
                              />
                            </div>
                          ))
                        )}
                      </div>
                    </section>
                )}
                {activeTab === "about" && !showCommunityMembershipGate && (
                  <section className="community-about-panel">
                    <h4>About {activeCommunity.name}</h4>
                    <p>{activeCommunity.description || "No description yet."}</p>
                    <div className="community-info-line">Members: {activeCommunity.member_count || 0}</div>
                    <div className="community-info-line">Visibility: {Number(activeCommunity.is_private) === 1 ? "Private" : "Public"}</div>
                    <div className="community-info-line">Join policy: {String(activeCommunity.join_policy || "open")}</div>
                    <div className="community-info-line">Posting: Admins/Mods only</div>
                    {Number(activeCommunity.is_member) === 1 && (
                      <div className="community-invite-card">
                        <div className="community-invite-copy">
                          <div>
                            <strong>Sharable invite link</strong>
                            <p>Send this link out and people can open the community instantly. Join rules still apply.</p>
                          </div>
                          <div className="community-invite-actions">
                            <button type="button" onClick={shareCommunityInviteLink}>Share Invite</button>
                            <button type="button" className="secondary" onClick={copyCommunityInviteLink}>Copy Link</button>
                          </div>
                        </div>
                        <div className="community-invite-link" title={communityInviteUrl}>
                          {communityInviteUrl}
                        </div>
                      </div>
                    )}
                    {canDeleteCommunity && (
                      <div className="community-danger-zone">
                        <div>
                          <strong>Delete community</strong>
                          <p>This removes the community from Vine, including posts, members, assignments, submissions, and library items.</p>
                        </div>
                        <button type="button" onClick={deleteCommunity}>
                          Delete Community
                        </button>
                      </div>
                    )}
                    {rules.length > 0 && (
                      <div className="rules-list">
                        <h5>Rules</h5>
                        {rules.map((r) => (
                          <div key={r.id} className="rule-item">• {r.rule_text}</div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {activeTab === "members" && !showCommunityMembershipGate && (
                  <section className="community-members-panel">
                    <div className="community-members-titlebar">
                      <h4>Members</h4>
                      <span>{activeCommunityMemberCount.toLocaleString()} total</span>
                    </div>
                    <div className="community-members-list">
                      {members.map((m) => (
                        <div key={m.id} className="member-row" onClick={() => navigate(`/vine/profile/${m.username}`)}>
                          <img
                            src={m.avatar_url ? (m.avatar_url.startsWith("http") ? m.avatar_url : `${API}${m.avatar_url}`) : DEFAULT_AVATAR}
                            alt={m.username}
                            onError={(e) => {
                              e.currentTarget.src = DEFAULT_AVATAR;
                            }}
                          />
                          <div className="member-main">
                            <div className="member-name">{m.display_name || m.username}</div>
                            <div className="member-meta">@{m.username} • {m.role}</div>
                            {(memberBadgesById[Number(m.id)] || []).length > 0 && (
                              <div className="member-learning-badges">
                                <span
                                  className="member-learning-badge"
                                  title={memberBadgesById[Number(m.id)].join(" • ")}
                                >
                                  {memberBadgesById[Number(m.id)][0]}
                                </span>
                              </div>
                            )}
                          </div>
                          <div className="member-actions" onClick={(e) => e.stopPropagation()}>
                            {String(activeCommunity.viewer_role || "").toLowerCase() === "owner" && Number(m.id) !== Number(activeCommunity.creator_id) && (
                              <select
                                className="member-role-select"
                                value={m.role}
                                onChange={(e) => updateMemberRole(m.id, e.target.value)}
                              >
                                <option value="member">member</option>
                                <option value="moderator">moderator</option>
                              </select>
                            )}
                            {["owner", "moderator"].includes(String(activeCommunity.viewer_role || "").toLowerCase()) &&
                              String(m.role || "").toLowerCase() !== "owner" &&
                              !(
                                String(activeCommunity.viewer_role || "").toLowerCase() === "moderator" &&
                                String(m.role || "").toLowerCase() !== "member"
                              ) && (
                                <button
                                  type="button"
                                  className="member-kick-btn"
                                  onClick={() => kickMember(m.id, m.username)}
                                >
                                  Remove
                                </button>
                              )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {Number(activeCommunity.is_member) === 1 && (
                      <div className="community-members-footer">
                        <div className="community-members-invite">
                          <div>
                            <strong>Invite people in</strong>
                            <p>Bring more faces into {activeCommunity.name} with the shareable community link.</p>
                          </div>
                          <div className="community-invite-actions">
                            <button type="button" onClick={shareCommunityInviteLink}>Share Invite</button>
                            <button type="button" className="secondary" onClick={copyCommunityInviteLink}>Copy Link</button>
                          </div>
                        </div>
                        <div className="community-invite-suggestions">
                          <div className="community-invite-suggestions-head">
                            <div>
                              <strong>People you can invite</strong>
                              <p>Start with mutuals, followers, and people already around your Vine circle.</p>
                            </div>
                          </div>
                          {inviteSuggestionsLoading ? (
                            <div className="community-empty">Loading invite suggestions...</div>
                          ) : inviteSuggestions.length === 0 ? (
                            <div className="community-empty">No invite suggestions yet. Your share link is still ready above.</div>
                          ) : (
                            <div className="community-invite-suggestion-grid">
                              {inviteSuggestions.map((user) => (
                                <div key={`invite-${user.id}`} className="community-invite-suggestion-card">
                                  <button
                                    type="button"
                                    className="community-invite-suggestion-profile"
                                    onClick={() => navigate(`/vine/profile/${user.username}`)}
                                  >
                                    <img
                                      src={getUserAvatar(user)}
                                      alt={user.username}
                                      onError={(e) => {
                                        e.currentTarget.src = DEFAULT_AVATAR;
                                      }}
                                    />
                                    <div>
                                      <strong>
                                        {getUserDisplayName(user)}
                                        {Number(user.is_verified) === 1 && (
                                          <VineVerificationBadge size={16} label="Verified" />
                                        )}
                                      </strong>
                                      <span>@{user.username}</span>
                                    </div>
                                  </button>
                                  <div className="community-invite-suggestion-meta">
                                    {getInviteMutualLabel(user)}
                                  </div>
                                  <button
                                    type="button"
                                    className="community-invite-person-btn"
                                    onClick={() => shareCommunityInviteLink(user)}
                                  >
                                    Invite
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                )}
                {activeTab === "attendance" && !showCommunityMembershipGate && (
                  <section className="community-settings-panel attendance-panel">
                    <div className="assignment-top-row attendance-top-row">
                      <h4>Class Register</h4>
                      {isAttendanceManager && (
                        <div className="attendance-actions">
                          <button onClick={saveAttendance} disabled={!selectedSessionId || isSelectedSessionClosed}>Save Register</button>
                          <button type="button" onClick={markAllPresent} disabled={!selectedSessionId || attendanceRows.length === 0 || isSelectedSessionClosed}>Mark All Present</button>
                          <button type="button" onClick={exportAttendanceCsv} disabled={!selectedSessionId}>Export CSV</button>
                          <button type="button" onClick={exportAttendancePdf} disabled={!selectedSessionId}>Export PDF</button>
                        </div>
                      )}
                    </div>
                    {isAttendanceManager && selectedSessionId && isSelectedSessionClosed && (
                      <div className="community-empty">This session has ended. Attendance is locked.</div>
                    )}

                    {isAttendanceManager ? (
                      <>
                      <div className="attendance-create-grid">
                        <label className="attendance-create-field attendance-create-field-title">
                          <span>Class title</span>
                          <input
                            placeholder="e.g. Biology Lesson"
                            value={sessionTitle}
                            onChange={(e) => setSessionTitle(e.target.value)}
                            maxLength={180}
                          />
                        </label>
                        <div className="attendance-create-field attendance-create-field-date">
                          <span>Session date</span>
                          <div className="attendance-create-date-pill">
                            <strong>Today</strong>
                            <div className="attendance-create-date-copy">
                              <b>{attendanceSessionDateLabel}</b>
                              <small>Auto-synced to today&apos;s date</small>
                            </div>
                          </div>
                        </div>
                        <div className="attendance-create-time-row">
                          <label className="attendance-create-field">
                            <span>Start time</span>
                            <input
                              type="time"
                              value={sessionStartsAt}
                              onChange={(e) => setSessionStartsAt(e.target.value)}
                            />
                          </label>
                          <label className="attendance-create-field">
                            <span>End time</span>
                            <input
                              type="time"
                              value={sessionEndsAt}
                              onChange={(e) => setSessionEndsAt(e.target.value)}
                            />
                          </label>
                        </div>
                        <label className="attendance-create-field attendance-create-field-notes">
                          <span>Notes</span>
                          <input
                            placeholder="Optional note for learners"
                            value={sessionNotes}
                            onChange={(e) => setSessionNotes(e.target.value)}
                          />
                        </label>
                        <button onClick={createSession}>Create Class Session</button>
                      </div>

                    <div className="attendance-session-list">
                      {sessions.length === 0 ? (
                        <div className="community-empty">No class sessions yet.</div>
                      ) : (
                        sessions.map((s) => {
                          const sessionStatus = getAttendanceSessionStatus(s.starts_at, s.ends_at, nowMs);
                          return (
                          <button
                            key={s.id}
                            type="button"
                            className={`attendance-session-card ${Number(selectedSessionId) === Number(s.id) ? "active" : ""}`}
                            onClick={async () => {
                              setSelectedSessionId(s.id);
                              await loadAttendance(s.id);
                            }}
                          >
                            <div className="attendance-session-card-head">
                              <div className="member-name">{s.title}</div>
                              <span className={`attendance-session-badge ${sessionStatus.tone}`}>
                                {sessionStatus.label}
                              </span>
                            </div>
                            <div className="attendance-session-meta-row">
                              <span className="attendance-session-day">{formatAttendanceSessionDay(s.starts_at)}</span>
                              <span className="attendance-session-time">
                                {formatAttendanceSessionTimeRange(s.starts_at, s.ends_at)}
                              </span>
                            </div>
                            {s.notes ? <div className="attendance-session-note">{s.notes}</div> : null}
                            <div className="attendance-session-stats">
                              Present {s.present_count || 0} • Absent {s.absent_count || 0} • Late {s.late_count || 0} • Excused {s.excused_count || 0}
                            </div>
                          </button>
                          );
                        })
                      )}
                    </div>

                    {selectedSessionId && (
                      <div className="assignment-submissions attendance-mark-panel">
                        <div className="assignment-submissions-head">
                          <strong>Mark Attendance</strong>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedSessionId(null);
                              setAttendanceRows([]);
                              setAttendanceDrafts({});
                            }}
                          >
                            Close Session
                          </button>
                        </div>
                        {attendanceRows.length === 0 ? (
                          <div className="community-empty">No members found.</div>
                        ) : (
                          attendanceRows.map((row) => (
                            <div className="assignment-submission-item attendance-member-row" key={`att-${row.user_id}`}>
                              <div className="assignment-submission-head">
                                <img
                                  src={row.avatar_url ? (row.avatar_url.startsWith("http") ? row.avatar_url : `${API}${row.avatar_url}`) : DEFAULT_AVATAR}
                                  alt={row.username}
                                  onError={(e) => {
                                    e.currentTarget.src = DEFAULT_AVATAR;
                                  }}
                                />
                                <div>
                                  <div className="member-name">{row.display_name || row.username}</div>
                                  <div className="member-meta">@{row.username} • {row.community_role}</div>
                                </div>
                              </div>
                              <div className="assignment-grade-grid attendance-status-row">
                                <select
                                  className="attendance-status-select"
                                  value={attendanceDrafts[row.user_id] || "absent"}
                                  onChange={(e) =>
                                    setAttendanceDrafts((prev) => ({ ...prev, [row.user_id]: e.target.value }))
                                  }
                                  disabled={!isAttendanceManager || isSelectedSessionClosed}
                                >
                                  <option value="present">present</option>
                                  <option value="absent">absent</option>
                                  <option value="late">late</option>
                                  <option value="excused">excused</option>
                                </select>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                    {isCommunityModerator && (
                      <div className="attendance-member-view">
                        <div className="attendance-summary-grid">
                          <div className="attendance-summary-card">
                            <div className="attendance-summary-label">Lessons Attended</div>
                            <div className="attendance-summary-value">{attendanceSummary.lessons_attended || 0}</div>
                          </div>
                          <div className="attendance-summary-card missed">
                            <div className="attendance-summary-label">Lessons Missed</div>
                            <div className="attendance-summary-value">{attendanceSummary.lessons_missed || 0}</div>
                          </div>
                        </div>
                        <div className="attendance-history-list">
                          {attendanceRecords.length === 0 ? (
                            <div className="community-empty">No attendance records yet.</div>
                          ) : (
                            attendanceRecords.map((row) => (
                              <div key={`my-att-mod-${row.session_id}`} className="attendance-history-row">
                                <div className="member-name">{row.title || "Lesson"}</div>
                                <div className="member-meta">
                                  {formatAttendanceSessionDay(row.starts_at)} • {formatAttendanceSessionTimeRange(row.starts_at, null)}
                                </div>
                                <div className={`attendance-status-pill ${String(row.status || "").toLowerCase()}`}>
                                  {String(row.status || "absent")}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                      </>
                    ) : (
                      <div className="attendance-member-view">
                        <div className="attendance-summary-grid">
                          <div className="attendance-summary-card">
                            <div className="attendance-summary-label">Lessons Attended</div>
                            <div className="attendance-summary-value">{attendanceSummary.lessons_attended || 0}</div>
                          </div>
                          <div className="attendance-summary-card missed">
                            <div className="attendance-summary-label">Lessons Missed</div>
                            <div className="attendance-summary-value">{attendanceSummary.lessons_missed || 0}</div>
                          </div>
                        </div>
                        <div className="attendance-history-list">
                          {attendanceRecords.length === 0 ? (
                            <div className="community-empty">No attendance records yet.</div>
                          ) : (
                            attendanceRecords.map((row) => (
                              <div key={`my-att-${row.session_id}`} className="attendance-history-row">
                                <div className="member-name">{row.title || "Lesson"}</div>
                                <div className="member-meta">
                                  {formatAttendanceSessionDay(row.starts_at)} • {formatAttendanceSessionTimeRange(row.starts_at, null)}
                                </div>
                                <div className={`attendance-status-pill ${String(row.status || "").toLowerCase()}`}>
                                  {String(row.status || "absent")}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                )}
                {activeTab === "eclass" && !showCommunityMembershipGate && (
                  <section className="community-settings-panel community-eclass-panel">
                    <VineEClass
                      community={activeCommunity}
                      token={token}
                      currentUser={currentUser}
                      initialSession={eclassLiveSession}
                      onSessionChange={setEClassLiveSession}
                    />
                  </section>
                )}
                {activeTab === "assignments" && !showCommunityMembershipGate && (
                  <section className="community-settings-panel">
                    <div className="assignment-top-row">
                      <h4>Assignments</h4>
                      {isCommunityOwner && (
                        <div className="assignment-actions">
                          <button onClick={exportGradebookCsv}>Export Gradebook CSV</button>
                          <AssignmentGradebookExport
                            assignments={assignments}
                            isExporting={isExportingGradebookPdf}
                            selectedAssignmentId={gradebookPdfAssignmentId}
                            onSelectionChange={setGradebookPdfAssignmentId}
                            onExport={exportGradebookPdf}
                          />
                        </div>
                      )}
                    </div>
                    <div className="community-insights-grid">
                      <div className="community-calendar-card">
                        <div className="community-calendar-head">
                          <div className="community-calendar-title">
                            <span className="community-calendar-title-mark" aria-hidden="true">
                              <i />
                            </span>
                            <span className="community-calendar-title-copy">
                              <span>Assignment Calendar</span>
                              <strong>Plan your week</strong>
                              <small>Deadlines and class sessions are grouped by day.</small>
                            </span>
                          </div>
                          <div className="community-calendar-nav">
                            <button
                              type="button"
                              aria-label="Previous month"
                              onClick={() => {
                                setSelectedCalendarDay(null);
                                setCalendarMonth(
                                  new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1)
                                );
                              }}
                            >
                              ←
                            </button>
                            <span>
                              {calendarMonth.toLocaleDateString([], { month: "long", year: "numeric" })}
                            </span>
                            <button
                              type="button"
                              aria-label="Next month"
                              onClick={() => {
                                setSelectedCalendarDay(null);
                                setCalendarMonth(
                                  new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1)
                                );
                              }}
                            >
                              →
                            </button>
                          </div>
                        </div>
                        <div className="calendar-clarity-strip">
                          <div>
                            <span>Assignment deadlines</span>
                            <b>{monthAssignmentCount}</b>
                          </div>
                          <div>
                            <span>Class sessions</span>
                            <b>{monthSessionCount}</b>
                          </div>
                          <div className={dueSoonCount > 0 ? "attention" : ""}>
                            <span>Due in 3 days</span>
                            <b>{dueSoonCount}</b>
                          </div>
                        </div>
                        <div className="community-calendar-workspace">
                          <div className="community-calendar-board">
                            <div className="calendar-legend-row" aria-label="Calendar legend">
                              <span><i className="legend-dot assignment-window" /> Assignment active days</span>
                              <span><i className="legend-dot assignment" /> Assignment due date</span>
                              <span><i className="legend-dot session" /> Class session</span>
                              <span><i className="legend-dot today" /> Today</span>
                              <span><i className="legend-dot attended" /> Attended lesson</span>
                              <span><i className="legend-dot missed" /> Missed lesson</span>
                            </div>
                            {timelineStartDay && (
                              <div className="calendar-timeline-pill">
                                {timelineStartDay === timelineEndDay
                                  ? `This month has one assignment deadline on day ${timelineStartDay}.`
                                  : `Assignment deadline window: day ${timelineStartDay} to day ${timelineEndDay}.`}
                              </div>
                            )}
                            <div className="community-calendar-grid">
                              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, idx) => (
                                <div key={`head-${idx}-${d}`} className="calendar-day-head">{d}</div>
                              ))}
                              {monthCells.map((day, idx) => (
                                (() => {
                                  const attendanceForDay = day ? (attendanceRecordsByDay[day] || []) : [];
                                  const attendanceTone = getCalendarAttendanceTone(attendanceForDay);
                                  const assignmentWindowsForDay = day ? (assignmentWindowsByDay[day] || []) : [];
                                  const startsAssignmentWindow = assignmentWindowsForDay.some((item) => item.isStart);
                                  const dueAssignmentWindow = assignmentWindowsForDay.some((item) => item.isDue);
                                  return (
                                    <div
                                      key={`day-${idx}`}
                                      className={`calendar-day-cell ${day ? "" : "empty"} ${
                                        day && isCurrentMonthView && day === nowDate.getDate() ? "today" : ""
                                      } ${
                                        assignmentWindowsForDay.length > 0 ? "assignment-window" : ""
                                      } ${
                                        startsAssignmentWindow ? "assignment-window-start" : ""
                                      } ${
                                        dueAssignmentWindow ? "assignment-window-due" : ""
                                      } ${
                                        attendanceTone ? `attendance-${attendanceTone}` : ""
                                      } ${
                                        day && selectedCalendarDay === day ? "selected" : ""
                                      }`}
                                      role={day ? "button" : undefined}
                                      tabIndex={day ? 0 : undefined}
                                      onClick={day ? () => setSelectedCalendarDay(day) : undefined}
                                      onKeyDown={day ? (e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                          e.preventDefault();
                                          setSelectedCalendarDay(day);
                                        }
                                      } : undefined}
                                    >
                                      {day ? (
                                        <>
                                          <span>{day}</span>
                                          {assignmentWindowsForDay.length > 0 && (
                                            <div className="calendar-assignment-window-note">
                                              {dueAssignmentWindow
                                                ? "Due day"
                                                : `${assignmentWindowsForDay.length} active`}
                                            </div>
                                          )}
                                          {calendarItemsByDay[day]?.length > 0 && (() => {
                                            const dayItems = calendarItemsByDay[day];
                                            const assignmentsForDay = dayItems.filter((it) => it.type === "assignment");
                                            const sessionsForDay = dayItems.filter((it) => it.type === "session");
                                            return (
                                              <div className="calendar-marker-stack">
                                                {assignmentsForDay.slice(0, 2).map((item) => {
                                                  const meta = getAssignmentDeadlineMeta(item.when);
                                                  return (
                                                    <span
                                                      key={`assign-${item.id}`}
                                                      className={`calendar-deadline-chip ${meta.tone}`}
                                                      title={`${item.title}: ${formatSimpleDate(item.when)}`}
                                                    >
                                                      {meta.tone === "overdue" ? meta.label : `Due ${meta.label}`}
                                                    </span>
                                                  );
                                                })}
                                                {sessionsForDay.length > 0 && (
                                                  <span className="calendar-session-chip" title={`${sessionsForDay.length} class session${sessionsForDay.length === 1 ? "" : "s"}`}>
                                                    {sessionsForDay.length} session{sessionsForDay.length === 1 ? "" : "s"}
                                                  </span>
                                                )}
                                              </div>
                                            );
                                          })()}
                                          {attendanceForDay.length > 0 && (
                                            <div className="calendar-attendance-stack">
                                              {attendanceForDay.slice(0, 2).map((row) => {
                                                const meta = getAttendanceStatusMeta(row.status);
                                                return (
                                                  <span
                                                    key={`attendance-${row.session_id}`}
                                                    className={`calendar-attendance-chip ${meta.tone}`}
                                                    title={`${row.title || "Lesson"}: ${meta.label}`}
                                                  >
                                                    {meta.label}
                                                  </span>
                                                );
                                              })}
                                            </div>
                                          )}
                                          {calendarItemsByDay[day]?.length > 3 && (
                                            <div className="calendar-extra-count">
                                              +{calendarItemsByDay[day].length - 3}
                                            </div>
                                          )}
                                        </>
                                      ) : null}
                                    </div>
                                  );
                                })()
                              ))}
                          </div>
                            {selectedCalendarDayDate && (
                              <div className="calendar-day-detail-panel">
                            <div className="calendar-day-detail-head">
                              <div>
                                <span>Selected day</span>
                                <strong>
                                  {selectedCalendarDayDate.toLocaleDateString([], {
                                    weekday: "long",
                                    month: "short",
                                    day: "numeric",
                                  })}
                                </strong>
                              </div>
                              <button type="button" onClick={() => setSelectedCalendarDay(null)}>
                                Clear
                              </button>
                            </div>
                            {selectedCalendarDayAttendance.length === 0 && selectedCalendarDayItems.length === 0 && selectedCalendarDayWindows.length === 0 ? (
                              <div className="calendar-day-detail-empty">No lessons, active assignments, or deadlines recorded for this day.</div>
                            ) : (
                              <div className="calendar-day-detail-list">
                                {selectedCalendarDayAttendance.map((row) => {
                                  const meta = getAttendanceStatusMeta(row.status);
                                  return (
                                    <div key={`selected-attendance-${row.session_id}`} className="calendar-day-detail-row">
                                      <span className={`calendar-attendance-chip ${meta.tone}`}>{meta.label}</span>
                                      <div>
                                        <b>{row.title || "Class session"}</b>
                                        <small>{formatSimpleDate(row.starts_at)}</small>
                                      </div>
                                    </div>
                                    );
                                  })}
                                {selectedCalendarDayWindows
                                  .filter((item) => !item.isDue)
                                  .map((item) => (
                                    <div key={`selected-window-${item.id}`} className="calendar-day-detail-row">
                                      <span className="calendar-window-chip">Active</span>
                                      <div>
                                        <b>{item.title}</b>
                                        <small>{item.isStart ? "Assignment starts today" : "Assignment is open for work"}</small>
                                      </div>
                                    </div>
                                  ))}
                                {selectedCalendarDayItems
                                  .filter((item) => item.type === "assignment")
                                  .map((item) => {
                                    const meta = getAssignmentDeadlineMeta(item.when);
                                    return (
                                      <div key={`selected-assignment-${item.id}`} className="calendar-day-detail-row">
                                        <span className={`calendar-deadline-chip ${meta.tone}`}>
                                          {meta.tone === "overdue" ? meta.label : `Due ${meta.label}`}
                                        </span>
                                        <div>
                                          <b>{item.title}</b>
                                          <small>{formatSimpleDate(item.when)}</small>
                                        </div>
                                      </div>
                                    );
                                  })}
                              </div>
                            )}
                              </div>
                            )}
                          </div>
                          <aside className="community-calendar-upcoming">
                            <div className="calendar-upcoming-head">
                              <strong>Next up</strong>
                              <small>Coming deadlines and classes</small>
                            </div>
                            {upcomingCalendarItems.length === 0 ? (
                              <span className="calendar-upcoming-empty">No upcoming items.</span>
                            ) : (
                              upcomingCalendarItems.map((item) => (
                                <div key={`upcoming-${item.id}`} className="calendar-upcoming-row">
                                  <span className={`calendar-pill ${item.type}`}>
                                    {item.type === "assignment" ? "Due" : "Class"}
                                  </span>
                                  <span>
                                    <b>{item.title}</b>
                                    <small>{item.type === "assignment" ? "Assignment deadline" : "Class session"}</small>
                                  </span>
                                  <small>
                                    {formatSimpleDate(item.when)}
                                    {item.type === "assignment" ? ` • ${getAssignmentDeadlineMeta(item.when).label}` : ""}
                                  </small>
                                </div>
                              ))
                            )}
                          </aside>
                        </div>
                      </div>

                    </div>
                    {isCommunityOwner && (
                      <section className={`assignment-create-shell ${isAssignmentStudioOpen ? "is-open" : "is-collapsed"}`}>
                        <button
                          type="button"
                          className="assignment-create-toggle"
                          onClick={() => setIsAssignmentStudioOpen((current) => !current)}
                          aria-expanded={isAssignmentStudioOpen}
                          aria-controls="assignment-studio-body"
                        >
                          <span className="assignment-create-toggle-icon" aria-hidden="true" />
                          <span className="assignment-create-toggle-copy">
                            <span className="assignment-create-kicker">Assignment studio</span>
                            <strong>Set the next learner task</strong>
                            <small>
                              {isAssignmentStudioOpen ? "Draft in progress" : "Ready when you are"}
                            </small>
                          </span>
                          <span className="assignment-create-toggle-action">
                            {isAssignmentStudioOpen ? "Close" : "Open studio"}
                            <i aria-hidden="true" />
                          </span>
                        </button>
                        {isAssignmentStudioOpen && (
                          <div id="assignment-studio-body" className="assignment-create-body">
                            <div className="assignment-create-grid">
                          <label className="assignment-field assignment-field-wide">
                            <span className="assignment-field-label">Assignment title</span>
                            <input
                              placeholder="Name this task clearly"
                              value={assignmentTitle}
                              onChange={(e) => setAssignmentTitle(e.target.value)}
                              maxLength={160}
                            />
                          </label>
                          <label className="assignment-field assignment-field-wide">
                            <span className="assignment-field-label">Instructions</span>
                            <textarea
                              placeholder="Tell learners exactly what you expect."
                              value={assignmentInstructions}
                              onChange={(e) => setAssignmentInstructions(e.target.value)}
                            />
                          </label>
                          <label className="assignment-field assignment-deadline-field">
                            <span className="assignment-field-label">Deadline date and time</span>
                            <span className="assignment-field-hint">Pick when submissions close.</span>
                            <input
                              className="assignment-date-input"
                              type="datetime-local"
                              value={assignmentDueAt}
                              onChange={(e) => setAssignmentDueAt(e.target.value)}
                            />
                          </label>
                          <label className="assignment-field">
                            <span className="assignment-field-label">Assignment type</span>
                            <select
                              className="assignment-type-select"
                              value={assignmentType}
                              onChange={(e) => setAssignmentType(e.target.value)}
                            >
                              <option value="theory">Theory</option>
                              <option value="practical">Practical</option>
                            </select>
                          </label>
                          <label className="assignment-field">
                            <span className="assignment-field-label">Points</span>
                            <input
                              type="number"
                              min={0.1}
                              step={0.1}
                              value={assignmentPoints}
                              onChange={(e) => setAssignmentPoints(e.target.value)}
                              placeholder="100"
                            />
                          </label>
                          <label className="assignment-field assignment-field-wide">
                            <span className="assignment-field-label">Rubric</span>
                            <span className="assignment-field-hint">Optional grading notes for learners.</span>
                            <textarea
                              placeholder="Add a short rubric or leave this blank."
                              value={assignmentRubric}
                              onChange={(e) => setAssignmentRubric(e.target.value)}
                            />
                          </label>
                          <div className="assignment-field assignment-field-wide assignment-upload-field">
                            <span className="assignment-field-label">Attachment</span>
                            <span className="assignment-field-hint">Upload a PDF worksheet or a photo for visual questions.</span>
                            <label className="assignment-file-picker">
                              <span>Attach PDF or Photo</span>
                              <input
                                ref={assignmentFileInputRef}
                                type="file"
                                accept=".pdf,application/pdf,image/*,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif"
                                onChange={(e) => setAssignmentFile(e.target.files?.[0] || null)}
                              />
                            </label>
                            {assignmentFile && (
                              <div className="assignment-file-chip">
                                <span>{assignmentFile.name}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAssignmentFile(null);
                                    if (assignmentFileInputRef.current) {
                                      assignmentFileInputRef.current.value = "";
                                    }
                                  }}
                                >
                                  ×
                                </button>
                              </div>
                            )}
                          </div>
                            </div>
                            <div className="assignment-create-actions">
                              <span className="assignment-create-note">
                                Learners will see this as soon as you publish it.
                              </span>
                              <button onClick={createAssignment}>Create Assignment</button>
                            </div>
                          </div>
                        )}
                      </section>
                    )}
                    {isCommunityOwner && (
                      <AssignmentCommandCenter
                        assignments={assignments}
                        selectedAssignmentId={selectedAssignmentId}
                        remindingAssignmentId={remindingAssignmentId}
                        onReview={(assignmentId) => toggleAssignmentReview(assignmentId, { scrollIntoView: true })}
                        onRemind={sendAssignmentReminder}
                      />
                    )}
                    <div className="assignments-list">
                      {assignments.length === 0 ? (
                        <div className="community-empty">No assignments yet.</div>
                      ) : (
                        assignments.map((a) => {
                          const draftValue = submissionDrafts[a.id] || "";
                          const persistedDraft = savedDraftsMap[a.id] || "";
                          const practicalFiles = Array.isArray(submissionFiles[a.id]) ? submissionFiles[a.id] : [];
                          const isPractical = String(a.assignment_type || "theory").toLowerCase() === "practical";
                          const uploadedFilesCount = Array.isArray(a.viewer_submission_files)
                            ? a.viewer_submission_files.length
                            : (a.viewer_submission_attachment_url ? 1 : 0);
                          const viewerStatus = a.viewer_submission_status || "";
                          const assignmentTypeLabel = String(a.assignment_type || "theory");
                          const pastDue = isAssignmentPastDue(a);
                          const attempts = Number(a.viewer_submission_attempts || 0);
                          const submissionLocked = isPractical ? false : attempts >= 2;
                          const gradedLocked =
                            Boolean(a.viewer_submission_graded_at) ||
                            (a.viewer_submission_score !== null && a.viewer_submission_score !== undefined) ||
                            ["graded", "needs_revision", "missing"].includes(
                              String(viewerStatus || "").toLowerCase()
                            );
                          const hasImageAttachment = isAssignmentImageAttachment(a);
                          const visibleSubmissionIndex = Math.min(
                            assignmentSubmissionReaderIndex,
                            Math.max(0, assignmentSubmissions.length - 1)
                          );
                          const visibleSubmission = assignmentSubmissions[visibleSubmissionIndex] || null;
                          const visibleLearnerName =
                            visibleSubmission?.display_name || visibleSubmission?.username || "Learner submission";
                          return (
                            <div id={`assignment-${a.id}`} key={a.id} className={`assignment-row ${isCommunityMod ? "mod-view" : ""}`}>
                              <div className="assignment-card-head">
                                <div className="assignment-card-title-block">
                                  <div className="member-name">{a.title}</div>
                                  <div className="assignment-card-created">
                                    Published {formatAssignmentCreatedAt(a.created_at)}
                                  </div>
                                </div>
                                <div className="assignment-card-pill-row">
                                  <span className={`assignment-card-pill ${pastDue ? "danger" : "ok"}`}>
                                    {a.due_at ? `Due ${formatShortDate(a.due_at)}` : "No deadline"}
                                  </span>
                                  <span className="assignment-card-pill neutral">
                                    {a.points} pts
                                  </span>
                                  <span className="assignment-card-pill accent">
                                    {assignmentTypeLabel}
                                  </span>
                                </div>
                              </div>
                              {isCommunityOwner && a.due_at && !isAssignmentPastDue(a) && (
                                <div className="assignment-deadline-edit">
                                  <div className="assignment-deadline-edit-copy">
                                    <span>Extend deadline</span>
                                    <small>Choose the new close date and time.</small>
                                  </div>
                                  <input
                                    className="assignment-date-input"
                                    type="datetime-local"
                                    value={deadlineEdits[a.id] ?? toDatetimeLocalValue(a.due_at)}
                                    onChange={(e) =>
                                      setDeadlineEdits((prev) => ({ ...prev, [a.id]: e.target.value }))
                                    }
                                  />
                                  <button
                                    type="button"
                                    onClick={() => extendAssignmentDeadline(a.id)}
                                  >
                                    Extend deadline
                                  </button>
                                </div>
                              )}
                              {isCommunityOwner && a.due_at && isAssignmentPastDue(a) && (
                                <div className="assignment-deadline-locked">
                                  <div className="assignment-deadline-edit-copy">
                                    <span>Resurrect deadline</span>
                                    <small>Owner power: reopen submissions with a new future close time.</small>
                                  </div>
                                  <input
                                    className="assignment-date-input"
                                    type="datetime-local"
                                    min={toDatetimeLocalValue(new Date())}
                                    value={deadlineEdits[a.id] ?? toDatetimeLocalValue(new Date(Date.now() + 24 * 60 * 60 * 1000))}
                                    onChange={(e) =>
                                      setDeadlineEdits((prev) => ({ ...prev, [a.id]: e.target.value }))
                                    }
                                  />
                                  <button
                                    type="button"
                                    onClick={() => extendAssignmentDeadline(a.id, { resurrect: true })}
                                  >
                                    Resurrect deadline
                                  </button>
                                </div>
                              )}
                              <div className="assignment-card-timeline">
                                <span className={`assignment-card-timeline-pill ${pastDue ? "danger" : "ok"}`}>
                                  {formatAssignmentCountdown(a.due_at)}
                                </span>
                                <span className="assignment-card-timeline-copy">
                                  Created {formatAssignmentCreatedAt(a.created_at)}
                                </span>
                              </div>
                              {pastDue && (
                                <div className="assignment-due-warning">Submission window closed (past due date)</div>
                              )}
                              {a.instructions && <div className="assignment-body">{a.instructions}</div>}
                              {a.attachment_url && (
                                <div className="assignment-attachment">
                                  {hasImageAttachment ? (
                                    <a
                                      className="assignment-image-attachment"
                                      href={a.attachment_url}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      <img src={a.attachment_url} alt={a.attachment_name || "Assignment photo"} />
                                      <span>{a.attachment_name || "Assignment photo"}</span>
                                    </a>
                                  ) : (
                                    <a
                                      href={a.attachment_url}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      📄 {a.attachment_name || "Assignment attachment"}
                                    </a>
                                  )}
                                </div>
                              )}
                              {a.rubric && <div className="assignment-rubric"><strong>Rubric:</strong> {a.rubric}</div>}
                              <div className="assignment-card-metrics">
                                <span className="assignment-card-metric">
                                  Submissions: {a.submission_count || 0}
                                </span>
                                {isCommunityOwner && isPractical
                                  ? (
                                      <span className="assignment-card-metric">
                                        {Number(a.submission_count || 0) > 0
                                          ? "Learner files ready for review"
                                          : "No learner uploads yet"}
                                      </span>
                                    )
                                  : isPractical
                                    ? (
                                      <span className="assignment-card-metric">
                                        {a.viewer_submitted_at
                                          ? `Last submitted: ${formatSubmissionRelativeTime(a.viewer_submitted_at)}`
                                          : "No upload yet for this practical assignment"}
                                      </span>
                                    )
                                    : (
                                        a.viewer_submission_status ? (
                                          <span className="assignment-card-metric">
                                            Your status: {a.viewer_submission_status}
                                          </span>
                                        ) : null
                                      )}
                                {!isCommunityOwner && a.viewer_submission_score !== null && a.viewer_submission_score !== undefined ? (
                                  <span className="assignment-card-metric">Score: {a.viewer_submission_score}</span>
                                ) : null}
                                {!isCommunityOwner && isPractical && uploadedFilesCount > 0 ? (
                                  <span className="assignment-card-metric">Files uploaded: {uploadedFilesCount}</span>
                                ) : null}
                                {!isCommunityOwner && !isPractical && attempts > 0 ? (
                                  <span className="assignment-card-metric">Attempts: {attempts}/2</span>
                                ) : null}
                              </div>
                              {a.viewer_submission_content && (
                                <div className="assignment-my-submission">
                                  <div className="assignment-my-submission-title">
                                    Your latest submission
                                    {a.viewer_submitted_at
                                      ? ` • ${new Date(a.viewer_submitted_at).toLocaleString()}`
                                      : ""}
                                  </div>
                                  <div className="assignment-body">{a.viewer_submission_content}</div>
                                </div>
                              )}
                              {Array.isArray(a.viewer_submission_files) && a.viewer_submission_files.length > 0 ? (
                                <div className="assignment-attachment">
                                  {a.viewer_submission_files.map((f, i) => (
                                    <div key={`my-sub-file-${a.id}-${i}`} className="community-file-chip">
                                      <button
                                        type="button"
                                        className="assignment-file-download"
                                        onClick={() => downloadPracticalSubmissionFile({
                                          assignmentId: a.id,
                                          fileId: f.id,
                                          fileName: f.file_name || `Uploaded file ${i + 1}`,
                                        })}
                                        disabled={downloadingSubmissionFileKey === `file-${f.id}`}
                                        title={`Download ${f.file_name || `uploaded file ${i + 1}`}`}
                                      >
                                        {downloadingSubmissionFileKey === `file-${f.id}`
                                          ? "Downloading..."
                                          : `📎 ${f.file_name || `Uploaded file ${i + 1}`}`}
                                      </button>
                                      {isPractical && !pastDue && !gradedLocked && (
                                        <button
                                          type="button"
                                          className="assignment-file-remove"
                                          onClick={() => requestPracticalSubmissionFileDelete({
                                            assignmentId: a.id,
                                            fileId: f.id,
                                            fileName: f.file_name || `Uploaded file ${i + 1}`,
                                          })}
                                          disabled={deletingSubmissionFileKey === `file-${f.id}`}
                                          title="Delete file"
                                          aria-label={`Delete ${f.file_name || `uploaded file ${i + 1}`}`}
                                        >
                                          ×
                                        </button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : a.viewer_submission_attachment_url ? (
                                <div className="assignment-attachment">
                                  <div className="community-file-chip">
                                    <button
                                      type="button"
                                      className="assignment-file-download"
                                      onClick={() => downloadPracticalSubmissionFile({
                                        assignmentId: a.id,
                                        submissionId: a.viewer_submission_id,
                                        fileName: a.viewer_submission_attachment_name || "Your uploaded file",
                                      })}
                                      disabled={downloadingSubmissionFileKey === `submission-${a.viewer_submission_id}`}
                                    >
                                      {downloadingSubmissionFileKey === `submission-${a.viewer_submission_id}`
                                        ? "Downloading..."
                                        : `📎 ${a.viewer_submission_attachment_name || "Your uploaded file"}`}
                                    </button>
                                    {isPractical && !pastDue && !gradedLocked && (
                                      <button
                                        type="button"
                                        className="assignment-file-remove"
                                        onClick={() => requestPracticalSubmissionFileDelete({
                                          assignmentId: a.id,
                                          submissionId: a.viewer_submission_id,
                                          fileName: a.viewer_submission_attachment_name || "Your uploaded file",
                                        })}
                                        disabled={deletingSubmissionFileKey === `submission-${a.viewer_submission_id}`}
                                        title="Delete file"
                                        aria-label={`Delete ${a.viewer_submission_attachment_name || "uploaded file"}`}
                                      >
                                        ×
                                      </button>
                                    )}
                                  </div>
                                </div>
                              ) : null}
                              {!isCommunityOwner && Number(activeCommunity.is_member) === 1 && (
                                <>
                                  {!submissionLocked && !gradedLocked ? (
                                    <div className="assignment-submit-row">
                                      {!isPractical && (
                                        <textarea
                                          placeholder="Write your answer/submission"
                                          value={draftValue || persistedDraft}
                                          onChange={(e) => {
                                            touchVineActivity();
                                            setSubmissionDrafts((prev) => ({ ...prev, [a.id]: e.target.value }));
                                          }}
                                          disabled={pastDue}
                                        />
                                      )}
                                      {isPractical && (
                                        <label className="assignment-file-picker">
                                          <span>
                                            {practicalFiles.length > 0
                                              ? `${practicalFiles.length} file(s) selected`
                                              : "Upload PPT/XLS/DOC/Access/PUB/PDF"}
                                          </span>
                                          <input
                                            type="file"
                                            accept=".ppt,.pptx,.xls,.xlsx,.doc,.docx,.mdb,.accdb,.pub,.pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/x-msaccess,application/vnd.ms-access,application/vnd.ms-publisher,application/pdf"
                                            multiple
                                            onChange={(e) => {
                                              touchVineActivity();
                                              addPracticalSubmissionFiles(a.id, e.target.files);
                                              e.target.value = "";
                                            }}
                                            disabled={pastDue}
                                          />
                                        </label>
                                      )}
                                      {isPractical && practicalFiles.length > 0 && (
                                        <div className="community-files-list">
                                          {practicalFiles.map((f, i) => (
                                            <div key={`practical-file-${a.id}-${i}`} className="community-file-chip">
                                              <span>{f.name}</span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setSubmissionFiles((prev) => ({
                                                    ...prev,
                                                    [a.id]: practicalFiles.filter((_, idx) => idx !== i),
                                                  }))
                                                }
                                                title="Remove file"
                                              >
                                                ×
                                              </button>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                      <div className="assignment-submit-actions">
                                        {!isPractical && (
                                          <button className="assignment-save-draft-btn" type="button" onClick={() => saveAssignmentDraft(a.id)} disabled={pastDue}>
                                            Save Draft
                                          </button>
                                        )}
                                        <button type="button" onClick={() => submitAssignment(a.id, a.assignment_type)} disabled={pastDue}>
                                          {isPractical ? "Submit" : (viewerStatus ? "Resubmit" : "Submit")}
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="assignment-lock-note">
                                      {gradedLocked
                                        ? "Assignment already graded. Resubmission is closed."
                                        : "Submission locked: you already used 2/2 attempts."}
                                    </div>
                                  )}
                                </>
                              )}
                              {isCommunityOwner && (
                                <div className="assignment-mod-row">
                                  <button onClick={() => toggleAssignmentReview(a.id)}>
                                    {selectedAssignmentId === a.id ? "Hide submissions" : "Review submissions"}
                                  </button>
                                  {String(a.assignment_type || "theory").toLowerCase() === "theory" && (
                                    <button onClick={() => exportSubmittedWorkPdf(a)}>
                                      Submitted Work PDF
                                    </button>
                                  )}
                                  <button
                                    className="assignment-delete-btn"
                                    onClick={() => deleteAssignment(a)}
                                  >
                                    Delete assignment
                                  </button>
                                </div>
                              )}
                              {isCommunityOwner && selectedAssignmentId === a.id && (
                                <div
                                  id={`assignment-submission-reader-${a.id}`}
                                  className="assignment-submissions assignment-submission-reader"
                                >
                                  <div className="assignment-submissions-head">
                                    <div className="assignment-submissions-head-copy">
                                      <strong>Submissions</strong>
                                      <small>
                                        {assignmentSubmissions.length === 1
                                          ? "1 learner response waiting here."
                                          : `${assignmentSubmissions.length} learner responses waiting here.`}
                                      </small>
                                    </div>
                                    <button
                                      type="button"
                                      className="assignment-submissions-close"
                                      onClick={() => toggleAssignmentReview(a.id)}
                                    >
                                      Close
                                    </button>
                                  </div>
                                  {assignmentSubmissions.length === 0 ? (
                                    <div className="community-empty">No submissions yet.</div>
                                  ) : (
                                    <>
                                      <AssignmentSubmissionNavigator
                                        currentIndex={visibleSubmissionIndex}
                                        learnerName={visibleLearnerName}
                                        total={assignmentSubmissions.length}
                                        onSelect={(nextIndex) => selectAssignmentSubmissionPage(a.id, nextIndex)}
                                      />
                                      {assignmentSubmissions.slice(visibleSubmissionIndex, visibleSubmissionIndex + 1).map((s) => {
                                      const draft = gradingDrafts[s.id] || { score: "", feedback: "", status: "graded" };
                                      const submissionFilesCount = Array.isArray(s.submission_files)
                                        ? s.submission_files.length
                                        : (s.attachment_url ? 1 : 0);
                                      const learnerLocked =
                                        Boolean(s.graded_at) ||
                                        s.score !== null && s.score !== undefined ||
                                        ["graded", "needs_revision", "missing"].includes(
                                          String(s.status || "").toLowerCase()
                                        );
                                      return (
                                        <div key={s.id} className="assignment-submission-item">
                                          <div className="assignment-submission-head">
                                            <img
                                              src={s.avatar_url ? (s.avatar_url.startsWith("http") ? s.avatar_url : `${API}${s.avatar_url}`) : DEFAULT_AVATAR}
                                              alt={s.username}
                                              onError={(e) => {
                                                e.currentTarget.src = DEFAULT_AVATAR;
                                              }}
                                            />
                                            <div className="assignment-submission-identity">
                                              <div className="member-name">{s.display_name || s.username}</div>
                                              <div className="member-meta">@{s.username}</div>
                                            </div>
                                            <div className="assignment-submission-pill-row">
                                              <span className="assignment-submission-pill">
                                                {formatSimpleDate(s.submitted_at)}
                                              </span>
                                              {submissionFilesCount > 0 && (
                                                <span className="assignment-submission-pill neutral">
                                                  Files: {submissionFilesCount}
                                                </span>
                                              )}
                                              {learnerLocked && (
                                                <span className="assignment-submission-pill locked">
                                                  Learner locked
                                                </span>
                                              )}
                                            </div>
                                            <button
                                              type="button"
                                              className="assignment-submission-delete-btn"
                                              onClick={() => deleteAssignmentSubmission(a.id, s)}
                                              disabled={Number(deletingSubmissionId) === Number(s.id)}
                                            >
                                              {Number(deletingSubmissionId) === Number(s.id)
                                                ? "Deleting..."
                                                : "Delete submission"}
                                            </button>
                                          </div>
                                          <div className="assignment-body">{s.content || "No content"}</div>
                                          {String(a.assignment_type || "").toLowerCase() === "practical" && submissionFilesCount > 0 && (
                                            <div className="assignment-submission-archive-row">
                                              <button
                                                type="button"
                                                className="assignment-submission-archive-btn"
                                                onClick={() => downloadPracticalSubmissionArchive({
                                                  assignmentId: a.id,
                                                  submissionId: s.id,
                                                  learnerName: s.display_name || s.username,
                                                })}
                                                disabled={downloadingSubmissionFileKey === `archive-${s.id}`}
                                              >
                                                {downloadingSubmissionFileKey === `archive-${s.id}`
                                                  ? "Preparing ZIP..."
                                                  : `Download all ${submissionFilesCount} files`}
                                              </button>
                                              <small>One ZIP named after {s.display_name || s.username}</small>
                                            </div>
                                          )}
                                          {Array.isArray(s.submission_files) && s.submission_files.length > 0 ? (
                                            <div className="assignment-attachment">
                                              {s.submission_files.map((f, i) => (
                                                <div key={`submission-file-${s.id}-${i}`} className="community-file-chip">
                                                  <button
                                                    type="button"
                                                    className="assignment-file-download"
                                                    onClick={() => downloadPracticalSubmissionFile({
                                                      assignmentId: a.id,
                                                      fileId: f.id,
                                                      fileName: f.file_name || `Submitted file ${i + 1}`,
                                                    })}
                                                    disabled={downloadingSubmissionFileKey === `file-${f.id}`}
                                                  >
                                                    {downloadingSubmissionFileKey === `file-${f.id}`
                                                      ? "Downloading..."
                                                      : `📎 ${f.file_name || `Submitted file ${i + 1}`}`}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    className="assignment-file-remove"
                                                    onClick={() => requestPracticalSubmissionFileDelete({
                                                      assignmentId: a.id,
                                                      fileId: f.id,
                                                      submissionId: s.id,
                                                      fileName: f.file_name || `Submitted file ${i + 1}`,
                                                      ownerView: true,
                                                    })}
                                                    disabled={deletingSubmissionFileKey === `file-${f.id}`}
                                                    title={`Delete ${f.file_name || `submitted file ${i + 1}`}`}
                                                    aria-label={`Delete ${f.file_name || `submitted file ${i + 1}`}`}
                                                  >
                                                    ×
                                                  </button>
                                                </div>
                                              ))}
                                            </div>
                                          ) : s.attachment_url ? (
                                            <div className="assignment-attachment">
                                              <div className="community-file-chip">
                                                <button
                                                  type="button"
                                                  className="assignment-file-download"
                                                  onClick={() => downloadPracticalSubmissionFile({
                                                    assignmentId: a.id,
                                                    submissionId: s.id,
                                                    fileName: s.attachment_name || "Submitted file",
                                                  })}
                                                  disabled={downloadingSubmissionFileKey === `submission-${s.id}`}
                                                >
                                                  {downloadingSubmissionFileKey === `submission-${s.id}`
                                                    ? "Downloading..."
                                                    : `📎 ${s.attachment_name || "Submitted file"}`}
                                                </button>
                                                <button
                                                  type="button"
                                                  className="assignment-file-remove"
                                                  onClick={() => requestPracticalSubmissionFileDelete({
                                                    assignmentId: a.id,
                                                    submissionId: s.id,
                                                    fileName: s.attachment_name || "Submitted file",
                                                    ownerView: true,
                                                  })}
                                                  disabled={deletingSubmissionFileKey === `submission-${s.id}`}
                                                  title={`Delete ${s.attachment_name || "submitted file"}`}
                                                  aria-label={`Delete ${s.attachment_name || "submitted file"}`}
                                                >
                                                  ×
                                                </button>
                                              </div>
                                            </div>
                                          ) : null}
                                          {learnerLocked && (
                                            <div className="assignment-lock-note">
                                              Learner uploads are locked. You can revise this grade at any time.
                                            </div>
                                          )}
                                          <div className="assignment-grade-shell">
                                            <div className="assignment-grade-shell-head">
                                              <strong>{learnerLocked ? "Update this grade" : "Grade this submission"}</strong>
                                              <small>
                                                {learnerLocked
                                                  ? "Changes save immediately while learner uploads remain locked."
                                                  : "Score it, choose a status, and leave guidance for the learner."}
                                              </small>
                                            </div>
                                            <div className="assignment-grade-grid">
                                              <label className="assignment-grade-field">
                                                <span>Score</span>
                                                <input
                                                  type="number"
                                                  step="0.1"
                                                  min={0}
                                                  max={Number(a.points) > 0 ? a.points : undefined}
                                                  value={draft.score}
                                                  onChange={(e) =>
                                                    setGradingDrafts((prev) => ({
                                                      ...prev,
                                                      [s.id]: { ...draft, score: e.target.value },
                                                    }))
                                                  }
                                                  placeholder="Score"
                                                />
                                              </label>
                                              <label className="assignment-grade-field">
                                                <span>Status</span>
                                                <select
                                                  value={draft.status || "graded"}
                                                  onChange={(e) =>
                                                    setGradingDrafts((prev) => ({
                                                      ...prev,
                                                      [s.id]: { ...draft, status: e.target.value },
                                                    }))
                                                  }
                                                >
                                                  <option value="graded">graded</option>
                                                  <option value="needs_revision">needs revision</option>
                                                  <option value="missing">missing</option>
                                                </select>
                                              </label>
                                              <label className="assignment-grade-field assignment-grade-field-wide">
                                                <span>Feedback</span>
                                                <textarea
                                                  placeholder="Feedback"
                                                  value={draft.feedback || ""}
                                                  onChange={(e) =>
                                                    setGradingDrafts((prev) => ({
                                                      ...prev,
                                                      [s.id]: { ...draft, feedback: e.target.value },
                                                    }))
                                                  }
                                                />
                                              </label>
                                              <div className="assignment-grade-action">
                                                <button
                                                  onClick={() => gradeSubmission(s.id)}
                                                  disabled={Number(gradingSubmissionId) === Number(s.id)}
                                                >
                                                  {Number(gradingSubmissionId) === Number(s.id)
                                                    ? "Saving..."
                                                    : learnerLocked ? "Update Grade" : "Save Grade"}
                                                </button>
                                              </div>
                                            </div>
                                          </div>
                                          <AssignmentGradeHistory history={s.grade_history} />
                                        </div>
                                      );
                                      })}
                                      <AssignmentSubmissionNavigator
                                        currentIndex={visibleSubmissionIndex}
                                        learnerName={visibleLearnerName}
                                        placement="bottom"
                                        total={assignmentSubmissions.length}
                                        onSelect={(nextIndex) => selectAssignmentSubmissionPage(a.id, nextIndex)}
                                      />
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                    <div className="assignment-badges-panel">
                      <div className="assignment-badges-head">
                        <div className="assignment-badges-heading-copy">
                          <span className="assignment-badges-kicker">Learner highlights</span>
                          <h5>Badges & Streaks</h5>
                          <p>Spot the most consistent, on-time, and high-achieving learners in this community.</p>
                        </div>
                        <div className="assignment-badges-overview" aria-label="Badge highlights overview">
                          <div>
                            <span>Learners</span>
                            <strong>{badgeHighlightRows.length}</strong>
                          </div>
                          <div>
                            <span>Active streaks</span>
                            <strong>{activeBadgeStreakCount}</strong>
                          </div>
                          <div>
                            <span>Badges earned</span>
                            <strong>{earnedLearningBadgeCount}</strong>
                          </div>
                        </div>
                      </div>
                      {badgeHighlightRows.length === 0 ? (
                        <div className="community-empty">No learner streak data yet.</div>
                      ) : (
                        <div className="assignment-badges-list">
                          {badgeHighlightRows.map((row, index) => {
                            const learnerBadges = sortLearningBadges(row.badges);
                            const averageLabel = row.avg_percent !== null && row.avg_percent !== undefined
                              ? `${row.avg_percent}%`
                              : (row.avg_score ?? "-");

                            return (
                              <button
                                type="button"
                                key={`badge-${row.id}`}
                                className="assignment-badge-row"
                                onClick={() => navigate(`/vine/profile/${row.username}`)}
                                aria-label={`Open ${row.display_name || row.username}'s profile`}
                              >
                                <span className="assignment-badge-rank" aria-label={`Rank ${index + 1}`}>
                                  {String(index + 1).padStart(2, "0")}
                                </span>
                                <span className="assignment-badge-avatar">
                                  <img
                                    src={
                                      row.avatar_url
                                        ? (row.avatar_url.startsWith("http") ? row.avatar_url : `${API}${row.avatar_url}`)
                                        : DEFAULT_AVATAR
                                    }
                                    alt=""
                                    onError={(e) => {
                                      e.currentTarget.src = DEFAULT_AVATAR;
                                    }}
                                  />
                                  {Number(row.current_streak || 0) > 0 && (
                                    <span title={`${row.current_streak} consecutive on-time submissions`}>
                                      {row.current_streak}
                                    </span>
                                  )}
                                </span>
                                <div className="assignment-badge-body">
                                  <div className="assignment-badge-identity">
                                    <div>
                                      <div className="member-name">
                                        {row.display_name || row.username}
                                        {Number(row.is_verified) === 1 && (
                                          <VineVerificationBadge size={16} label="Verified" />
                                        )}
                                      </div>
                                      <div className="member-meta">@{row.username}</div>
                                    </div>
                                    <span className="assignment-badge-profile-cue" aria-hidden="true">
                                      View profile <span>›</span>
                                    </span>
                                  </div>
                                  <div className="assignment-badge-stats">
                                    <span className="assignment-badge-stat">
                                      <small>Streak</small>
                                      <strong>{row.current_streak || 0}</strong>
                                    </span>
                                    <span className="assignment-badge-stat">
                                      <small>On time</small>
                                      <strong>{row.total_on_time || 0}</strong>
                                    </span>
                                    <span className="assignment-badge-stat">
                                      <small>Average</small>
                                      <strong>{averageLabel}</strong>
                                    </span>
                                  </div>
                                  <div className="assignment-badges-chips">
                                    {learnerBadges.length > 0
                                      ? learnerBadges.map((badge) => (
                                          <span
                                            key={`${row.id}-${badge}`}
                                            className={`assignment-badge-chip ${getLearningBadgeTone(badge)}`}
                                          >
                                            {badge}
                                          </span>
                                        ))
                                      : <span className="assignment-badge-chip muted">Building momentum</span>}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="assignment-badges-legend">
                        <div className="assignment-badges-legend-copy">
                          <span className="assignment-badges-kicker">How badges are earned</span>
                          <h6>Recognition that follows the work</h6>
                          <p>Streak tracks consecutive on-time work, while the average uses graded submissions in this community.</p>
                        </div>
                        <div className="assignment-badges-legend-grid">
                          <div>
                            <span aria-hidden="true">🔥</span>
                            <strong>On-Time Streak</strong>
                            <small>3+ in a row</small>
                          </div>
                          <div>
                            <span aria-hidden="true">🎯</span>
                            <strong>Perfect Score</strong>
                            <small>At least one full score</small>
                          </div>
                          <div>
                            <span aria-hidden="true">📚</span>
                            <strong>Consistent Learner</strong>
                            <small>5+ submissions</small>
                          </div>
                          <div>
                            <span aria-hidden="true">🏅</span>
                            <strong>High Achiever</strong>
                            <small>85%+ across 3 graded tasks</small>
                          </div>
                        </div>
                      </div>
                    </div>
                  </section>
                )}
                {activeTab === "quests" && !showCommunityMembershipGate && (
                  <CommunityQuests
                    communityId={activeCommunity.id}
                    viewerRole={activeCommunity.viewer_role}
                  />
                )}
                {activeTab === "library" && !showCommunityMembershipGate && (
                  <section className="community-settings-panel community-library-panel">
                    <div className="community-library-titlebar">
                      <div className="community-library-titlemark" aria-hidden="true">
                        <svg viewBox="0 0 24 24" focusable="false">
                          <path d="M5 4.75A2.75 2.75 0 0 1 7.75 2h8.5A2.75 2.75 0 0 1 19 4.75v14.5A2.75 2.75 0 0 1 16.25 22h-8.5A2.75 2.75 0 0 1 5 19.25V4.75Z" />
                          <path d="M8.5 6.5h7M8.5 10h7M8.5 13.5h4.75" />
                        </svg>
                      </div>
                      <div className="community-library-titlecopy">
                        <span>Community resource room</span>
                        <h4>Library</h4>
                      </div>
                      <div className="community-library-access">
                        <i aria-hidden="true" />
                        Members only
                      </div>
                    </div>
                    <div className="community-library-hero">
                      <div className="community-library-hero-copy">
                        <span className="community-library-kicker">Curated for {activeCommunity.name}</span>
                        <strong>Study shelf</strong>
                        <p>Keep PDFs, Word documents, spreadsheets, and reference material together for learners.</p>
                      </div>
                      <div className="community-library-hero-stats">
                        <span>
                          <strong>{libraryItems.length}</strong>
                          <small>{libraryItems.length === 1 ? "Document" : "Documents"}</small>
                        </span>
                        <span>
                          <strong>{librarySupportFiles.length}</strong>
                          <small>{librarySupportFiles.length === 1 ? "Support pack" : "Support packs"}</small>
                        </span>
                      </div>
                    </div>
                    <div className="library-stack">
                      <div className="library-section library-document-section">
                        <div className="library-section-head">
                          <div>
                            <strong>Document shelf</strong>
                            <p>Past papers, handouts, Word files, and spreadsheets ready to open or download.</p>
                          </div>
                          <span className="library-section-count">
                            {libraryItems.length} {libraryItems.length === 1 ? "resource" : "resources"}
                          </span>
                        </div>
                        {isCommunityOwner && (
                          <div className="library-upload-console">
                            <div className="library-upload-console-head">
                              <div className="library-upload-mode" role="group" aria-label="Library upload type">
                                <button
                                  type="button"
                                  className={libraryUploadMode === "document" ? "is-active" : ""}
                                  onClick={() => setLibraryUploadMode("document")}
                                  disabled={isUploadingLibraryFile}
                                >
                                  Single document
                                </button>
                                <button
                                  type="button"
                                  className={libraryUploadMode === "folder" ? "is-active" : ""}
                                  onClick={() => setLibraryUploadMode("folder")}
                                  disabled={isUploadingLibraryFile}
                                >
                                  Full folder
                                </button>
                              </div>
                              <span className="library-upload-destination">
                                Uploading to <strong>{libraryFolderPath || "Root shelf"}</strong>
                              </span>
                            </div>

                            {libraryUploadMode === "document" ? (
                              <div className="library-upload-row">
                                <label className="library-upload-field">
                                  <span>Resource title</span>
                                  <input
                                    type="text"
                                    placeholder="Name this resource"
                                    value={libraryTitle}
                                    maxLength={180}
                                    onChange={(e) => setLibraryTitle(e.target.value)}
                                  />
                                </label>
                                <label className="library-file-picker">
                                  <span>Document file</span>
                                  <strong>
                                    {libraryFile ? libraryFile.name : "Choose PDF, Word, or Excel file"}
                                  </strong>
                                  <input
                                    ref={libraryFileInputRef}
                                    type="file"
                                    accept={LIBRARY_DOCUMENT_ACCEPT}
                                    onChange={(e) => setLibraryFile(e.target.files?.[0] || null)}
                                  />
                                </label>
                                <button
                                  type="button"
                                  className="library-upload-submit"
                                  onClick={uploadLibraryFile}
                                  disabled={isUploadingLibraryFile}
                                >
                                  {isUploadingLibraryFile ? "Posting document..." : "Post to library"}
                                </button>
                              </div>
                            ) : (
                              <div className="library-folder-upload">
                                <label className="library-folder-picker">
                                  <span className="library-folder-picker-icon" aria-hidden="true" />
                                  <span className="library-folder-picker-copy">
                                    <strong>
                                      {libraryFolderFiles.length > 0
                                        ? `${libraryFolderFiles.length} supported ${libraryFolderFiles.length === 1 ? "document" : "documents"} selected`
                                        : "Choose a folder from this device"}
                                    </strong>
                                    <small>Nested folders stay in the same order. PDF, Word, and Excel only.</small>
                                  </span>
                                  <span className="library-folder-picker-action">Browse folder</span>
                                  <input
                                    ref={libraryFolderInputRef}
                                    type="file"
                                    accept={LIBRARY_DOCUMENT_ACCEPT}
                                    multiple
                                    webkitdirectory=""
                                    onChange={(e) => selectLibraryFolderFiles(e.target.files)}
                                  />
                                </label>
                                <button
                                  type="button"
                                  className="library-upload-submit library-folder-submit"
                                  onClick={uploadLibraryFolder}
                                  disabled={isUploadingLibraryFile || libraryFolderFiles.length === 0}
                                >
                                  {isUploadingLibraryFile
                                    ? `Uploading ${libraryFolderUploadProgress.completed}/${libraryFolderUploadProgress.total}`
                                    : "Post full folder"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="library-browser-toolbar">
                          <nav className="library-breadcrumbs" aria-label="Document shelf folders">
                            <button
                              type="button"
                              className={!libraryFolderPath ? "is-current" : ""}
                              onClick={() => setLibraryFolderPath("")}
                            >
                              Document shelf
                            </button>
                            {libraryBreadcrumbs.map((crumb, index) => (
                              <span key={crumb.path}>
                                <i aria-hidden="true">/</i>
                                <button
                                  type="button"
                                  className={index === libraryBreadcrumbs.length - 1 ? "is-current" : ""}
                                  onClick={() => setLibraryFolderPath(crumb.path)}
                                >
                                  {crumb.label}
                                </button>
                              </span>
                            ))}
                          </nav>
                          <span className="library-browser-count">
                            {libraryFolderView.childFolders.length} folders · {libraryFolderView.directFiles.length} files
                          </span>
                        </div>

                        {libraryFolderView.childFolders.length > 0 && (
                          <div className="library-folder-grid">
                            {libraryFolderView.childFolders.map((folder) => (
                              <button
                                type="button"
                                className="library-folder-card"
                                key={folder.path}
                                onClick={() => setLibraryFolderPath(folder.path)}
                              >
                                <span className="library-folder-card-icon" aria-hidden="true" />
                                <span>
                                  <strong>{folder.name}</strong>
                                  <small>
                                    {folder.documentCount} {folder.documentCount === 1 ? "document" : "documents"}
                                  </small>
                                </span>
                                <i aria-hidden="true">›</i>
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="library-grid">
                          {libraryFolderView.directFiles.length === 0 && libraryFolderView.childFolders.length === 0 ? (
                            <div className="community-empty">
                              {libraryFolderPath
                                ? "This folder has no documents yet."
                                : "No documents in the library yet."}
                            </div>
                          ) : (
                            libraryFolderView.directFiles.map((item) => {
                              const documentMeta = getLibraryDocumentMeta(item);
                              const fileUrl = toCommunityMediaUrl(item.file_url || item.pdf_url);
                              const isPdf = documentMeta.extension === "pdf";
                              return (
                                <div
                                  key={`library-${item.id}`}
                                  className="library-card"
                                  role="button"
                                  tabIndex={0}
                                  onClick={() => openLibraryDocument(item)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      openLibraryDocument(item);
                                    }
                                  }}
                                >
                                  <div className={`library-thumb library-thumb-${documentMeta.tone}`}>
                                    {isPdf ? (
                                      <object
                                        data={`${fileUrl}#page=1&view=FitH`}
                                        type="application/pdf"
                                        className="library-thumb-preview"
                                        aria-label={item.title}
                                      >
                                        <span>PDF</span>
                                      </object>
                                    ) : (
                                      <div className="library-file-mark" aria-hidden="true">
                                        <span>{documentMeta.label}</span>
                                      </div>
                                    )}
                                    <div className="library-thumb-overlay">{documentMeta.label}</div>
                                  </div>
                                  <div className="library-meta">
                                    <strong>{item.title}</strong>
                                    {item.file_name && (
                                      <span className="library-file-name">{item.file_name}</span>
                                    )}
                                    <small>
                                      {item.uploader_display_name || item.uploader_username} •{" "}
                                      {item.created_at ? new Date(item.created_at).toLocaleDateString() : ""}
                                    </small>
                                    <span className="library-card-action">{documentMeta.action}</span>
                                  </div>
                                  {isCommunityOwner && (
                                    <div
                                      className="library-owner-actions"
                                      onClick={(e) => e.stopPropagation()}
                                      onKeyDown={(e) => e.stopPropagation()}
                                    >
                                      <label>
                                        <span>Move to</span>
                                        <select
                                          value={getLibraryItemFolderPath(item)}
                                          disabled={Number(movingLibraryItemId) === Number(item.id)}
                                          onChange={(e) => moveLibraryItem(item, e.target.value)}
                                        >
                                          <option value="">Root shelf</option>
                                          {libraryFolderPaths.map((path) => (
                                            <option key={path} value={path}>{path}</option>
                                          ))}
                                        </select>
                                      </label>
                                      <button
                                        type="button"
                                        className="library-remove-btn"
                                        onClick={() => deleteLibraryItem(item.id)}
                                      >
                                        Remove
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>

                      <div className="library-section library-support-section">
                        <div className="library-section-head">
                          <div>
                            <strong>Support files</strong>
                            <p>Compressed folders for Windows—software packs, project assets, templates, and offline resources.</p>
                          </div>
                          <span className="library-support-shelf-count">
                            {librarySupportFiles.length} {librarySupportFiles.length === 1 ? "archive" : "archives"}
                          </span>
                        </div>

                        {isCommunityMod && (
                          <div className="library-support-upload">
                            <label className="library-upload-field">
                              <span>Support pack title</span>
                              <input
                                type="text"
                                placeholder="e.g. Windows practical files"
                                value={librarySupportTitle}
                                maxLength={180}
                                onChange={(event) => setLibrarySupportTitle(event.target.value)}
                              />
                            </label>
                            <div
                              className={`library-support-dropzone ${librarySupportFile ? "has-file" : ""}`}
                              tabIndex={0}
                              role="button"
                              onClick={() => librarySupportFileInputRef.current?.click()}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  librarySupportFileInputRef.current?.click();
                                }
                              }}
                              onPaste={pasteLibrarySupportFile}
                              onDragOver={(event) => event.preventDefault()}
                              onDrop={dropLibrarySupportFile}
                            >
                              <div className="library-support-dropzone-icon" aria-hidden="true">🗜️</div>
                              <div>
                                <strong>{librarySupportFile ? librarySupportFile.name : "Choose, drop, or paste an archive"}</strong>
                                <span>
                                  {librarySupportFile
                                    ? `${getLibrarySupportMeta(librarySupportFile)?.label || "Archive"} • ${formatLibraryFileSize(librarySupportFile.size)}`
                                    : "ZIP, 7Z, or RAR • up to 200 MB"}
                                </span>
                              </div>
                              <input
                                ref={librarySupportFileInputRef}
                                type="file"
                                accept={LIBRARY_SUPPORT_ACCEPT}
                                onChange={(event) => {
                                  const file = event.target.files?.[0] || null;
                                  if (!selectLibrarySupportFile(file)) event.target.value = "";
                                }}
                              />
                            </div>
                            <button
                              type="button"
                              className="library-upload-submit library-support-submit"
                              onClick={uploadLibrarySupportFile}
                              disabled={isUploadingLibrarySupportFile || !librarySupportFile}
                            >
                              {isUploadingLibrarySupportFile ? "Uploading support pack..." : "Add to support shelf"}
                            </button>
                          </div>
                        )}

                        <div className="library-support-shelf">
                          {librarySupportFiles.length === 0 ? (
                            <div className="community-empty library-support-empty">
                              No support packs yet. Compressed folders will sit here without changing the document shelf.
                            </div>
                          ) : (
                            librarySupportFiles.map((item) => {
                              const supportMeta = getLibrarySupportMeta(item) || LIBRARY_SUPPORT_TYPES.zip;
                              const fileUrl = toCommunityMediaUrl(item.file_url);
                              return (
                                <article className="library-support-card" key={`library-support-${item.id}`}>
                                  <div className={`library-support-spine library-support-spine-${supportMeta.tone}`}>
                                    <span>{supportMeta.label}</span>
                                  </div>
                                  <div className="library-support-copy">
                                    <strong>{item.title}</strong>
                                    <span title={item.file_name}>{item.file_name}</span>
                                    <small>
                                      {formatLibraryFileSize(item.file_size)} • {item.uploader_display_name || item.uploader_username}
                                    </small>
                                  </div>
                                  <div className="library-support-actions">
                                    <a
                                      href={fileUrl}
                                      download={item.file_name || undefined}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      Download
                                    </a>
                                    {isCommunityMod && (
                                      <button type="button" onClick={() => deleteLibrarySupportFile(item.id)}>
                                        Remove
                                      </button>
                                    )}
                                  </div>
                                </article>
                              );
                            })
                          )}
                        </div>
                      </div>

                    </div>
                  </section>
                )}
                {activeTab === "memorywall" && !showCommunityMembershipGate && (
                  <section className="community-memory-wall">
                    <div className="community-memory-wall-head">
                      <div>
                        <h4>Recess Wall</h4>
                        <p>
                          Holiday check-ins, throwback photos, and bright moments from {activeCommunity.name}.
                          Let the place stay warm even when campus goes quiet.
                        </p>
                      </div>
                      <div className="community-memory-wall-stat">
                        <span>Moments shared</span>
                        <strong>{memoryWallCount}</strong>
                      </div>
                    </div>
                    {Number(activeCommunity.is_member) === 1 ? (
                      <div className="community-memory-create">
                        <div className="community-memory-prompt-row">
                          {MEMORY_WALL_PROMPTS.map((prompt) => (
                            <button
                              key={prompt}
                              type="button"
                              className="community-memory-prompt"
                              onClick={() => addMemoryWallPrompt(prompt)}
                            >
                              {prompt}
                            </button>
                          ))}
                        </div>
                        <textarea
                          value={memoryWallText}
                          onChange={(e) => setMemoryWallText(e.target.value)}
                          placeholder={`Share a little memory from ${activeCommunity.name}`}
                          maxLength={POST_MAX_LENGTH}
                        />
                        <div className="community-memory-create-actions">
                          <label className="community-memory-file-picker">
                            Add photos or video
                            <input
                              ref={memoryWallFileInputRef}
                              type="file"
                              multiple
                              accept="image/*,video/*"
                              onChange={(e) =>
                                setMemoryWallFiles(
                                  Array.from(e.target.files || []).slice(0, MEMORY_WALL_MAX_FILES)
                                )
                              }
                            />
                          </label>
                          <span>{memoryWallText.length}/{POST_MAX_LENGTH}</span>
                          <button
                            type="button"
                            onClick={submitMemoryWallPost}
                            disabled={isSubmittingMemoryWallPost}
                          >
                            {isSubmittingMemoryWallPost ? "Sharing..." : "Share memory"}
                          </button>
                        </div>
                        {memoryWallPreviews.length > 0 && (
                          <div className="community-memory-preview-grid">
                            {memoryWallPreviews.map((preview, idx) => (
                              <div key={`${preview.fileKey}-${idx}`} className="community-memory-preview-card">
                                {preview.kind === "video" ? (
                                  <video src={preview.url} muted playsInline preload="metadata" />
                                ) : (
                                  <img src={preview.url} alt={preview.name} />
                                )}
                                <button
                                  type="button"
                                  className="community-memory-preview-remove"
                                  onClick={() =>
                                    setMemoryWallFiles((prev) => prev.filter((_, fileIdx) => fileIdx !== idx))
                                  }
                                >
                                  Remove
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="community-join-note">
                        Join this community first so you can share your holiday moments on the wall.
                      </div>
                    )}
                    <div className="community-memory-wall-feed">
                      {memoryWallPosts.length === 0 ? (
                        <div className="community-empty">
                          No memories on the wall yet. The first photo drop can set the whole tone.
                        </div>
                      ) : (
                        memoryWallPosts.map((post) => (
                          <div key={`memory-wall-${post.feed_id || post.id}`} className="community-memory-post">
                            <div className="community-memory-post-meta">
                              <span className="community-memory-post-tag">Memory Wall</span>
                              <small>{formatSimpleDate(post.created_at)}</small>
                            </div>
                            <VinePostCard
                              post={post}
                              mediaLayout="collage"
                              communityInteractionLocked={Number(activeCommunity.is_member) !== 1}
                              onDeletePost={(deletedId) => {
                                setMemoryWallPosts((prev) =>
                                  prev.filter((item) => Number(item.id) !== Number(deletedId))
                                );
                                setPosts((prev) =>
                                  prev.filter((item) => Number(item.id) !== Number(deletedId))
                                );
                              }}
                            />
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                )}
                {activeTab === "announcements" && !showCommunityMembershipGate && (
                  <section className="community-spotlight-panel">
                    <div className="community-spotlight-head">
                      <div>
                        <h4>Member Spotlight</h4>
                        <p>The faces keeping {activeCommunity.name} warm while the term is on pause.</p>
                      </div>
                    </div>
                    {spotlightCards.length === 0 ? (
                      <div className="community-empty">
                        Spotlight cards will wake up as members post, submit, and join in.
                      </div>
                    ) : (
                      <div className="community-spotlight-grid">
                        {spotlightCards.map((card) => (
                          <button
                            key={card.key}
                            type="button"
                            className={`community-spotlight-card ${card.tone}`}
                            onClick={() => navigate(`/vine/profile/${card.member.username}`)}
                          >
                            <div className="community-spotlight-kicker">{card.title}</div>
                            <div className="community-spotlight-identity">
                              <img
                                src={getUserAvatar(card.member)}
                                alt={card.member.username}
                                onError={(e) => {
                                  e.currentTarget.src = DEFAULT_AVATAR;
                                }}
                              />
                              <div>
                                <strong>{getUserDisplayName(card.member)}</strong>
                                <span>@{card.member.username}</span>
                              </div>
                            </div>
                            <div className="community-spotlight-stat">{card.stat}</div>
                            <div className="community-spotlight-meta">{card.meta}</div>
                            <p>{card.caption}</p>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {activeTab === "announcements" && !showCommunityMembershipGate && isCommunityOwner && announcementPosts.length > 0 && (
                  <section className="community-announcements">
                    <div className="community-announcements-head">
                      <h4>Announcements</h4>
                    </div>
                    <div className="community-announcements-list">
                      {announcementPosts.map((post) => {
                          const isSeen = Boolean(seenAnnouncementIds[post.id]);
                          return (
                            <div
                              key={`announcement-${post.id}`}
                              className={`community-announcement-row ${isSeen ? "seen" : "unseen"}`}
                              onClick={() => {
                                markAnnouncementRead(post.id);
                                navigate(`/vine/feed?post=${post.id}`);
                              }}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  markAnnouncementRead(post.id);
                                  navigate(`/vine/feed?post=${post.id}`);
                                }
                              }}
                            >
                              <div className="community-announcement-main">
                                <strong>{post.display_name || post.username}</strong>
                                {Number(editingAnnouncementId) === Number(post.id) ? (
                                  <textarea
                                    value={editingAnnouncementText}
                                    onChange={(e) => setEditingAnnouncementText(e.target.value)}
                                    onClick={(e) => e.stopPropagation()}
                                    className="announcement-edit-box"
                                    maxLength={POST_MAX_LENGTH}
                                  />
                                ) : (
                                  <span>{(post.content || "").trim().slice(0, 120) || "Pinned announcement"}</span>
                                )}
                              </div>
                              <div className="community-announcement-meta">
                                {!isSeen && <span className="announcement-new-dot">NEW</span>}
                                <small>{formatSimpleDate(post.created_at)}</small>
                                {Number(editingAnnouncementId) === Number(post.id) ? (
                                  <div className="announcement-owner-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      className="announcement-edit-btn"
                                      onClick={async () => {
                                        const nextText = editingAnnouncementText.trim();
                                        if (!nextText) return;
                                        const res = await fetch(`${API}/api/vine/posts/${post.id}`, {
                                          method: "PATCH",
                                          headers: {
                                            "Content-Type": "application/json",
                                            Authorization: `Bearer ${token}`,
                                          },
                                          body: JSON.stringify({ content: nextText }),
                                        });
                                        if (!res.ok) {
                                          alert("Failed to edit announcement");
                                          return;
                                        }
                                        setEditingAnnouncementId(null);
                                        setEditingAnnouncementText("");
                                        await loadCommunityDetail(activeCommunity.slug, topicFilter);
                                      }}
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      className="announcement-unpin-btn"
                                      onClick={() => {
                                        setEditingAnnouncementId(null);
                                        setEditingAnnouncementText("");
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <div className="announcement-owner-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      className="announcement-edit-btn"
                                      onClick={() => {
                                        setEditingAnnouncementId(post.id);
                                        setEditingAnnouncementText(String(post.content || ""));
                                      }}
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      className="announcement-unpin-btn"
                                      onClick={async () => {
                                        const ok = window.confirm("Remove this announcement?");
                                        if (!ok) return;
                                        const res = await fetch(`${API}/api/vine/posts/${post.id}`, {
                                          method: "DELETE",
                                          headers: { Authorization: `Bearer ${token}` },
                                        });
                                        if (!res.ok) {
                                          alert("Failed to remove announcement");
                                          return;
                                        }
                                        await loadCommunityDetail(activeCommunity.slug, topicFilter);
                                      }}
                                    >
                                      Remove
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                      })}
                    </div>
                  </section>
                )}
                {activeTab === "announcements" && !showCommunityMembershipGate && !isCommunityOwner && announcementPosts.length > 0 && (
                  <section className="community-announcements">
                    <div className="community-announcements-head">
                      <h4>Announcements</h4>
                      {announcementBadgeCount > 0 && (
                        <span className="community-announcements-badge">{announcementBadgeCount} new</span>
                      )}
                    </div>
                    <div className="community-announcements-list">
                      {announcementPosts.map((post) => {
                          const isSeen = Boolean(seenAnnouncementIds[post.id]);
                          return (
                            <div
                              key={`announcement-member-${post.id}`}
                              className={`community-announcement-row ${isSeen ? "seen" : "unseen"}`}
                              onClick={() => {
                                markAnnouncementRead(post.id);
                                navigate(`/vine/feed?post=${post.id}`);
                              }}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  markAnnouncementRead(post.id);
                                  navigate(`/vine/feed?post=${post.id}`);
                                }
                              }}
                            >
                              <div className="community-announcement-main">
                                <strong>{post.display_name || post.username}</strong>
                                <span>{(post.content || "").trim().slice(0, 120) || "Pinned announcement"}</span>
                              </div>
                              <div className="community-announcement-meta">
                                {!isSeen && <span className="announcement-new-dot">NEW</span>}
                                <small>{formatSimpleDate(post.created_at)}</small>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </section>
                )}
                {activeTab === "announcements" && !showCommunityMembershipGate && isCommunityMod && (
                  <section className="community-progress-card">
                    <div className="community-progress-head">
                      <div>
                        <span className="community-progress-kicker">Progress Dashboard</span>
                        <strong>Learning pulse</strong>
                      </div>
                      <small>
                        Marks are normalized to mastery, so a 3/3 assignment reads as 100%.
                      </small>
                    </div>
                    <div className="community-progress-summary">
                      <div>
                        <span>Learners</span>
                        <b>{progressSummary.count}</b>
                      </div>
                      <div>
                        <span>Mastery</span>
                        <b>{progressMasteryAverage === null ? "-" : `${progressMasteryAverage}%`}</b>
                      </div>
                      <div>
                        <span>Completion</span>
                        <b>
                          {progressSummary.count
                            ? Math.round(progressSummary.avgSubmission / progressSummary.count)
                            : 0}
                          %
                        </b>
                      </div>
                      <div>
                        <span>Attendance</span>
                        <b>
                          {progressSummary.count
                            ? Math.round(progressSummary.avgAttendance / progressSummary.count)
                            : 0}
                          %
                        </b>
                      </div>
                      <div>
                        <span>Follow-ups</span>
                        <b>{progressSummary.atRisk + progressSummary.watch}</b>
                      </div>
                    </div>
                    <div className="community-progress-table">
                      <div className="progress-row progress-row-head" aria-hidden="true">
                        <span>Learner</span>
                        <span>Mastery from marks</span>
                        <span>Submitted due work</span>
                        <span>Lesson attendance</span>
                        <span>Teacher note</span>
                      </div>
                      {(progressRows || []).map((row) => (
                        <div key={`progress-${row.learner_id}`} className="progress-row">
                          <div className="progress-user">
                            <img
                              src={row.learner_avatar_url ? (row.learner_avatar_url.startsWith("http") ? row.learner_avatar_url : `${API}${row.learner_avatar_url}`) : DEFAULT_AVATAR}
                              alt={row.learner_username}
                              onError={(e) => {
                                e.currentTarget.src = DEFAULT_AVATAR;
                              }}
                            />
                            <span>
                              <b>{row.learner_display_name || row.learner_username}</b>
                              <small>@{row.learner_username}</small>
                            </span>
                          </div>
                          <div className="progress-metric">
                            <span>Mastery</span>
                            <b>{row.avg_percent === null || row.avg_percent === undefined ? "-" : `${Math.round(Number(row.avg_percent))}%`}</b>
                            <small>{row.avg_score === null ? "No marks yet" : `Avg ${Number(row.avg_score).toFixed(1)}`}</small>
                          </div>
                          <div className="progress-metric">
                            <span>Submitted</span>
                            <b>{row.submission_rate}%</b>
                            <small>{row.due_submission_count || 0}/{row.due_assignments || 0} due</small>
                          </div>
                          <div className="progress-metric">
                            <span>Attendance</span>
                            <b>{row.attendance_rate}%</b>
                            <small>{row.present_count || 0}/{row.total_sessions || 0} sessions</small>
                          </div>
                          <div className="progress-status">
                            <span className={`risk-pill ${row.risk_flag}`}>{getProgressStatusLabel(row.risk_flag)}</span>
                            <small>{getProgressNudge(row)}</small>
                          </div>
                        </div>
                      ))}
                      {(!progressRows || progressRows.length === 0) && (
                        <div className="community-empty">No progress data yet.</div>
                      )}
                    </div>
                  </section>
                )}
                {activeTab === "settings" && ["owner", "moderator"].includes(String(activeCommunity.viewer_role || "").toLowerCase()) && (
                  <section className="community-settings-panel community-settings-workspace">
                    <header className="community-settings-header">
                      <div className="community-settings-title">
                        <span>{isCommunityOwner ? "Community management" : "Membership review"}</span>
                        <h4>{isCommunityOwner ? "Group Settings" : "Pending Join Requests"}</h4>
                        <p>
                          {isCommunityOwner
                            ? "Manage how this community looks, welcomes members, and stays organised."
                            : "Review the people waiting to join this community."}
                        </p>
                      </div>
                      {isCommunityOwner && (
                        <button className="save-settings-btn" onClick={saveSettings}>Save Settings</button>
                      )}
                    </header>
                    {isCommunityOwner && (
                      <>
                        <div className="community-settings-section community-settings-identity">
                          <div className="community-settings-section-head">
                            <span>01</span>
                            <div>
                              <h5>Identity</h5>
                              <p>The name and description members see across Vine.</p>
                            </div>
                          </div>
                          <div className="community-settings-identity-grid">
                            <label className="settings-row">
                              <span>Community name</span>
                              <input
                                value={communityNameDraft}
                                onChange={(e) => setCommunityNameDraft(e.target.value)}
                                maxLength={80}
                                placeholder="Community name"
                              />
                              <small>{communityNameDraft.trim().length}/80</small>
                            </label>
                            <label className="settings-row settings-row-description">
                              <span>Community description</span>
                              <textarea
                                value={communityDescriptionDraft}
                                onChange={(e) => setCommunityDescriptionDraft(e.target.value)}
                                maxLength={280}
                                placeholder="Give members a quick feel for what this community is about."
                              />
                              <small>{communityDescriptionDraft.trim().length}/280</small>
                              <div className="community-settings-preview">
                                <b>Card preview</b>
                                <p>{communityDescriptionPreview}</p>
                              </div>
                            </label>
                          </div>
                        </div>

                        <div className="community-settings-section community-settings-access">
                          <div className="community-settings-section-head">
                            <span>02</span>
                            <div>
                              <h5>Access &amp; welcome</h5>
                              <p>Set the entry rules and first message for new members.</p>
                            </div>
                          </div>
                          <div className="community-settings-field-grid">
                            <label className="settings-row">
                              <span>How members join</span>
                              <select value={joinPolicy} onChange={(e) => setJoinPolicy(e.target.value)}>
                                <option value="open">Open (anyone can join)</option>
                                <option value="approval">Approval required</option>
                                <option value="closed">Closed (no new members)</option>
                              </select>
                            </label>
                            <label className="settings-row">
                              <span>Who can post</span>
                              <input value="Only owner/moderators" disabled readOnly />
                            </label>
                            <label className="settings-row">
                              <span>Auto welcome</span>
                              <select value={autoWelcomeEnabled ? "1" : "0"} onChange={(e) => setAutoWelcomeEnabled(e.target.value === "1")}>
                                <option value="1">Enabled</option>
                                <option value="0">Disabled</option>
                              </select>
                            </label>
                            <label className="settings-row settings-row-wide">
                              <span>Welcome message</span>
                              <input
                                value={welcomeMessage}
                                onChange={(e) => setWelcomeMessage(e.target.value)}
                                maxLength={280}
                                placeholder={`Welcome to ${activeCommunity.name}!`}
                              />
                            </label>
                          </div>
                        </div>
                        <div
                          className={`community-group-chat-tool ${communityGroupChat?.enabled ? "is-linked" : ""}`}
                          aria-live="polite"
                        >
                          <div className="community-group-chat-heading">
                            <span className="community-group-chat-icon" aria-hidden="true">💬</span>
                            <div>
                              <h5>Community group chat</h5>
                              <p>
                                {communityGroupChatLoading
                                  ? "Checking the member list..."
                                  : communityGroupChat?.error
                                    ? communityGroupChat.error
                                    : communityGroupChat?.enabled
                                      ? `${communityGroupChat.group_name || activeCommunity.name} is linked in Vine DMs.`
                                      : "No Vine DM group is linked to this community yet."}
                              </p>
                            </div>
                            <span className={`community-group-chat-state ${communityGroupChat?.enabled ? "linked" : "optional"}`}>
                              {communityGroupChat?.enabled ? "Linked" : "Optional"}
                            </span>
                          </div>

                          {!communityGroupChatLoading && !communityGroupChat?.error && (
                            <div className="community-group-chat-metrics">
                              <span>
                                <b>{Number(communityGroupChat?.community_member_count || members.length || 0)}</b>
                                <span>community members</span>
                              </span>
                              {communityGroupChat?.enabled && (
                                <span>
                                  <b>{Number(communityGroupChat?.group_member_count || 0)}</b>
                                  <span>in group chat</span>
                                </span>
                              )}
                              {Number(communityGroupChat?.pending_member_count || 0) > 0 && communityGroupChat?.enabled && (
                                <span className="needs-sync">
                                  <b>{Number(communityGroupChat.pending_member_count)}</b>
                                  <span>waiting to be added</span>
                                </span>
                              )}
                              {Number(communityGroupChat?.stale_member_count || 0) > 0 && (
                                <span className="needs-sync">
                                  <b>{Number(communityGroupChat.stale_member_count)}</b>
                                  <span>no longer members</span>
                                </span>
                              )}
                            </div>
                          )}

                          <div className="community-group-chat-actions">
                            <button
                              type="button"
                              className="community-group-chat-primary"
                              onClick={syncCommunityGroupChat}
                              disabled={communityGroupChatLoading || communityGroupChatSaving}
                            >
                              <span aria-hidden="true">{communityGroupChat?.enabled ? "↻" : "+"}</span>
                              {communityGroupChatSaving
                                ? communityGroupChat?.enabled ? "Updating group chat..." : "Creating group chat..."
                                : communityGroupChat?.enabled ? "Update group chat" : "Create group chat"}
                            </button>
                            {communityGroupChat?.enabled && Number(communityGroupChat?.conversation_id || 0) > 0 && (
                              <button
                                type="button"
                                className="community-group-chat-open"
                                onClick={() => navigate(`/vine/dms/${communityGroupChat.conversation_id}`)}
                              >
                                <span aria-hidden="true">↗</span>
                                Open chat
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="community-settings-section community-settings-media">
                          <div className="community-settings-section-head">
                            <span>03</span>
                            <div>
                              <h5>Community media</h5>
                              <p>Keep the avatar and banner polished across every screen.</p>
                            </div>
                          </div>
                          <div className="community-upload-grid">
                          <div className="community-upload-card">
                            <div className="community-upload-head">
                              <span>Community avatar</span>
                              <small>Use a crisp square image for the community identity.</small>
                            </div>
                            <div className="community-upload-preview avatar">
                              {communityAvatarPreviewSrc ? (
                                <img src={communityAvatarPreviewSrc} alt="Community avatar preview" />
                              ) : (
                                <div className="community-upload-preview-fallback avatar">
                                  {(activeCommunity?.name || "?").trim().charAt(0).toUpperCase()}
                                </div>
                              )}
                            </div>
                            <label className="community-file-trigger">
                              <input
                                ref={communityAvatarInputRef}
                                className="community-file-input"
                                type="file"
                                accept="image/*,.heic,.heif"
                                onChange={(e) => setCommunityAvatarFile(e.target.files?.[0] || null)}
                              />
                              <span>{communityAvatarFile ? "Change avatar" : "Choose avatar"}</span>
                            </label>
                            <div className={`community-file-pill ${communityAvatarFile ? "has-file" : ""}`}>
                              <strong>{communityAvatarFile ? "Selected file" : "No file selected yet"}</strong>
                              <span>{communityAvatarFile?.name || "PNG, JPG, HEIC or HEIF"}</span>
                            </div>
                            <button type="button" onClick={uploadCommunityAvatar} disabled={!communityAvatarFile}>
                              Upload Avatar
                            </button>
                          </div>
                          <div className="community-upload-card">
                            <div className="community-upload-head">
                              <span>Community banner</span>
                              <small>Pick a wide image that gives the community a strong first impression.</small>
                            </div>
                            <div className="community-upload-preview banner">
                              {communityBannerPreviewSrc ? (
                                <img src={communityBannerPreviewSrc} alt="Community banner preview" />
                              ) : (
                                <div className="community-upload-preview-fallback banner">
                                  <span>Banner preview</span>
                                </div>
                              )}
                            </div>
                            <label className="community-file-trigger">
                              <input
                                ref={communityBannerInputRef}
                                className="community-file-input"
                                type="file"
                                accept="image/*,.heic,.heif"
                                onChange={(e) => setCommunityBannerFile(e.target.files?.[0] || null)}
                              />
                              <span>{communityBannerFile ? "Change banner" : "Choose banner"}</span>
                            </label>
                            <div className={`community-file-pill ${communityBannerFile ? "has-file" : ""}`}>
                              <strong>{communityBannerFile ? "Selected file" : "No file selected yet"}</strong>
                              <span>{communityBannerFile?.name || "Landscape images work best here"}</span>
                            </div>
                            <button type="button" onClick={uploadCommunityBanner} disabled={!communityBannerFile}>
                              Upload Banner
                            </button>
                            <button
                              type="button"
                              className="community-banner-adjust-btn"
                              onClick={() => {
                                if (isAdjustingCommunityBanner) {
                                  stopCommunityBannerDrag();
                                } else {
                                  setIsAdjustingCommunityBanner(true);
                                }
                              }}
                            >
                              {isAdjustingCommunityBanner ? "Save Banner Position" : "Adjust Banner Position"}
                            </button>
                          </div>
                          </div>
                        </div>
                      </>
                    )}

                    {joinPolicy === "approval" && (
                      <div className="request-panel community-settings-requests">
                        <h5>Pending Join Requests</h5>
                        {pendingRequests.length === 0 ? (
                          <div className="community-empty">No pending requests.</div>
                        ) : (
                          pendingRequests.map((r) => (
                            <div key={r.id} className="request-row">
                              <div>
                                <div className="member-name">{r.display_name || r.username}</div>
                                <div className="member-meta">@{r.username}</div>
                                {r.answers_json && (
                                  <div className="request-answers">
                                    {parseAnswers(r.answers_json).map((a, i) => (
                                      <div key={i}>• {String(a)}</div>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="request-actions">
                                <button onClick={() => moderateRequest(r.id, "approve")}>Approve</button>
                                <button className="danger" onClick={() => moderateRequest(r.id, "reject")}>Reject</button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {isCommunityOwner && (
                      <>
                        <div className="community-settings-governance-head">
                          <span>04</span>
                          <div>
                            <h5>Governance &amp; planning</h5>
                            <p>Maintain the rules, entry questions, and scheduled publishing queue.</p>
                          </div>
                        </div>
                        <div className="community-settings-governance-grid">
                        <div className="rules-editor">
                          <h5>Rules</h5>
                          {rules.map((r) => (
                            <div key={r.id} className="rule-edit-row">
                              <span>{r.rule_text}</span>
                              <button onClick={() => removeRule(r.id)}>Delete</button>
                            </div>
                          ))}
                          <div className="inline-add-row">
                            <input value={newRule} onChange={(e) => setNewRule(e.target.value)} placeholder="Add a rule" maxLength={240} />
                            <button onClick={addRule}>Add</button>
                          </div>
                        </div>

                        <div className="rules-editor">
                          <h5>Join Questions</h5>
                          {questions.map((q) => (
                            <div key={q.id} className="rule-edit-row">
                              <span>{q.question_text}</span>
                              <button onClick={() => removeQuestion(q.id)}>Delete</button>
                            </div>
                          ))}
                          <div className="inline-add-row">
                            <input value={newQuestion} onChange={(e) => setNewQuestion(e.target.value)} placeholder="Add a join question" maxLength={240} />
                            <button onClick={addQuestion}>Add</button>
                          </div>
                        </div>

                        <div className="rules-editor">
                          <h5>Scheduled Posts</h5>
                          {scheduledPosts.length === 0 ? (
                            <div className="community-empty">No scheduled posts.</div>
                          ) : (
                            scheduledPosts.map((s) => (
                              <div key={s.id} className="rule-edit-row">
                                <span>{s.content}</span>
                                <small>{new Date(s.run_at).toLocaleString()}</small>
                              </div>
                            ))
                          )}
                        </div>
                        </div>
                      </>
                    )}
                  </section>
                )}
              </div>
            </>
          )}
        </main>
      </div>

    </div>
  );
}
