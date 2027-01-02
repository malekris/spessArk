import { memo, useState, useEffect, useRef, useCallback } from "react";
import "./VinePostCard.css";
import { useNavigate } from "react-router-dom";
import ImageCarousel from "./ImageCarousel";
import MiniProfileCard from "../components/MiniProfileCard";
import GifPickerModal from "../components/GifPickerModal";
import VineVerificationBadge from "../components/VineVerificationBadge";
import { createPortal } from "react-dom";
import useNearScreen from "../../../hooks/useNearScreen";

// ────────────────────────────────────────────────
//  CONFIG & HELPERS
// ────────────────────────────────────────────────

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";
const getSuggestedReplies = (content = "") => {
  const value = String(content).toLowerCase();
  if (value.includes("?")) return ["Good question", "Here’s what I think…", "Tell me more"];
  if (/congrat|proud|won|passed|birthday|celebrat/.test(value)) return ["Congratulations! 🎉", "You earned this", "So happy for you ✨"];
  if (/sad|sorry|hard|hurt|miss|alone/.test(value)) return ["I’m here for you", "Sending you love 💚", "You’re not alone"];
  return ["I relate to this", "Tell me more", "This is beautiful ✨"];
};
const DEFAULT_AVATAR = "/default-avatar.png";
const PUBLIC_SYSTEM_USERNAMES = new Set([
  "vine guardian",
  "vine_guardian",
  "vine news",
  "vine_news",
  "vine arcade",
  "vine_arcade",
]);

const getVineProfilePath = (username, userLike = null) => {
  const value = String(username || "").trim();
  const badgeType = String(userLike?.badge_type || "").trim().toLowerCase();
  const isPublicSystemAccount =
    PUBLIC_SYSTEM_USERNAMES.has(value.toLowerCase()) ||
    badgeType === "arcade" ||
    badgeType === "guardian" ||
    badgeType === "news";
  // System accounts have a public profile for logged-out visitors, but an
  // authenticated Vine session should keep its normal protected interactions
  // (follow, DM, guestbook, and account state) when opening the profile.
  const hasVineSession = typeof window !== "undefined" && Boolean(window.localStorage?.getItem("vine_token"));
  const route = isPublicSystemAccount && !hasVineSession ? "u" : "profile";
  return `/vine/${route}/${encodeURIComponent(value)}`;
};
const ORIGIN = API.replace(/\/api$/, "");
const SHARE_PREVIEW_VERSION = "20260403";
const POST_REACTIONS = [
  { key: "love", emoji: "❤️", label: "Love" },
  { key: "happy", emoji: "😄", label: "Happy" },
  { key: "sad", emoji: "😢", label: "Sad" },
  { key: "care", emoji: "🤗", label: "Care" },
];
const REACTION_LABEL = {
  like: "Liked",
  love: "Loved",
  happy: "Happy",
  sad: "Sad",
  care: "Care",
};
const REACTION_EMOJI = {
  like: "❤️",
  love: "❤️",
  happy: "😄",
  sad: "😢",
  care: "🤗",
};

const PostActionIcon = ({ type, active = false }) => {
  if (type === "like") {
    return (
      <svg viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} aria-hidden="true">
        <path d="M20.8 5.9a5.3 5.3 0 0 0-7.5 0L12 7.2l-1.3-1.3a5.3 5.3 0 0 0-7.5 7.5L12 22l8.8-8.6a5.3 5.3 0 0 0 0-7.5Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "comment") {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.2-.6L4 20l1.5-4A7.1 7.1 0 0 1 4 11.5 7.5 7.5 0 0 1 12 4a7.5 7.5 0 0 1 8 7.5Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "revine") {
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="m17 2.8 3.3 3.3L17 9.4M20 6.1H8.5a4.5 4.5 0 0 0-4.5 4.5v.7M7 21.2l-3.3-3.3L7 14.6M4 17.9h11.5a4.5 4.5 0 0 0 4.5-4.5v-.7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "bookmark") {
    return (
      <svg viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} aria-hidden="true">
        <path d="M6.5 4.2A2.2 2.2 0 0 1 8.7 2h6.6a2.2 2.2 0 0 1 2.2 2.2V21L12 17.5 6.5 21V4.2Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 16V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12.5v6A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5v-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
};

/**
 * Formats recent timestamps as relative time and older timestamps with their full date.
 */
const formatPostDate = (dateString) => {
  if (!dateString) return "";
  const parsed = new Date(String(dateString).replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return "";

  const now = new Date();
  const diffMs = now.getTime() - parsed.getTime();
  const hourMs = 60 * 60 * 1000;
  const minuteMs = 60 * 1000;
  if (diffMs >= 0 && diffMs < 24 * hourMs) {
    if (diffMs < hourMs) {
      const mins = Math.max(1, Math.floor(diffMs / minuteMs));
      return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
    }
    const hours = Math.floor(diffMs / hourMs);
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const formatPollExpiry = (expiresAt) => {
  if (!expiresAt) return "";
  const end = new Date(String(expiresAt).replace(" ", "T"));
  if (Number.isNaN(end.getTime())) return "";
  const diff = end.getTime() - Date.now();
  if (diff <= 0) return "Poll ended";
  const mins = Math.ceil(diff / (60 * 1000));
  if (mins < 60) return `Poll expires in ${mins} min`;
  const hours = Math.ceil(diff / (60 * 60 * 1000));
  if (hours < 24) return `Poll expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  if (remHours === 0) return `Poll expires in ${days} day${days === 1 ? "" : "s"}`;
  return `Poll expires in ${days}d ${remHours}h`;
};

const renderMentions = (text, navigate) => {
  if (!text) return text;
  const isGifUrl = (url) => {
    const value = String(url || "").toLowerCase();
    return (
      /\.(gif)(\?|$)/i.test(value) ||
      value.includes("giphy.com/media/") ||
      value.includes("media.tenor.com/")
    );
  };
  const parts = text.split(
    /(https?:\/\/[^\s]+|@[a-zA-Z0-9._]{1,30}|#[a-zA-Z0-9_]{1,60}|\*\*[^*\n]+\*\*|~~[^~\n]+~~|__[^_\n]+__|\*[^*\n]+\*)/g
  );
  return parts.map((part, idx) => {
    if (/^https?:\/\/[^\s]+$/i.test(part)) {
      if (isGifUrl(part)) {
        return (
          <img
            key={`gif-${idx}`}
            className="inline-gif"
            src={part}
            alt="gif"
            loading="lazy"
            onClick={(e) => e.stopPropagation()}
          />
        );
      }
      return (
        <a
          key={`url-${idx}`}
          className="post-link"
          href={part}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => e.stopPropagation()}
        >
          {part}
        </a>
      );
    }
    if (part.startsWith("@")) {
      const username = part.slice(1);
      const isAllMention = username.toLowerCase() === "all";
      return (
        <span
          key={`mention-${idx}-${username}`}
          className="mention"
          onClick={(e) => {
            e.stopPropagation();
            if (isAllMention) return;
            navigate(getVineProfilePath(username));
          }}
        >
          {part}
        </span>
      );
    }
    if (part.startsWith("#")) {
      return (
        <button
          key={`tag-${idx}`}
          className="hashtag"
          onClick={(e) => {
            e.stopPropagation();
            navigate(`/vine/feed?tag=${encodeURIComponent(part.slice(1).toLowerCase())}`);
          }}
        >
          {part}
        </button>
      );
    }
    if (/^\*\*[^*\n]+\*\*$/.test(part)) {
      return <strong key={`bold-${idx}`}>{part.slice(2, -2)}</strong>;
    }
    if (/^~~[^~\n]+~~$/.test(part)) {
      return <s key={`strike-${idx}`}>{part.slice(2, -2)}</s>;
    }
    if (/^__[^_\n]+__$/.test(part)) {
      return (
        <span key={`under-${idx}`} style={{ textDecoration: "underline" }}>
          {part.slice(2, -2)}
        </span>
      );
    }
    if (/^\*[^*\n]+\*$/.test(part)) {
      return <em key={`ital-${idx}`}>{part.slice(1, -1)}</em>;
    }
    return <span key={`text-${idx}`}>{part}</span>;
  });
};

const extractTaggedUsernames = (text) => {
  if (!text) return [];
  const matches = String(text).match(/@([a-zA-Z0-9._]{1,30})/g) || [];
  const seen = new Set();
  const ordered = [];
  matches.forEach((m) => {
    const user = m.slice(1).toLowerCase();
    if (!seen.has(user)) {
      seen.add(user);
      ordered.push(user);
    }
  });
  return ordered;
};

const stripMentionsFromPostText = (text) => {
  if (!text) return "";
  return String(text)
    .replace(/(^|[\s])@[a-zA-Z0-9._]{1,30}\b/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const extractPostMetaFromContent = (text) => {
  const raw = String(text || "");
  let out = raw;
  let feeling = "";
  let postBg = "";
  while (true) {
    const match = out.match(/^\s*\[\[(feeling|postbg):([^\]]+)\]\]\s*/i);
    if (!match) break;
    const key = String(match[1] || "").toLowerCase();
    const value = String(match[2] || "").trim();
    if (key === "feeling" && !feeling) {
      feeling = value.toLowerCase();
    }
    if (key === "postbg" && !postBg && /^#[0-9a-f]{6}$/i.test(value)) {
      postBg = value;
    }
    out = out.slice(match[0].length);
  }
  return {
    feeling,
    postBg,
    content: out,
  };
};

const formatFeelingLabel = (value) => {
  if (!value) return "";
  return value
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const getContrastTextColor = (hex) => {
  const clean = String(hex || "").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return "#ffffff";
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithInk = (luminance + 0.05) / 0.05;
  return contrastWithWhite >= contrastWithInk ? "#ffffff" : "#0f172a";
};

const getMentionAnchor = (value, caret) => {
  const left = value.slice(0, caret);
  const at = left.lastIndexOf("@");
  if (at === -1) return null;
  const after = left.slice(at + 1);
  if (!after || /\s/.test(after)) return null;
  return { start: at, end: caret, query: after };
};

const applyMention = (value, anchor, username) => {
  if (!anchor) return value;
  const before = value.slice(0, anchor.start);
  const after = value.slice(anchor.end);
  return `${before}@${username} ${after}`;
};

// ────────────────────────────────────────────────
//  MAIN COMPONENT: VinePostCard
// ────────────────────────────────────────────────

function VinePostCard({
  post,
  onDeletePost,
  focusComments,
  targetCommentId = null,
  isMe,
  communityInteractionLocked = false,
  mediaLayout = "carousel",
  displayContext = "feed",
  isNewsPost = false,
  onTogglePin,
}) {

  const navigate = useNavigate();
  const token = localStorage.getItem("vine_token");
  const currentUser = (() => {
    try {
      return JSON.parse(localStorage.getItem("vine_user") || "{}");
    } catch {
      return {};
    }
  })();
  const lastTapRef = useRef(0);
  // Current user ID from JWT
  let current_user_id = null;
  if (token) {
    try {
      const payload = JSON.parse(atob(token.split(".")[1]));
      current_user_id = payload.id;
    } catch (e) {
      console.error("Token decode error");
    }
  }

  const isPostAuthor = Number(current_user_id) === Number(post.user_id);
  const isPinnedPost = Number(post?.is_pinned) === 1;
  const isModerator =
    Number(currentUser?.is_admin) === 1 ||
    String(currentUser?.role || "").toLowerCase() === "moderator" ||
    String(currentUser?.badge_type || "").toLowerCase() === "guardian" ||
    ["vine guardian","vine_guardian","vine news","vine_news"].includes(String(currentUser?.username || "").toLowerCase());
  const currentUserAvatar = currentUser?.avatar_url || currentUser?.profile_picture || currentUser?.profile_image || currentUser?.photo_url || currentUser?.avatar || DEFAULT_AVATAR;
  const isGuardianPost = ["vine guardian","vine_guardian","vine news","vine_news"].includes(String(post.username || "").toLowerCase());
  const isArcadePost = String(post?.badge_type || "").toLowerCase() === "arcade" || ["vine arcade", "vine_arcade"].includes(String(post.username || "").toLowerCase());
  const isCommunityInteractionLocked = Boolean(communityInteractionLocked) && Number(post.community_id) > 0;

  // ── State ───────────────────────────────────────
  const [postLikes, setPostLikes] = useState(post.likes || 0);
  const [postUserLiked, setPostUserLiked] = useState(post.user_liked || false);
  const [postUserReaction, setPostUserReaction] = useState(
    post.viewer_reaction || (post.user_liked ? "like" : null)
  );
  const [reactionCounts, setReactionCounts] = useState(
    post.reaction_counts || { like: 0, love: 0, happy: 0, sad: 0, care: 0 }
  );
  const [revines, setRevines] = useState(post.revines || 0);
  const [userRevined, setUserRevined] = useState(post.user_revined || false);
  const [showRevineComposer, setShowRevineComposer] = useState(false);
  const [revineNote, setRevineNote] = useState("");
  const [revineSubmitting, setRevineSubmitting] = useState(false);
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const composerAvatar = (() => {
    if (currentUserAvatar !== DEFAULT_AVATAR) return currentUserAvatar;
    const findAvatar = (nodes) => {
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (Number(node?.user_id) === Number(current_user_id) && node?.avatar_url) return node.avatar_url;
        const nested = findAvatar(node?.replies);
        if (nested) return nested;
      }
      return null;
    };
    return findAvatar(comments) || DEFAULT_AVATAR;
  })();
  const [text, setText] = useState("");
  const [commentCount, setCommentCount] = useState(post.comments || 0);
  const [showMini, setShowMini] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const avatarRef = useRef(null);
  const postMenuRef = useRef(null);
  const postMenuButtonRef = useRef(null);
  const [commentLikes, setCommentLikes] = useState({});
  const [commentUserLiked, setCommentUserLiked] = useState({});
  const [commentUserReaction, setCommentUserReaction] = useState({});
  const prevCommentIdsRef = useRef("");
  const [isDeleted, setIsDeleted] = useState(false);
  const [showPostMenu, setShowPostMenu] = useState(false);
  const [postMenuPosition, setPostMenuPosition] = useState({ top: 0, left: 0 });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [commentDeleteTarget, setCommentDeleteTarget] = useState(null);
  const [bookmarked, setBookmarked] = useState(post.user_bookmarked || false);
  const [mentionResults, setMentionResults] = useState([]);
  const [mentionAnchor, setMentionAnchor] = useState(null);
  const [gifPickerCommentOpen, setGifPickerCommentOpen] = useState(false);
  const [commentGifUrl, setCommentGifUrl] = useState("");

  const addGifToComment = () => setGifPickerCommentOpen(true);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportTarget, setReportTarget] = useState({ postId: null, commentId: null });
  const [reportCategory, setReportCategory] = useState("abuse");
  const [reportDetails, setReportDetails] = useState("");
  const reportOpenedAtRef = useRef(0);
  const [showLikesModal, setShowLikesModal] = useState(false);
  const [likedUsers, setLikedUsers] = useState([]);
  const [latestLiker, setLatestLiker] = useState(null);
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const [reactionPickerPos, setReactionPickerPos] = useState({ left: 0, top: 0 });
  const reactionPressTimer = useRef(null);
  const reactionLongPressTriggered = useRef(false);
  const likeButtonRef = useRef(null);
  const [poll, setPoll] = useState(post.poll || null);
  const [pollLoading, setPollLoading] = useState(false);
  const [pollVotingOptionId, setPollVotingOptionId] = useState(null);

  const { feeling: postFeeling, postBg, content: postContentWithoutMeta } = extractPostMetaFromContent(post.content || "");
  const displayPostContent = stripMentionsFromPostText(postContentWithoutMeta || "");
  const postTimeLabel = formatPostDate(post.sort_time || post.created_at);
  const postSourceLabel = String(post.post_source_label || post.posted_from_label || "").trim();
  const CONTENT_LIMIT = 280;
  const hasLongContent = displayPostContent.length > CONTENT_LIMIT;
  const contentToShow =
    hasLongContent && !isExpanded
      ? `${displayPostContent.slice(0, CONTENT_LIMIT).trimEnd()}...`
      : displayPostContent;
  const contentWordCount = displayPostContent ? displayPostContent.split(/\s+/).filter(Boolean).length : 0;
  const useStyledTextCard =
    Boolean(postBg) &&
    contentWordCount > 0 &&
    contentWordCount <= 22 &&
    !post.image_url &&
    !post.link_preview &&
    !post.has_poll;
  const contentStyle = useStyledTextCard
    ? {
        whiteSpace: "pre-wrap",
        background: postBg,
        color: getContrastTextColor(postBg),
        borderRadius: 16,
        padding: "20px 16px",
        fontWeight: 800,
      }
    : { whiteSpace: "pre-wrap" };
  const normalizedPostText = String(displayPostContent || "").trim().toLowerCase();
  const normalizedPollQuestion = String(poll?.question || "").trim().toLowerCase();
  const showPollQuestion = Boolean(normalizedPollQuestion) && normalizedPollQuestion !== normalizedPostText;
  const taggedUsers = extractTaggedUsernames(post.content || "");
  const pollExpired = Boolean(poll?.expires_at) && new Date(String(poll.expires_at).replace(" ", "T")).getTime() <= Date.now();


  const canShowLikeCount = !post.hide_like_counts || isPostAuthor;

  let linkPreview = null;
  if (post.link_preview) {
    try {
      linkPreview =
        typeof post.link_preview === "string"
          ? JSON.parse(post.link_preview)
          : post.link_preview;
    } catch {
      linkPreview = null;
    }
  }

  const fetchComments = useCallback(async () => {
    setCommentsLoading(true);
    try {
      const res = await fetch(
        `${API}/api/vine/posts/${post.id}/comments`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          cache: "no-store",
        }
      );

      const data = await res.json();

      if (!Array.isArray(data)) {
        setComments([]);
        setCommentCount(0);
        return;
      }

      const flatCount = data.length;
      setComments(buildThreads(data));
      setCommentCount(flatCount);
    } catch (err) {
      console.error("Error fetching comments:", err);
      setComments([]);
      setCommentCount(0);
    } finally {
      setCommentsLoading(false);
    }
  }, [post.id, token]);

  // ── Effects ─────────────────────────────────────
  useEffect(() => {
    if (open) fetchComments();
  }, [open, fetchComments]);

  useEffect(() => {
    if (!showPostMenu) return undefined;
    const handleOutside = (event) => {
      const target = event.target;
      if (postMenuRef.current?.contains(target) || postMenuButtonRef.current?.contains(target)) {
        return;
      }
      setShowPostMenu(false);
    };
    document.addEventListener("pointerdown", handleOutside);
    return () => document.removeEventListener("pointerdown", handleOutside);
  }, [showPostMenu]);

  useEffect(() => {
    if (!showPostMenu) return undefined;
    const updateMenuPosition = () => {
      const rect = postMenuButtonRef.current?.getBoundingClientRect?.();
      if (!rect) return;
      const menuWidth = Math.min(220, Math.max(180, window.innerWidth - 16));
      const left = Math.min(
        Math.max(8, rect.right - menuWidth),
        Math.max(8, window.innerWidth - menuWidth - 8)
      );
      const top = Math.min(rect.bottom + 8, Math.max(8, window.innerHeight - 72));
      setPostMenuPosition({ top, left });
    };
    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [showPostMenu]);

  useEffect(() => {
    if (!post?.has_poll) {
      setPoll(null);
      return;
    }
    const loadPoll = async () => {
      setPollLoading(true);
      try {
        const res = await fetch(`${API}/api/vine/posts/${post.id}/poll`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return;
        setPoll(data);
      } catch {
        // no-op
      } finally {
        setPollLoading(false);
      }
    };
    loadPoll();
  }, [post?.id, post?.has_poll, token]);

  useEffect(() => {
    if (post.comments !== undefined) {
      setCommentCount(post.comments || 0);
    }
  }, [post.comments]);

  useEffect(() => {
    if (post.viewer_reaction !== undefined) {
      setPostUserReaction(post.viewer_reaction || null);
    } else if (post.user_liked !== undefined) {
      setPostUserReaction(post.user_liked ? "like" : null);
    }
  }, [post.viewer_reaction, post.user_liked]);

  useEffect(() => {
    const closePicker = () => setShowReactionPicker(false);
    document.addEventListener("pointerdown", closePicker);
    return () => {
      clearTimeout(reactionPressTimer.current);
      document.removeEventListener("pointerdown", closePicker);
    };
  }, []);

  useEffect(() => {
    if (!showReactionPicker) return;
    const updatePosition = () => {
      const btn = likeButtonRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const pickerWidth = 340;
      const margin = 8;
      const left = Math.min(
        Math.max(margin, rect.left),
        Math.max(margin, window.innerWidth - pickerWidth - margin)
      );
      const top = Math.max(margin, rect.top - 64);
      setReactionPickerPos({ left, top });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [showReactionPicker]);

  useEffect(() => {
    if (!canShowLikeCount || Number(postLikes || 0) <= 0) {
      setLatestLiker(null);
      return;
    }
    const loadLikesPreview = async () => {
      try {
        const res = await fetch(`${API}/api/vine/posts/${post.id}/likes?limit=1`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return;
        setLatestLiker(data.latest || null);
        if (data.viewer_reaction !== undefined) {
          setPostUserReaction(data.viewer_reaction || null);
          setPostUserLiked(Boolean(data.viewer_reaction));
        }
        if (data.reaction_counts) {
          setReactionCounts((prev) => ({ ...prev, ...data.reaction_counts }));
        }
      } catch {
        // no-op
      }
    };
    loadLikesPreview();
  }, [post.id, postLikes, canShowLikeCount, token]);

  const loadLikesPreviewNow = useCallback(async () => {
    if (!canShowLikeCount || Number(postLikes || 0) <= 0) return;
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/likes?limit=1`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      setLatestLiker(data.latest || null);
      if (data.viewer_reaction !== undefined) {
        setPostUserReaction(data.viewer_reaction || null);
        setPostUserLiked(Boolean(data.viewer_reaction));
      }
      if (data.reaction_counts) {
        setReactionCounts((prev) => ({ ...prev, ...data.reaction_counts }));
      }
    } catch {
      // no-op
    }
  }, [post.id, canShowLikeCount, postLikes, token]);

  useEffect(() => {
    const q = mentionAnchor?.query;
    if (!q) {
      setMentionResults([]);
      return;
    }
    const timeout = setTimeout(async () => {
      try {
        const res = await fetch(`${API}/api/vine/users/mention?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        setMentionResults(Array.isArray(data) ? data : []);
      } catch {
        setMentionResults([]);
      }
    }, 120);
    return () => clearTimeout(timeout);
  }, [mentionAnchor?.query, token]);

  useEffect(() => {
    if (post.user_bookmarked !== undefined) {
      setBookmarked(Boolean(post.user_bookmarked));
    }
  }, [post.user_bookmarked]);

  useEffect(() => {
    if (focusComments || targetCommentId) {
      setOpen(true);
      setTimeout(() => {
        const input = document.querySelector(`#post-${post.id} textarea`);
        input?.focus();
      }, 0);
    }
  }, [focusComments, targetCommentId, post.id]);
  useEffect(() => {
    const commentIds = [];
    const collectCommentIds = (nodes) => {
      nodes.forEach((node) => {
        commentIds.push(String(node.id));
        if (node.replies?.length) {
          collectCommentIds(node.replies);
        }
      });
    };
    collectCommentIds(comments);
    const commentIdSignature = commentIds.sort().join(",");
    if (commentIdSignature === prevCommentIdsRef.current) return;
    prevCommentIdsRef.current = commentIdSignature;

    const areObjectsEqual = (a, b) => {
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);
      if (aKeys.length !== bKeys.length) return false;
      return aKeys.every((key) => a[key] === b[key]);
    };

    const fillMissingCommentState = (prev, resolver) => {
      const next = { ...prev };

      const hydrate = (node) => {
        if (next[node.id] === undefined) {
          next[node.id] = resolver(node);
        }
        if (node.replies?.length) {
          node.replies.forEach(hydrate);
        }
      };

      comments.forEach(hydrate);
      return areObjectsEqual(prev, next) ? prev : next;
    };

    setCommentLikes((prev) => fillMissingCommentState(prev, (node) => node.like_count || 0));
    setCommentUserLiked((prev) => fillMissingCommentState(prev, (node) => node.user_liked || false));
    setCommentUserReaction((prev) =>
      fillMissingCommentState(prev, (node) => node.user_reaction || (node.user_liked ? "like" : null))
    );
  }, [comments]);
  
  // ── API Handlers ────────────────────────────────
  const votePoll = async (optionId) => {
    if (!token || !post?.id || !optionId || pollExpired) return;
    setPollVotingOptionId(optionId);
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/poll/vote`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ option_id: optionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to vote");
        return;
      }
      setPoll((prev) => ({
        ...(prev || {}),
        ...data,
        question: prev?.question || data?.question || "",
        expires_at: prev?.expires_at || data?.expires_at || null,
      }));
    } catch {
      alert("Failed to vote");
    } finally {
      setPollVotingOptionId(null);
    }
  };
  
  const pinPost = async () => {
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/pin`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data?.message || "Failed to update pinned post");
        return;
      }
      if (typeof onTogglePin === "function") {
        onTogglePin(post.id, Number(data?.is_pinned) === 1);
      } else {
        window.location.reload();
      }
    } catch (err) {
      console.error("Pin post failed", err);
      alert("Failed to update pinned post");
    }
  };
  const handleLike = async (reaction = "like") => {
    const res = await fetch(`${API}/api/vine/posts/${post.id}/like`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reaction }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.message || "Action not allowed");
      return;
    }
    setPostLikes(data.likes);
    setPostUserLiked(data.user_liked);
    setPostUserReaction(data.viewer_reaction || null);
    if (data.reaction_counts) {
      setReactionCounts((prev) => ({ ...prev, ...data.reaction_counts }));
    }
    setShowReactionPicker(false);
    setTimeout(() => {
      loadLikesPreviewNow();
    }, 0);
  };

  const handleBookmark = async () => {
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/bookmark`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setBookmarked(Boolean(data.user_bookmarked));
    } catch (err) {
      console.error("Bookmark failed", err);
    }
  };

  const openLikesModal = async () => {
    if (!canShowLikeCount || Number(postLikes || 0) <= 0) return;
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/likes?limit=100`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      setLikedUsers(Array.isArray(data.users) ? data.users : []);
      setLatestLiker(data.latest || null);
      if (data.reaction_counts) {
        setReactionCounts((prev) => ({ ...prev, ...data.reaction_counts }));
      }
      setShowLikesModal(true);
    } catch {
      // no-op
    }
  };

  const startReactionPress = (e) => {
    e.stopPropagation();
    reactionLongPressTriggered.current = false;
    clearTimeout(reactionPressTimer.current);
    reactionPressTimer.current = setTimeout(() => {
      reactionLongPressTriggered.current = true;
      setShowReactionPicker(true);
    }, 360);
  };

  const cancelReactionPress = () => {
    clearTimeout(reactionPressTimer.current);
  };

  const handleLikeButtonClick = (e) => {
    e.stopPropagation();
    if (reactionLongPressTriggered.current) {
      reactionLongPressTriggered.current = false;
      return;
    }
    handleLike("like");
  };
  

  const submitRevine = async (quoteContent = null) => {
    if (isCommunityInteractionLocked) {
      alert("Join this community to comment or revine.");
      return;
    }
    setRevineSubmitting(true);
    try {
      const hasQuote = quoteContent !== null;
      const res = await fetch(`${API}/api/vine/posts/${post.id}/revine`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(hasQuote ? { "Content-Type": "application/json" } : {}),
        },
        ...(hasQuote ? { body: JSON.stringify({ quote_content: quoteContent }) } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Action not allowed");
        return;
      }
      setRevines(data.revines);
      setUserRevined(data.user_revined);
      setShowRevineComposer(false);
      setRevineNote("");
    } catch (error) {
      console.error("Revine failed", error);
      alert("Could not update this revine");
    } finally {
      setRevineSubmitting(false);
    }
  };

  const handleRevine = () => {
    setShowRevineComposer((previous) => !previous);
  };
 
  const deleteMainPost = async () => {
    setShowDeleteConfirm(false);
    const res = await fetch(`${API}/api/vine/posts/${post.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      setIsDeleted(true);
      onDeletePost?.(post.id);
    }
  };

  const togglePostMenu = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (showPostMenu) {
      setShowPostMenu(false);
      return;
    }
    const rect = postMenuButtonRef.current?.getBoundingClientRect?.();
    if (rect) {
      const menuWidth = Math.min(220, Math.max(180, window.innerWidth - 16));
      const left = Math.min(
        Math.max(8, rect.right - menuWidth),
        Math.max(8, window.innerWidth - menuWidth - 8)
      );
      const top = Math.min(rect.bottom + 8, Math.max(8, window.innerHeight - 72));
      setPostMenuPosition({ top, left });
    }
    setShowPostMenu(true);
  };

  const openDeleteConfirm = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    setShowPostMenu(false);
    setShowDeleteConfirm(true);
  };

  const openPostReport = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    setShowPostMenu(false);
    reportOpenedAtRef.current = Date.now();
    setReportTarget({ postId: post.id, commentId: null });
    setReportCategory("abuse");
    setReportDetails("");
    setShowReportModal(true);
  };

  const openCommentReport = (commentId, commentPostId, e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    reportOpenedAtRef.current = Date.now();
    setReportTarget({ postId: commentPostId || post.id, commentId });
    setReportCategory("abuse");
    setReportDetails("");
    setShowReportModal(true);
  };

  const closeReportModal = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (Date.now() - reportOpenedAtRef.current < 260) return;
    setShowReportModal(false);
  };

  const submitReport = async () => {
    const reason = reportDetails.trim()
      ? `${reportCategory}: ${reportDetails.trim()}`
      : reportCategory;
    try {
      const res = await fetch(`${API}/api/vine/reports`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          post_id: reportTarget.postId,
          comment_id: reportTarget.commentId,
          reason,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to submit report");
        return;
      }
      alert("Reported to Guardian");
      setShowReportModal(false);
    } catch {
      alert("Failed to submit report");
    }
  };

  const targetComment = reportTarget.commentId
    ? comments.find((c) => Number(c.id) === Number(reportTarget.commentId))
    : null;
  const isReportingOwnTarget = reportTarget.commentId
    ? Number(targetComment?.user_id) === Number(current_user_id)
    : isPostAuthor;

  const sendComment = async (content, parent_comment_id = null, gifUrl = "") => {
    if (isCommunityInteractionLocked) {
      alert("Join this community to comment or revine.");
      return false;
    }
    if (!content.trim() && !gifUrl) return false;
    const finalContent = gifUrl
      ? `${content.trim()}${content.trim() ? "\n" : ""}${gifUrl}`
      : content;
    try {
      const res = await fetch(`${API}/api/vine/posts/${post.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ content: finalContent, parent_comment_id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to post comment");
        return false;
      }
      if (!parent_comment_id) {
        setText("");
        setCommentGifUrl("");
      }
      if (open) {
        fetchComments();
      } else {
        setCommentCount((prev) => prev + 1);
      }
      return true;
    } catch (error) {
      console.error("Comment failed", error);
      alert("Failed to post comment");
      return false;
    }
  };

  const requestDeleteComment = (cid) => {
    setCommentDeleteTarget(cid);
  };

  const confirmDeleteComment = async () => {
    if (!commentDeleteTarget) return;
    try {
      const res = await fetch(`${API}/api/vine/comments/${commentDeleteTarget}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || "Failed to delete comment");
        return;
      }
      setCommentDeleteTarget(null);
      fetchComments();
    } catch {
      alert("Failed to delete comment");
    }
  };

  const [mediaMountRef, shouldMountCarousel] = useNearScreen({
    rootMargin: "720px 0px",
    once: true,
  });

  if (isDeleted) return null;

  let postMedia = [];
  try {
    const parsed = JSON.parse(post.image_url || "[]");
    postMedia = Array.isArray(parsed) ? parsed : [post.image_url];
  } catch {
    postMedia = post.image_url ? [post.image_url] : [];
  }
  postMedia = postMedia.filter(Boolean);
  const pdfUrls = postMedia.filter((u) => /\.pdf(\?|$)/i.test(String(u)));
  const rawVisualMediaUrls = postMedia.filter((u) => !/\.pdf(\?|$)/i.test(String(u)));
  const linkPreviewImage = linkPreview?.image || (isNewsPost ? rawVisualMediaUrls[0] : null);
  // Link-preview artwork belongs to the preview card only; remove it from
  // the carousel payload to prevent the same image appearing twice.
  const visualMediaUrls = rawVisualMediaUrls.filter((url) => !linkPreviewImage || String(url) !== String(linkPreviewImage));
  const carouselMediaPayload = visualMediaUrls.length
    ? JSON.stringify(visualMediaUrls)
    : null;
  const isQuotedPost = Number(post.revined_by || 0) > 0;
  const isQuoteRevine = isQuotedPost && Boolean(String(post.revine_note || "").trim());
  const isNewsContent = isNewsPost || String(post.badge_type || "").toLowerCase() === "news" || /vine news/i.test(String(post.post_source_label || ""));
  const suggestedReplies = getSuggestedReplies(post.content);
  const headerAvatarUrl = isQuotedPost
    ? (post.reviner_avatar_url || post.avatar_url || DEFAULT_AVATAR)
    : (post.avatar_url || DEFAULT_AVATAR);

  // ── Render ──────────────────────────────────────
  return (
    <div
      className={`vine-post light-green-theme ${displayContext === "profile" ? "vine-post-profile" : ""} ${isNewsContent ? "vine-news-post" : ""} ${isPinnedPost ? "pinned" : ""} ${isQuotedPost ? "vine-post-quoted" : ""}`.trim()}
      id={`post-${post.id}`}
    >
      {displayContext === "profile" && isPinnedPost && (
        <div className="profile-pinned-strip" role="status" aria-label="Pinned to profile">
          <span className="profile-pinned-strip-icon" aria-hidden="true">✦</span>
          <span><strong>Pinned to profile</strong><small>Featured post</small></span>
        </div>
      )}
      {(isNewsContent || isQuotedPost) && <div className="vine-post-ribbons" aria-label="Post labels">
        {isNewsContent && <span className="vine-post-ribbon news"><span aria-hidden="true">✦</span>Vine News</span>}
        {isQuotedPost && <span className={`vine-post-ribbon ${isQuoteRevine ? "quote" : "revine"}`}><span aria-hidden="true">↻</span>{isQuoteRevine ? "Quote Revine" : "Revined"}</span>}
      </div>}
      <GifPickerModal
        open={gifPickerCommentOpen}
        token={token}
        onClose={() => setGifPickerCommentOpen(false)}
        onSelect={(gifUrl) => {
          setCommentGifUrl(gifUrl);
        }}
      />
      {/* Header: Avatar + User meta */}
      <div className="vine-post-header">
      <div
  ref={avatarRef}
  className="post-avatar"
  onMouseEnter={() => setShowMini(true)}   // desktop hover
  onMouseLeave={() => setShowMini(false)}
  onClick={(e) => {                         // mobile tap
    e.stopPropagation();
    setShowMini(v => !v);
  }}
>
  <img
    src={headerAvatarUrl}
    alt="avatar"
    onError={(e) => {
      e.currentTarget.src = DEFAULT_AVATAR;
    }}
  />

  {showMini && (
    <MiniProfileCard
      username={post.username}
      onClose={() => setShowMini(false)}
    />
  )}
</div>


        <div className="post-user-meta">
          {/* Revine indicator – top of meta */}
          {post.revined_by > 0 && (
            <div className="revine-top">
              <span className="revine-top-icon" aria-hidden="true">↻</span>
              <span><strong>{post.reviner_display_name || post.reviner_username || "Someone"}</strong> revined this</span>
            </div>
          )}
          {post.community_name && (
            <button
              className="community-chip"
              onClick={() => navigate(`/vine/communities/${post.community_slug}`)}
              title={`View ${post.community_name}`}
            >
              👥 {post.community_name}
            </button>
          )}

          {/* Username, verification, time */}
          <div className="meta-top">
            <div className="name-row">
              <span className="name-main">
                <strong
                  className="display-name clickable"
                  onClick={() => navigate(getVineProfilePath(post.username, post))}
                >
                  {typeof post.display_name === "string"
                    ? post.display_name
                    : typeof post.username === "string"
                    ? post.username
                    : ""}
                </strong>
                {(post.is_verified === 1 || isGuardianPost || isArcadePost) && (
                  <VineVerificationBadge
                    variant={isArcadePost ? "arcade" : isGuardianPost ? "guardian" : "verified"}
                    size={16}
                    label={isArcadePost ? "Vine Arcade verified" : isGuardianPost ? "Vine Guardian verified" : "Verified"}
                  />
                )}
              </span>
              {postFeeling && (
                <span className="inline-feeling">is feeling {formatFeelingLabel(postFeeling)}</span>
              )}
            </div>
            <div className="post-kebab-wrap">
              <button
                ref={postMenuButtonRef}
                className="post-kebab-btn"
                title="More"
                aria-expanded={showPostMenu ? "true" : "false"}
                onClick={togglePostMenu}
              >
                ⋯
              </button>
            </div>
          </div>
          {isMe && post.revined_by === 0 && (
            <div className="meta-line">
              <button
                className="pin-btn"
                onClick={pinPost}
                title={isPinnedPost ? "Unpin post" : "Pin post"}
                aria-label={isPinnedPost ? "Unpin post" : "Pin post"}
              >
                {isPinnedPost ? "✦" : "📌"}
              </button>
              {isPinnedPost && displayContext !== "profile" && (
                <span className="pinned-badge">
                  <span className="pinned-badge-icon" aria-hidden="true">✦</span>
                  <span>Pinned to profile</span>
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {post.revined_by > 0 && String(post.revine_note || "").trim() && (
        <section className="revine-note-card" aria-label="Revine note">
          <div className="revine-note-heading">
            <button
              type="button"
              className="revine-note-author"
              onClick={() => post.reviner_username && navigate(getVineProfilePath(post.reviner_username))}
            >
              <img
                src={post.reviner_avatar_url || DEFAULT_AVATAR}
                alt=""
                onError={(event) => { event.currentTarget.src = DEFAULT_AVATAR; }}
              />
              <span>
                <strong>{post.reviner_display_name || post.reviner_username || "Someone"}</strong>
                <small>added a note</small>
              </span>
            </button>
            <span className="revine-note-mark" aria-hidden="true">✦</span>
          </div>
          <p>{renderMentions(post.revine_note, navigate)}</p>
        </section>
      )}

      {/* Post content */}
      <p
        className={`vine-post-content ${
          displayPostContent &&
          displayPostContent.length < 120 &&
          !post.image_url
            ? "big-text"
            : ""
        } ${useStyledTextCard ? "styled-card-text" : ""}`}
        style={contentStyle}
      >
        {renderMentions(contentToShow, navigate)}
      </p>
      {hasLongContent && (
        <button
          className="see-more-btn"
          onClick={() => setIsExpanded((prev) => !prev)}
        >
          {isExpanded ? "See less" : "See more"}
        </button>
      )}

      {post.has_poll && (
        <div className="post-poll-box">
          {showPollQuestion && (
            <div className="post-poll-question">{poll?.question || "Poll"}</div>
          )}
          {poll?.expires_at && (
            <div className="post-poll-expiry">{formatPollExpiry(poll.expires_at)}</div>
          )}
          {pollLoading && !poll ? (
            <div className="post-poll-loading">Loading poll…</div>
          ) : (
            <div className="post-poll-options">
              {(poll?.options || []).map((opt) => {
                const total = Number(poll?.total_votes || 0);
                const votes = Number(opt.votes || 0);
                const percent = total > 0 ? Math.round((votes / total) * 100) : 0;
                const selected = Number(poll?.user_vote_option_id) === Number(opt.id);
                return (
                  <button
                    key={`poll-opt-${opt.id}`}
                    type="button"
                    className={`post-poll-option ${selected ? "selected" : ""}`}
                    onClick={() => votePoll(opt.id)}
                    disabled={Boolean(pollVotingOptionId) || pollExpired}
                  >
                    <span className="post-poll-option-label">{opt.option_text}</span>
                    <span className="post-poll-option-meta">
                      {total > 0 ? `${votes} • ${percent}%` : `${votes}`}
                    </span>
                  </button>
                );
              })}
              <div className="post-poll-total-votes">{Number(poll?.total_votes || 0)} votes</div>
            </div>
          )}
        </div>
      )}

      {linkPreview?.url && (
        <div
          className="link-preview"
          onClick={() => window.open(linkPreview.url, "_blank")}
        >
          {linkPreviewImage && (
            <img
              src={linkPreviewImage}
              alt={linkPreview.title || "Link preview"}
              className="link-preview-img"
              loading="lazy"
              decoding="async"
              fetchPriority="low"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          )}
          <div className="link-preview-body">
            <div className="link-preview-title">
              {linkPreview.title || linkPreview.url}
            </div>
            {linkPreview.description && (
              <div className="link-preview-desc">
                {linkPreview.description}
              </div>
            )}
            <div className="link-preview-domain">
              {linkPreview.site_name || linkPreview.domain || new URL(linkPreview.url).hostname}
            </div>
          </div>
        </div>
      )}

      {pdfUrls.length > 0 && (
        <div className="post-pdf-list">
          {pdfUrls.map((url, idx) => {
            const safeUrl = String(url || "");
            const fileName = safeUrl.split("/").pop()?.split("?")[0] || `document-${idx + 1}.pdf`;
            return (
              <div key={`${post.id}-pdf-${idx}`} className="post-pdf-item">
                <span className="pdf-icon">📄</span>
                <a href={safeUrl} target="_blank" rel="noreferrer">
                  {decodeURIComponent(fileName)}
                </a>
                <a href={safeUrl} download className="pdf-download-btn">
                  Download
                </a>
              </div>
            );
          })}
        </div>
      )}

      {/* Images carousel */}
      {carouselMediaPayload && (
  <div
    ref={mediaMountRef}
    className="carousel-shell"
    onClick={() => {
      const now = Date.now();
      if (now - lastTapRef.current < 300) {
        if (!postUserLiked) {
          handleLike("like");
        }
      }
      lastTapRef.current = now;
    }}
  >
    {shouldMountCarousel ? (
      <ImageCarousel
        imageUrl={carouselMediaPayload}
        layout={mediaLayout}
        onLike={handleLike}
        onRevine={handleRevine}
        onComments={() => {
          setOpen(true);
        }}
        comments={comments}
        commentsLoading={commentsLoading}
        composerAvatar={composerAvatar}
        canComment={Boolean(token) && !isCommunityInteractionLocked}
        commentDisabledMessage={
          isCommunityInteractionLocked
            ? "Join this community to comment."
            : !token
              ? "Log in to join the conversation."
              : ""
        }
        onSubmitComment={(content) => sendComment(content)}
        onCommentAuthorClick={(commentUsername) => {
          if (commentUsername) navigate(getVineProfilePath(commentUsername));
        }}
        likeCount={canShowLikeCount ? postLikes : null}
        revineCount={revines}
        commentCount={commentCount}
        userLiked={postUserLiked}
        userRevined={userRevined}
        displayName={post.display_name}
        username={post.username}
        timeLabel={formatPostDate(post.created_at)}
        caption={post.content}
      />
    ) : (
      <div className="carousel-deferred-placeholder" aria-hidden="true">
        <span>Preparing media…</span>
      </div>
    )}
  </div>
        )}
      {/* Action footer */}
      {taggedUsers.length > 0 && (
        <div className="post-tagged-users">
          <span className="post-tagged-label">Tagged:</span>
          {taggedUsers.map((u, idx) => (
            <button
              key={`post-tagged-${post.id}-${u}`}
              type="button"
              className="post-tagged-user"
              onClick={() => {
                if (String(u).toLowerCase() === "all") return;
                navigate(getVineProfilePath(u));
              }}
            >
              @{u}{idx < taggedUsers.length - 1 ? "," : ""}
            </button>
          ))}
        </div>
      )}
      {(postTimeLabel || postSourceLabel) && (
        <div
          className="post-classic-meta"
          title={postSourceLabel ? `Posted from ${postSourceLabel}` : postTimeLabel}
        >
          {postTimeLabel && (
            <span className="post-classic-time">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
                <path d="M12 7.5V12l3 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {postTimeLabel}
            </span>
          )}
          {postTimeLabel && postSourceLabel && <span className="post-classic-separator">·</span>}
          {postSourceLabel && (
            <span className="post-classic-source">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="4" y="4" width="16" height="13" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
                <path d="M9 21h6M12 17v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              Posted from {postSourceLabel}
            </span>
          )}
        </div>
      )}
      <div className="vine-post-footer" role="group" aria-label="Post actions">
        <div
          className="reaction-action-wrap"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            ref={likeButtonRef}
            className={`action-btn ${postUserLiked ? "active-like" : ""}`}
            onPointerDown={startReactionPress}
            onPointerUp={cancelReactionPress}
            onPointerCancel={cancelReactionPress}
            onPointerLeave={cancelReactionPress}
            onContextMenu={(e) => e.preventDefault()}
            onClick={handleLikeButtonClick}
            aria-label={`${postUserLiked ? "Change or remove reaction" : "React to post"}${canShowLikeCount ? `, ${postLikes} reactions` : ""}`}
            aria-pressed={postUserLiked}
            title={postUserLiked ? "Change reaction" : "React"}
          >
            <span className="post-action-icon">
              {postUserLiked && postUserReaction && postUserReaction !== "like" ? (
                <span className="post-action-reaction" aria-hidden="true">{REACTION_EMOJI[postUserReaction] || "❤️"}</span>
              ) : (
                <PostActionIcon type="like" active={postUserLiked} />
              )}
            </span>
            <span className="post-action-label">React</span>
            {canShowLikeCount && <span className="post-action-count">{postLikes}</span>}
          </button>
        </div>
        <button
          className="action-btn"
          aria-label={`${open ? "Close" : "Open"} comments, ${commentCount} comments`}
          aria-expanded={open}
          title="Comments"
          onClick={() => {
            setOpen(!open);
          }}
        >
          <span className="post-action-icon"><PostActionIcon type="comment" /></span>
          <span className="post-action-label">Comment</span>
          <span className="post-action-count">{commentCount}</span>
        </button>

        <button
          className={`action-btn ${userRevined ? "active-revine" : ""}`}
          disabled={isCommunityInteractionLocked}
          onClick={handleRevine}
          aria-label={`${userRevined ? "Remove revine" : "Revine post"}, ${revines} revines`}
          aria-pressed={userRevined}
          title={isCommunityInteractionLocked ? "Join this community to revine" : "Revine"}
        >
          <span className="post-action-icon"><PostActionIcon type="revine" /></span>
          <span className="post-action-label">Revine</span>
          <span className="post-action-count">{revines}</span>
        </button>

        <button
          className={`action-btn bookmark-btn ${bookmarked ? "active-bookmark" : ""}`}
          onClick={handleBookmark}
          title={bookmarked ? "Remove bookmark" : "Save post"}
          aria-label={bookmarked ? "Remove saved post" : "Save post"}
          aria-pressed={bookmarked}
        >
          <span className="post-action-icon"><PostActionIcon type="bookmark" active={bookmarked} /></span>
          <span className="post-action-label">{bookmarked ? "Saved" : "Save"}</span>
        </button>
        <button
          className="action-btn"
          aria-label="Copy link to post"
          title="Copy post link"
          onClick={() => {
            navigator.clipboard.writeText(
              `${API}/api/vine/share/${post.id}?preview=${SHARE_PREVIEW_VERSION}`
            );
            alert("Copied! 🌱");
          }}
        >
          <span className="post-action-icon"><PostActionIcon type="share" /></span>
          <span className="post-action-label">Share</span>
        </button>
      </div>
      {showRevineComposer && !isCommunityInteractionLocked && (
        <section className="revine-composer" aria-label="Revine options">
          <div className="revine-composer-head">
            <div>
              <span className="revine-composer-kicker">Share it your way</span>
              <h4>{userRevined ? "Update your revine" : "Add a note to this revine"}</h4>
              <p>Say what this post made you think, then keep the original attached below.</p>
            </div>
            <button
              type="button"
              className="revine-composer-close"
              onClick={() => setShowRevineComposer(false)}
              aria-label="Close revine options"
            >
              ×
            </button>
          </div>
          <textarea
            value={revineNote}
            onChange={(event) => setRevineNote(event.target.value.slice(0, 5000))}
            placeholder="Add your take…"
            maxLength={5000}
            rows={3}
            aria-label="Revine note"
          />
          <div className="revine-composer-footer">
            <span>{revineNote.length}/5000</span>
            <div className="revine-composer-actions">
              {userRevined && (
                <button
                  type="button"
                  className="revine-composer-remove"
                  onClick={() => submitRevine()}
                  disabled={revineSubmitting}
                >
                  Remove revine
                </button>
              )}
              <button
                type="button"
                className="revine-composer-quick"
                onClick={() => submitRevine()}
                disabled={revineSubmitting || userRevined}
              >
                {userRevined ? "Revined" : "Revine only"}
              </button>
              <button
                type="button"
                className="revine-composer-submit"
                onClick={() => submitRevine(revineNote.trim())}
                disabled={revineSubmitting || !revineNote.trim()}
              >
                {revineSubmitting ? "Sharing…" : userRevined ? "Update note" : "Quote Revine"}
              </button>
            </div>
          </div>
        </section>
      )}
      {canShowLikeCount && Number(postLikes || 0) > 0 && latestLiker && (
        <button className="liked-by-line" onClick={openLikesModal}>
          <span className="liked-by-avatar" aria-hidden="true">
            <img
              src={latestLiker.avatar_url || DEFAULT_AVATAR}
              alt=""
              onError={(event) => { event.currentTarget.src = DEFAULT_AVATAR; }}
            />
            <span>{REACTION_EMOJI[String(latestLiker.reaction || "like").toLowerCase()] || "❤️"}</span>
          </span>
          <span className="liked-by-copy">
            {String(latestLiker.reaction || "like").toLowerCase() === "like" ? "Liked by " : "Reacted by "}
            <strong className="liked-by-latest">
              {latestLiker.display_name || latestLiker.username}
              {(Number(latestLiker.is_verified) === 1 ||
                ["vine guardian", "vine_guardian", "vine news", "vine_news"].includes(
                  String(latestLiker.username || "").toLowerCase()
                )) && (
                <VineVerificationBadge
                  variant={["vine guardian", "vine_guardian", "vine news", "vine_news"].includes(String(latestLiker.username || "").toLowerCase()) ? "guardian" : "verified"}
                  size={16}
                />
              )}
            </strong>
            {Number(postLikes) > 1 ? ` and ${Number(postLikes) - 1} others` : ""}
          </span>
          <svg className="liked-by-chevron" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="m9 6 6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}

      {/* Comments section (collapsible) */}
      {open && (
        <div className="vine-comments-area">
          {/* Top close */}
          <div
            className="thread-controls-top"
            style={{ display: "flex", justifyContent: "flex-end", marginBottom: "10px" }}
          >
            <button className="close-thread-btn" onClick={() => setOpen(false)}>
              ✕ Close
            </button>
          </div>

          {/* Reply input */}
          {isCommunityInteractionLocked ? (
            <div className="community-join-note">Join this community to comment or reply.</div>
          ) : (
            <>
              <div className="comment-input-row">
                <img
                  src={composerAvatar}
                  className="comment-composer-avatar"
                  alt=""
                  onError={(e) => {
                    e.currentTarget.src = DEFAULT_AVATAR;
                  }}
                />
                <div className="comment-composer-shell">
                  <textarea
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      e.target.style.height = "inherit";
                      e.target.style.height = `${e.target.scrollHeight}px`;
                      const anchor = getMentionAnchor(e.target.value, e.target.selectionStart);
                      setMentionAnchor(anchor);
                    }}
                    placeholder="Write a comment..."
                    rows={1}
                  />
                  <div className="comment-composer-actions">
                    <button className="gif-pick-btn" type="button" onClick={addGifToComment}>
                      GIF
                    </button>
                    <button
                      className="comment-send-btn"
                      type="button"
                      onClick={() => sendComment(text, null, commentGifUrl)}
                    >
                      Reply
                    </button>
                  </div>
                </div>
              </div>
              {!text.trim() && !commentGifUrl && <div className="suggested-replies" aria-label="Suggested replies">
                <span>Quick reply</span>
                {suggestedReplies.map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => setText(suggestion)}>{suggestion}</button>
                ))}
              </div>}
              {commentGifUrl && (
                <div className="comment-gif-preview">
                  <img src={commentGifUrl} alt="Selected GIF" />
                  <button type="button" onClick={() => setCommentGifUrl("")}>×</button>
                </div>
              )}
              {mentionResults.length > 0 && mentionAnchor && (
                <div className="mention-suggest-list">
                  {mentionResults.map((u) => (
                    <button
                      key={`mention-${u.id}`}
                      className="mention-suggest-item"
                      onClick={() => {
                        setText((prev) => applyMention(prev, mentionAnchor, u.username));
                        setMentionAnchor(null);
                        setMentionResults([]);
                      }}
                    >
                      <img
                        src={u.avatar_url || DEFAULT_AVATAR}
                        alt={u.username}
                        onError={(e) => {
                          e.currentTarget.src = DEFAULT_AVATAR;
                        }}
                      />
                      <div>
                        <div className="mention-name">{u.display_name || u.username}</div>
                        <div className="mention-handle">@{u.username}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {mentionAnchor && (
                <div className="mention-preview">
                  {renderMentions(text, navigate)}
                </div>
              )}
            </>
          )}

          {/* Threaded comments */}
          <div className="vine-thread-list">
          {comments.map((c) => (
  <Comment
    key={c.id}
    comment={c}
    targetCommentId={targetCommentId}
    commentLikes={commentLikes}
    commentUserLiked={commentUserLiked}
    commentUserReaction={commentUserReaction}
    setCommentLikes={setCommentLikes}
    setCommentUserLiked={setCommentUserLiked}
    setCommentUserReaction={setCommentUserReaction}
    onReply={sendComment}
    onDelete={requestDeleteComment}
    canReply={!isCommunityInteractionLocked}
    isPostOwner={isPostAuthor}
    currentUserId={current_user_id}
    currentUserAvatar={composerAvatar}
    isModerator={isModerator}
    token={token}
    onReport={openCommentReport}
    threadLayout={displayContext === "profile" ? "compact-tree" : "nested"}
  />
))}

          </div>

          {/* Bottom close for long threads */}
          {comments.length > 2 && (
            <button
              className="close-thread-btn bottom"
              onClick={() => setOpen(false)}
            >
              ↑ Close Thread
            </button>
          )}
        </div>
      )}
      {showReportModal && typeof document !== "undefined" &&
        createPortal(
          <div
            className="report-modal-backdrop"
            onPointerDown={closeReportModal}
          >
            <div
              className="report-modal"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <div className="report-modal-title">Report to Guardian</div>
              {!isReportingOwnTarget && (
                <>
                  <div className="report-modal-subtitle">
                    Choose a complaint category
                  </div>
                  <div className="report-category-grid">
                    {["abuse", "bad content", "disinformation", "privacy violation"].map((cat) => (
                      <button
                        key={cat}
                        className={`report-chip ${reportCategory === cat ? "active" : ""}`}
                        onClick={() => setReportCategory(cat)}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                  <textarea
                    className="report-details"
                    placeholder="Extra details (optional)"
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    maxLength={500}
                  />
                </>
              )}
              <div className="report-modal-actions">
                <button className="secondary" onClick={() => setShowReportModal(false)}>
                  Cancel
                </button>
                {!isReportingOwnTarget && (
                  <button className="primary" onClick={submitReport}>
                    Send Report
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
      {showDeleteConfirm && typeof document !== "undefined" &&
        createPortal(
          <div
            className="report-modal-backdrop"
            onPointerDown={() => setShowDeleteConfirm(false)}
          >
            <div
              className="report-modal"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <div className="report-modal-title">Delete this post?</div>
              <div className="report-modal-subtitle">
                This will permanently remove it from Vine. You can&apos;t undo this.
              </div>
              <div className="report-modal-actions">
                <button className="secondary" onClick={() => setShowDeleteConfirm(false)}>
                  Keep post
                </button>
                <button className="danger" onClick={deleteMainPost}>
                  Delete post
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {commentDeleteTarget && typeof document !== "undefined" &&
        createPortal(
          <div
            className="report-modal-backdrop"
            onPointerDown={() => setCommentDeleteTarget(null)}
          >
            <div
              className="report-modal"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <div className="report-modal-title">Delete this comment?</div>
              <div className="report-modal-subtitle">
                This will remove it from the conversation for everyone.
              </div>
              <div className="report-modal-actions">
                <button className="secondary" onClick={() => setCommentDeleteTarget(null)}>
                  Keep comment
                </button>
                <button className="danger" onClick={confirmDeleteComment}>
                  Delete comment
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {showPostMenu && typeof document !== "undefined" &&
        createPortal(
          <div
            ref={postMenuRef}
            className="post-kebab-menu"
            style={{
              top: `${postMenuPosition.top}px`,
              left: `${postMenuPosition.left}px`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {(isPostAuthor || isModerator) && (
              <button
                type="button"
                className="post-kebab-item danger"
                onClick={openDeleteConfirm}
              >
                Delete post
              </button>
            )}
            {!isPostAuthor && (
              <button
                type="button"
                className="post-kebab-item"
                onClick={openPostReport}
              >
                Report to Guardian
              </button>
            )}
          </div>,
          document.body
        )}
      {showLikesModal && typeof document !== "undefined" &&
        createPortal(
          <div className="report-modal-backdrop" onClick={() => setShowLikesModal(false)}>
            <div className="likes-modal" onClick={(e) => e.stopPropagation()}>
              <div className="likes-modal-title">Reactions</div>
              <div className="likes-reaction-summary">
                {Object.entries(reactionCounts || {})
                  .filter(([, total]) => Number(total || 0) > 0)
                  .map(([key, total]) => (
                    <span key={`summary-${post.id}-${key}`} className="likes-summary-chip">
                      {REACTION_EMOJI[key] || "❤️"} {total}
                    </span>
                  ))}
              </div>
              <div className="likes-modal-list">
                {likedUsers.map((u) => (
                  <button
                    key={`like-user-${u.id}`}
                    className="likes-user-row"
                    onClick={() => {
                      setShowLikesModal(false);
                      navigate(getVineProfilePath(u.username));
                    }}
                  >
                    <img
                      src={u.avatar_url || DEFAULT_AVATAR}
                      alt={u.username}
                      onError={(e) => {
                        e.currentTarget.src = DEFAULT_AVATAR;
                      }}
                    />
                    <div className="likes-user-meta">
                      <div className="likes-user-name">
                        <span className="likes-user-reaction">
                          {REACTION_EMOJI[String(u.reaction || "like").toLowerCase()] || "❤️"}
                        </span>
                        {u.display_name || u.username}
                        {Number(u.is_verified) === 1 && <VineVerificationBadge size={14} />}
                      </div>
                      <div className="likes-user-username">
                        @{u.username} · {REACTION_LABEL[String(u.reaction || "like").toLowerCase()] || "Liked"}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
              <button className="close-thread-btn bottom" onClick={() => setShowLikesModal(false)}>
                Close
              </button>
            </div>
          </div>,
          document.body
        )}
      {showReactionPicker && typeof document !== "undefined" &&
        createPortal(
          <div
            className="reaction-picker-pop reaction-picker-floating"
            style={{ left: `${reactionPickerPos.left}px`, top: `${reactionPickerPos.top}px` }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {POST_REACTIONS.map((item) => (
              <button
                key={`react-${post.id}-${item.key}`}
                type="button"
                className={`reaction-pill ${postUserReaction === item.key ? "active" : ""}`}
                onClick={() => handleLike(item.key)}
                title={item.label}
              >
                <span>{item.emoji}</span>
                <small>{item.label}</small>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}

const areVinePostCardPropsEqual = (prevProps, nextProps) => (
  prevProps.post?.id === nextProps.post?.id &&
  prevProps.post?.likes === nextProps.post?.likes &&
  prevProps.post?.comments === nextProps.post?.comments &&
  prevProps.post?.revines === nextProps.post?.revines &&
  prevProps.post?.revined_by === nextProps.post?.revined_by &&
  prevProps.post?.revine_note === nextProps.post?.revine_note &&
  prevProps.post?.reviner_username === nextProps.post?.reviner_username &&
  prevProps.post?.reviner_display_name === nextProps.post?.reviner_display_name &&
  prevProps.post?.user_liked === nextProps.post?.user_liked &&
  prevProps.post?.viewer_reaction === nextProps.post?.viewer_reaction &&
  prevProps.post?.user_bookmarked === nextProps.post?.user_bookmarked &&
  prevProps.post?.is_pinned === nextProps.post?.is_pinned &&
  prevProps.post?.post_source_label === nextProps.post?.post_source_label &&
  prevProps.focusComments === nextProps.focusComments &&
  prevProps.targetCommentId === nextProps.targetCommentId &&
  prevProps.isMe === nextProps.isMe &&
  prevProps.communityInteractionLocked === nextProps.communityInteractionLocked &&
  prevProps.mediaLayout === nextProps.mediaLayout &&
  prevProps.isNewsPost === nextProps.isNewsPost &&
  prevProps.onTogglePin === nextProps.onTogglePin
);

const commentContainsTarget = (node, targetId) => {
  if (!node || !targetId) return false;
  if (String(node.id) === String(targetId)) return true;
  return Array.isArray(node.replies) && node.replies.some((reply) => commentContainsTarget(reply, targetId));
};

const totalDescendants = (node) => {
  if (!node?.replies?.length) return 0;
  return node.replies.reduce((sum, reply) => sum + 1 + totalDescendants(reply), 0);
};

// ────────────────────────────────────────────────
//  NESTED COMMENT COMPONENT
// ────────────────────────────────────────────────

function Comment({
  comment,
  depth = 0,
  targetCommentId = null,
  commentLikes,
  commentUserLiked,
  commentUserReaction,
  setCommentLikes,
  setCommentUserLiked,
  setCommentUserReaction,
  onReply,
  onDelete,
  canReply = true,
  isPostOwner,
  currentUserId,
  currentUserAvatar = DEFAULT_AVATAR,
  isModerator,
  token,
  onReport,
  threadLayout = "nested",
}) {

  const navigate = useNavigate();
  const [mentionResults, setMentionResults] = useState([]);
  const [mentionAnchor, setMentionAnchor] = useState(null);

  const [replying, setReplying] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [showReplies, setShowReplies] = useState(true);
  const [gifPickerReplyOpen, setGifPickerReplyOpen] = useState(false);
  const [replyGifUrl, setReplyGifUrl] = useState("");
  const [showCommentReactionPicker, setShowCommentReactionPicker] = useState(false);
  const [commentReactionPickerPos, setCommentReactionPickerPos] = useState({ left: 0, top: 0 });
  const commentLikeBtnRef = useRef(null);
  const commentReactionPressTimer = useRef(null);
  const commentReactionLongPressTriggered = useRef(false);

  const addGifToReply = () => setGifPickerReplyOpen(true);
  const currentCommentReaction =
    commentUserReaction?.[comment.id] || (commentUserLiked?.[comment.id] ? "like" : null);

  const canDelete =
    isPostOwner ||
    Number(currentUserId) === Number(comment.user_id) ||
    isModerator;
  const isGuardianComment = ["vine guardian","vine_guardian","vine news","vine_news"].includes(String(comment.username || "").toLowerCase());
  const isTargetComment = String(targetCommentId || "") === String(comment.id);
  const isNested = depth > 0;
  const hasReplies = (comment.replies?.length || 0) > 0;
  const descendantCount = totalDescendants(comment);
  const isCompactTree = threadLayout === "compact-tree";
  const showChildReplies = hasReplies && (isCompactTree ? showReplies : depth > 0 || showReplies);
  const targetExistsInReplies = Boolean(targetCommentId) && (comment.replies || []).some((reply) =>
    commentContainsTarget(reply, targetCommentId)
  );

  useEffect(() => {
    const q = mentionAnchor?.query;
    if (!q) {
      setMentionResults([]);
      return;
    }
    const timeout = setTimeout(async () => {
      try {
        const res = await fetch(`${API}/api/vine/users/mention?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        setMentionResults(Array.isArray(data) ? data : []);
      } catch {
        setMentionResults([]);
      }
    }, 120);
    return () => clearTimeout(timeout);
  }, [mentionAnchor?.query, token]);

  useEffect(() => {
    const closePicker = () => setShowCommentReactionPicker(false);
    document.addEventListener("pointerdown", closePicker);
    return () => {
      clearTimeout(commentReactionPressTimer.current);
      document.removeEventListener("pointerdown", closePicker);
    };
  }, []);

  useEffect(() => {
    if (targetExistsInReplies) {
      setShowReplies(true);
    }
  }, [targetExistsInReplies]);

  useEffect(() => {
    if (!isTargetComment) return;
    const timer = window.setTimeout(() => {
      const commentEl = document.querySelector(`#comment-${comment.id}`);
      if (!commentEl) return;
      commentEl.scrollIntoView({ behavior: "smooth", block: "center" });
      commentEl.classList.add("highlight-comment");
      window.setTimeout(() => commentEl.classList.remove("highlight-comment"), 2000);
    }, 160);

    return () => window.clearTimeout(timer);
  }, [comment.id, isTargetComment, showReplies]);

  useEffect(() => {
    if (!showCommentReactionPicker) return;
    const updatePosition = () => {
      const btn = commentLikeBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const pickerWidth = 340;
      const margin = 8;
      const left = Math.min(
        Math.max(margin, rect.left),
        Math.max(margin, window.innerWidth - pickerWidth - margin)
      );
      const top = Math.max(margin, rect.top - 64);
      setCommentReactionPickerPos({ left, top });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [showCommentReactionPicker]);

  const handleCommentReaction = async (reaction = "like") => {
    const res = await fetch(`${API}/api/vine/comments/${comment.id}/like`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reaction }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.message || "Action not allowed");
      return;
    }
    setCommentLikes((prev) => ({
      ...prev,
      [comment.id]: Number(data.like_count || 0),
    }));
    setCommentUserLiked((prev) => ({
      ...prev,
      [comment.id]: Boolean(data.user_liked),
    }));
    setCommentUserReaction((prev) => ({
      ...prev,
      [comment.id]: data.user_reaction || null,
    }));
    setShowCommentReactionPicker(false);
  };

  const startCommentReactionPress = (e) => {
    e.stopPropagation();
    commentReactionLongPressTriggered.current = false;
    clearTimeout(commentReactionPressTimer.current);
    commentReactionPressTimer.current = setTimeout(() => {
      commentReactionLongPressTriggered.current = true;
      setShowCommentReactionPicker(true);
    }, 360);
  };

  const cancelCommentReactionPress = () => {
    clearTimeout(commentReactionPressTimer.current);
  };

  const handleCommentLikeClick = (e) => {
    e.stopPropagation();
    if (commentReactionLongPressTriggered.current) {
      commentReactionLongPressTriggered.current = false;
      return;
    }
    handleCommentReaction("like");
  };

  const nestedRepliesTree = showChildReplies ? (
    <div className={`nested-replies depth-${depth + 1}`}>
      {comment.replies.map((reply) => (
        <Comment
          key={reply.id}
          comment={reply}
          depth={depth + 1}
          targetCommentId={targetCommentId}
          commentLikes={commentLikes}
          commentUserLiked={commentUserLiked}
          commentUserReaction={commentUserReaction}
          setCommentLikes={setCommentLikes}
          setCommentUserLiked={setCommentUserLiked}
          setCommentUserReaction={setCommentUserReaction}
          onReply={onReply}
          onDelete={onDelete}
          canReply={canReply}
          isPostOwner={isPostOwner}
          currentUserId={currentUserId}
          currentUserAvatar={currentUserAvatar}
          isModerator={isModerator}
          token={token}
          onReport={onReport}
          threadLayout={threadLayout}
        />
      ))}
    </div>
  ) : null;

  return (
    <div
      className={`vine-comment-node ${isTargetComment ? "target-comment-node" : ""} ${isNested ? "is-nested-comment" : ""} ${showReplies && hasReplies ? "is-thread-open" : ""} ${isCompactTree ? "is-compact-tree-node" : ""}`}
      id={`comment-${comment.id}`}
    >
      <GifPickerModal
        open={gifPickerReplyOpen}
        token={token}
        onClose={() => setGifPickerReplyOpen(false)}
        onSelect={(gifUrl) => {
          setReplyGifUrl(gifUrl);
        }}
      />
      <div className="comment-shell">
        <div className={`comment-avatar-rail ${showReplies && hasReplies ? "has-open-thread" : ""}`}>
          <div className="comment-avatar-stack">
            <img
              src={comment.avatar_url || DEFAULT_AVATAR}
              className="comment-avatar"
              alt=""
              onClick={() => navigate(getVineProfilePath(comment.username))}
              onError={(e) => {
                e.currentTarget.src = DEFAULT_AVATAR;
              }}
            />
          </div>
        </div>

        <div className="comment-stack">
          <div className="comment-bubble-shell">
            <div className="comment-content-column">
              <div className="comment-bubble">
                {comment.is_highlighted === 1 && <div className="comment-highlight-ribbon" aria-label="Highlighted comment">✦ Highlighted comment</div>}
                <div className="comment-meta">
                  <div className="comment-meta-text">
                    <strong
                      className="comment-username"
                      onClick={() => navigate(getVineProfilePath(comment.username))}
                    >
                      {comment.display_name || comment.username}

                      {(comment.is_verified === 1 || isGuardianComment) && (
                        <VineVerificationBadge
                          variant={isGuardianComment ? "guardian" : "verified"}
                          size={16}
                        />
                      )}
                    </strong>

                    <span className="time">
                      • {formatPostDate(comment.created_at || comment.sort_time)}
                    </span>
                  </div>
                </div>

                <p className="comment-text">{renderMentions(comment.content, navigate)}</p>
              </div>

              <div className="comment-actions">
                <button
                  ref={commentLikeBtnRef}
                  className={`mini-btn ${commentUserLiked?.[comment.id] ? "active-like" : ""}`}
                  onPointerDown={startCommentReactionPress}
                  onPointerUp={cancelCommentReactionPress}
                  onPointerCancel={cancelCommentReactionPress}
                  onPointerLeave={cancelCommentReactionPress}
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={handleCommentLikeClick}
                >
                  {commentUserLiked?.[comment.id]
                    ? (REACTION_EMOJI[currentCommentReaction] || "❤️")
                    : "🤍"}{" "}
                  {commentLikes?.[comment.id] ?? comment.like_count ?? 0}
                </button>

                <button className="mini-btn" onClick={() => setReplying(!replying)} disabled={!canReply}>
                  Reply
                </button>

                <button
                  className="mini-btn"
                  onPointerDown={(e) => onReport?.(comment.id, comment.post_id, e)}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  Report
                </button>

                {canDelete && (
                  <button
                    className="mini-btn del-text"
                    onClick={() => onDelete(comment.id)}
                  >
                    Delete
                  </button>
                )}
              </div>

              {replying && canReply && (
                <div className="comment-reply-box">
                  <img
                    src={currentUserAvatar}
                    className="comment-composer-avatar comment-composer-avatar-small"
                    alt=""
                    onError={(e) => {
                      e.currentTarget.src = DEFAULT_AVATAR;
                    }}
                  />
                  <div className="comment-composer-shell comment-composer-shell-reply">
                    <input
                      value={replyText}
                      onChange={(e) => {
                        setReplyText(e.target.value);
                        const anchor = getMentionAnchor(e.target.value, e.target.selectionStart);
                        setMentionAnchor(anchor);
                      }}
                      placeholder={`Reply to ${comment.display_name || comment.username}`}
                    />
                    <div className="comment-composer-actions comment-composer-actions-reply">
                      <button className="gif-pick-btn" type="button" onClick={addGifToReply}>
                        GIF
                      </button>
                      <button
                        className="comment-send-btn"
                        type="button"
                        onClick={async () => {
                          await onReply(replyText, comment.id, replyGifUrl);
                          setShowReplies(true);
                          setReplyText("");
                          setReplyGifUrl("");
                          setReplying(false);
                        }}
                      >
                        Send
                      </button>
                    </div>
                  </div>
                  {replyGifUrl && (
                    <div className="comment-gif-preview">
                      <img src={replyGifUrl} alt="Selected GIF" />
                      <button type="button" onClick={() => setReplyGifUrl("")}>×</button>
                    </div>
                  )}
                  {mentionResults.length > 0 && mentionAnchor && (
                    <div className="mention-suggest-list">
                      {mentionResults.map((u) => (
                        <button
                          key={`mention-r-${u.id}`}
                          className="mention-suggest-item"
                          onClick={() => {
                            setReplyText((prev) => applyMention(prev, mentionAnchor, u.username));
                            setMentionAnchor(null);
                            setMentionResults([]);
                          }}
                        >
                          <img
                            src={u.avatar_url || DEFAULT_AVATAR}
                            alt={u.username}
                            onError={(e) => {
                              e.currentTarget.src = DEFAULT_AVATAR;
                            }}
                          />
                          <div>
                            <div className="mention-name">{u.display_name || u.username}</div>
                            <div className="mention-handle">@{u.username}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {mentionAnchor && (
                    <div className="mention-preview">
                      {renderMentions(replyText, navigate)}
                    </div>
                  )}
                </div>
              )}

              {hasReplies && (
                <>
                  {(depth === 0 || isCompactTree) && (
                    <button
                      className={`toggle-replies-btn ${isCompactTree ? "toggle-replies-rail" : ""}`}
                      aria-expanded={showReplies}
                      aria-label={showReplies ? `Hide ${descendantCount} replies` : `View ${descendantCount} replies`}
                      title={showReplies ? "Hide replies" : "View replies"}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowReplies((prev) => !prev);
                      }}
                    >
                      {showReplies ? `Hide replies (${descendantCount})` : `View replies (${descendantCount})`}
                    </button>
                  )}
                  {!isCompactTree && nestedRepliesTree}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      {isCompactTree && nestedRepliesTree}
      {showCommentReactionPicker && typeof document !== "undefined" &&
        createPortal(
          <div
            className="reaction-picker-pop reaction-picker-floating"
            style={{
              left: `${commentReactionPickerPos.left}px`,
              top: `${commentReactionPickerPos.top}px`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {POST_REACTIONS.map((item) => (
              <button
                key={`comment-react-${comment.id}-${item.key}`}
                type="button"
                className={`reaction-pill ${currentCommentReaction === item.key ? "active" : ""}`}
                onClick={() => handleCommentReaction(item.key)}
                title={item.label}
              >
                <span>{item.emoji}</span>
                <small>{item.label}</small>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}

// ────────────────────────────────────────────────
//  UTILITY: Build threaded comments
// ────────────────────────────────────────────────

function buildThreads(comments) {
  const map = {};
  const roots = [];
  const getCreatedAt = (comment) => {
    const raw = comment?.created_at;
    const parsed = raw ? new Date(String(raw).replace(" ", "T")).getTime() : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const sortThreadBranch = (nodes) => {
    nodes.sort((a, b) => {
      const timeDiff = getCreatedAt(a) - getCreatedAt(b);
      if (timeDiff !== 0) return timeDiff;
      return Number(a.id || 0) - Number(b.id || 0);
    });
    nodes.forEach((node) => {
      if (node.replies?.length) {
        sortThreadBranch(node.replies);
      }
    });
  };

  comments.forEach((c) => {
    map[c.id] = { ...c, replies: [] };
  });

  comments.forEach((c) => {
    if (c.parent_comment_id && map[c.parent_comment_id]) {
      map[c.parent_comment_id].replies.push(map[c.id]);
    } else {
      roots.push(map[c.id]);
    }
  });

  const reached = new Set();
  const markReached = (nodes) => {
    nodes.forEach((node) => {
      if (!node || reached.has(node.id)) return;
      reached.add(node.id);
      if (node.replies?.length) {
        markReached(node.replies);
      }
    });
  };
  markReached(roots);

  Object.values(map).forEach((node) => {
    if (!reached.has(node.id)) {
      roots.push(node);
      markReached([node]);
    }
  });

  sortThreadBranch(roots);
  return roots;
}

export default memo(VinePostCard, areVinePostCardPropsEqual);
