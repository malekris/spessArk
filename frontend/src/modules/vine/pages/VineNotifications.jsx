import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import "./VineNotifications.css";
import {
  getVineToken,
  getVineUser,
  isVineTokenExpired,
} from "../utils/vineAuth";
import { socket } from "../../../socket";

const API = import.meta.env.VITE_API_BASE || "http://localhost:5001";

export default function VineNotifications() {
  const [notifications, setNotifications] = useState([]);
  const [notificationFilter, setNotificationFilter] = useState("all");
  const navigate = useNavigate();
  const token = getVineToken();
  const viewerId = Number(getVineUser()?.id || 0);
  const hasLiveSession = Boolean(token) && !isVineTokenExpired(token);
  useEffect(() => {
    document.title = "Vine — Notifications";
  }, []);
  useEffect(() => {
    if (!token) return;

    const controller = new AbortController();
    const acknowledgeNotifications = async (rows) => {
      const throughId = rows.reduce(
        (highestId, notification) => Math.max(highestId, Number(notification?.id || 0)),
        0
      );
      if (!throughId) return;

      const res = await fetch(`${API}/api/vine/notifications/seen`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ through_id: throughId }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Notification badge acknowledgement failed");
    };

    const loadNotifications = async ({ acknowledge = false } = {}) => {
      const res = await fetch(`${API}/api/vine/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
        cache: "no-store",
      });

      const data = await res.json();
      if (controller.signal.aborted) return;
      const rows = Array.isArray(data) ? data : [];
      setNotifications(rows);
      if (acknowledge) await acknowledgeNotifications(rows);
    };

    const handleNotificationRead = ({ id } = {}) => {
      if (!id) return;
      setNotifications((prev) =>
        prev.map((notification) =>
          String(notification.id) === String(id)
            ? { ...notification, is_read: 1 }
            : notification
        )
      );
    };

    const refreshNotifications = () => {
      loadNotifications().catch((err) => {
        if (err?.name !== "AbortError") {
          console.error("Failed to load notifications", err);
        }
      });
    };

    loadNotifications({ acknowledge: true }).catch((err) => {
      if (err?.name !== "AbortError") {
        console.error("Failed to load notifications", err);
      }
    });
    socket.on("notification", refreshNotifications);
    socket.on("notification_read", handleNotificationRead);

    return () => {
      controller.abort();
      socket.off("notification", refreshNotifications);
      socket.off("notification_read", handleNotificationRead);
    };
  }, [token, viewerId]);
  
  const getMeta = (n) => {
    if (!n?.meta_json) return {};
    if (typeof n.meta_json === "object") return n.meta_json || {};
    try {
      return JSON.parse(n.meta_json);
    } catch {
      return {};
    }
  };

  const getActorUsername = (notification) => {
    const meta = getMeta(notification);
    return String(
      notification?.username ||
        meta?.username ||
        meta?.actor_username ||
        ""
    ).trim();
  };

  const getActorDisplayName = (notification) => {
    const meta = getMeta(notification);
    return String(
      notification?.display_name ||
        meta?.display_name ||
        meta?.actor_display_name ||
        getActorUsername(notification) ||
        "Someone"
    ).trim();
  };

  const openActorProfile = async (notification) => {
    await markRead(notification.id);
    const username = getActorUsername(notification);
    if (!username) return;
    navigate(`/vine/profile/${username}`);
  };

  const buildPostTarget = (notification) => {
    const meta = getMeta(notification);
    const postId = notification?.post_id || meta?.post_id || meta?.target_post_id || null;
    const commentId =
      notification?.comment_id || meta?.comment_id || meta?.target_comment_id || null;

    if (!postId) return null;
    const params = new URLSearchParams();
    if (commentId) params.set("comment", String(commentId));
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return `/vine/post/${postId}${suffix}`;
  };

  const resolveNotificationPath = (notification) => {
    const meta = getMeta(notification);
    const actorUsername = getActorUsername(notification);

    if (["game_invite", "game_turn", "game_finished"].includes(notification.type)) return `/vine/games?multiplayer=1${meta.match_id ? `&match=${encodeURIComponent(meta.match_id)}` : ''}`;

    if ((notification.type === "follow" || notification.type === "follow_request_accepted") && actorUsername) {
      return `/vine/profile/${actorUsername}`;
    }
    if (notification.type === "poke" && actorUsername) {
      return `/vine/profile/${actorUsername}`;
    }
    if (
      notification.type === "weekly_rewind_shared" ||
      notification.type === "monthly_rewind_shared" ||
      notification.type === "yearly_rewind_shared" ||
      notification.type === "anniversary_shared"
    ) {
      return buildPostTarget(notification);
    }
    if (notification.type === "guestbook_entry" && actorUsername) {
      return `/vine/profile/${meta.profile_username || actorUsername}`;
    }
    if (notification.type === "profile_media_comment" || notification.type === "profile_media_reply") {
      const profileUsername = meta.profile_username || actorUsername;
      const mediaType = meta.media_type === "banner" ? "banner" : "avatar";
      return profileUsername ? `/vine/profile/${profileUsername}?media=${mediaType}` : null;
    }
    if (notification.type === "birthday" && actorUsername) {
      return `/vine/profile/${actorUsername}`;
    }
    if (notification.type === "follow_request") {
      return "/vine/settings";
    }
    if (notification.type === "report_post" || notification.type === "report_comment") {
      return "/vine/guardian/moderation?type=reports";
    }
    if (notification.type === "appeal") {
      return "/vine/guardian/moderation?type=appeals";
    }
    if (notification.type === "community_announcement") {
      return buildFeedTarget(notification) || (meta.community_slug ? `/vine/communities/${meta.community_slug}?tab=announcements` : null);
    }
    if (notification.type === "community_eclass_started") {
      if (meta.target_path) return meta.target_path;
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}?tab=eclass`;
      return null;
    }
    if (
      notification.type === "community_assignment_created"
      || notification.type === "community_assignment_graded"
      || notification.type === "community_assignment_reminder"
    ) {
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}?tab=assignments`;
      return null;
    }
    if (notification.type === "community_assignment_submission") {
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}?tab=assignments`;
      return null;
    }
    if (notification.type === "community_quest_created") {
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}?tab=quests`;
      return null;
    }
    if (notification.type === "community_join_request") {
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}?tab=settings`;
      return null;
    }
    if (notification.type === "community_join_approved") {
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}`;
      return null;
    }
    if (notification.type === "community_welcome") {
      if (meta.target_path) return meta.target_path;
      if (meta.community_slug) return `/vine/communities/${meta.community_slug}`;
      return "/vine/communities";
    }
    if (
      notification.type === "community_group_chat_created" ||
      notification.type === "community_group_chat_added"
    ) {
      if (meta.target_path) return meta.target_path;
      if (meta.conversation_id) return `/vine/dms/${meta.conversation_id}`;
      return "/vine/dms";
    }
    if (notification.type === "missed_call") {
      if (meta.target_path) return meta.target_path;
      if (meta.conversation_id) return `/vine/dms/${meta.conversation_id}`;
      return "/vine/dms";
    }

    const postTarget = hasLiveSession
      ? buildFeedTarget(notification)
      : buildPostTarget(notification);
    if (postTarget) return postTarget;
    return null;
  };

  const buildFeedTarget = (notification) => {
    const meta = getMeta(notification);
    const postId = notification?.post_id || meta?.post_id || meta?.target_post_id || null;
    const commentId =
      notification?.comment_id || meta?.comment_id || meta?.target_comment_id || null;
    if (!postId) return null;

    const params = new URLSearchParams();
    params.set("post", String(postId));
    if (commentId) params.set("comment", String(commentId));
    return `/vine/feed?${params.toString()}`;
  };

  const hasPostContext = (notification) => Boolean(
    notification?.post_id ||
      notification?.comment_id ||
      getMeta(notification)?.post_id ||
      getMeta(notification)?.comment_id ||
      getMeta(notification)?.target_post_id ||
      getMeta(notification)?.target_comment_id
  );
  
  const renderText = (n) => {
    const meta = getMeta(n);
    switch (n.type) {
      case "like": {
        const reaction = String(meta.reaction || "like").toLowerCase();
        if (reaction === "love") return "loved your post";
        if (reaction === "happy") return "reacted 😄 to your post";
        if (reaction === "sad") return "reacted 😢 to your post";
        if (reaction === "care") return "reacted 🤗 to your post";
        return "liked your post";
      }
      case "comment": return "commented on your post";
      case "reply": return "replied to your comment";
      case "follow": return "followed you";
      case "like_comment": {
        const reaction = String(meta.reaction || "like").toLowerCase();
        if (reaction === "love") return "loved your comment";
        if (reaction === "happy") return "reacted 😄 to your comment";
        if (reaction === "sad") return "reacted 😢 to your comment";
        if (reaction === "care") return "reacted 🤗 to your comment";
        return "liked your comment";
      }
      case "revine": return "revined your post";
      case "mention_post": return "mentioned you in a post";
      case "mention_comment": return "mentioned you in a comment";
      case "follow_request": return "requested to follow you";
      case "follow_request_accepted": return "accepted your follow request";
      case "poke": return meta.poked_back ? "poked you back" : "poked you";
      case "game_invite": return "invited you to play Vine Archery 🏹";
      case "game_turn": return "finished their turn in Vine Archery 🏹";
      case "game_finished": return "finished your Vine Archery match 🏹";
      case "weekly_rewind_shared": return "shared a Vine Weekly Rewind 🎞️";
      case "monthly_rewind_shared": return "shared a Vine Monthly Rewind 🌙";
      case "yearly_rewind_shared": return "shared a Vine End-of-Year Rewind ✨";
      case "anniversary_shared": {
        const years = Math.max(1, Number(meta.years_on_vine || 1));
        return `marked ${years} ${years === 1 ? "year" : "years"} on Vine 🎉`;
      }
      case "guestbook_entry": return "left a guestbook note for your approval";
      case "profile_media_comment":
        return `commented on your ${meta.media_type === "banner" ? "cover photo" : "profile picture"}`;
      case "profile_media_reply":
        return `replied to your comment on a ${meta.media_type === "banner" ? "cover photo" : "profile picture"}`;
      case "missed_call": return "called you. You missed the audio call";
      case "report_post": return "reported a post to Guardian";
      case "report_comment": return "reported a comment to Guardian";
      case "appeal": return "submitted an appeal";
      case "account_suspended": return "paused your feed, statuses, posting, interactions, and messaging access";
      case "account_unsuspended": return "lifted your suspension";
      case "guardian_warning": return "sent you a warning about reported content";
      case "community_announcement":
        return `posted a community announcement${meta.community_name ? ` in "${meta.community_name}"` : ""}`;
      case "community_eclass_started":
        return `started Vine eClass${meta.title ? `: "${meta.title}"` : ""}${meta.community_name ? ` in "${meta.community_name}"` : ""}`;
      case "community_assignment_created":
        return `posted a new assignment: "${meta.title || "Untitled assignment"}"`;
      case "community_assignment_reminder":
        return `reminded you to submit${meta.assignment_title ? `: "${meta.assignment_title}"` : " an assignment"}`;
      case "community_quest_created":
        return `started a community quest${meta.quest_title ? `: "${meta.quest_title}"` : ""}`;
      case "community_assignment_submission": {
        const isPractical = String(meta.assignment_type || "").toLowerCase() === "practical";
        if (isPractical) {
          return `Submitted a practical assignment${meta.assignment_title ? `: "${meta.assignment_title}"` : ""}`;
        }
        return `${meta.is_resubmission ? "resubmitted" : "submitted"} assignment work${meta.assignment_title ? `: "${meta.assignment_title}"` : ""}`;
      }
      case "community_join_request":
        return `requested to join ${meta.community_name ? `"${meta.community_name}"` : "your community"}`;
      case "community_join_approved":
        return `approved your join request${meta.community_name ? ` for "${meta.community_name}"` : ""}`;
      case "community_welcome":
        return `welcomed you to ${meta.community_name ? `"${meta.community_name}"` : "a community"}`;
      case "community_group_chat_created":
        return `created the community group chat${meta.community_name ? ` for "${meta.community_name}"` : ""}`;
      case "community_group_chat_added":
        return `added you to the community group chat${meta.community_name ? ` for "${meta.community_name}"` : ""}`;
      case "community_assignment_graded": {
        const score = meta.score;
        const points = meta.assignment_points;
        const base =
          score === null || score === undefined || score === ""
            ? "graded your submission."
            : points !== null && points !== undefined && points !== ""
            ? `graded your submission: ${score}/${points}.`
            : `graded your submission: ${score}.`;
        const title = meta.assignment_title ? ` (${meta.assignment_title})` : "";
        return `${base}${title}`;
      }
      case "birthday":
        return "is celebrating a birthday today — send them a birthday message";
      default: return "interacted with you";
    }
  };
  const timeAgo = (dateString) => {
    const now = new Date();
    const past = new Date(dateString);
    const seconds = Math.floor((now - past) / 1000);
  
    if (seconds < 5) return "just now";
    if (seconds < 60) return `${seconds} seconds ago`;
  
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  
    const days = Math.floor(hours / 24);
    if (days === 1) return "yesterday";
    if (days < 7) return `${days} days ago`;
  
    return past.toLocaleDateString(); // fallback for old dates
  };
  
  const isNew = (dateString) => {
    const now = new Date();
    const past = new Date(dateString);
    return (now - past) < 60000; // less than 1 minute
  };

  const markRead = async (id) => {
    const notificationKey = String(id || "");
    if (!notificationKey) return false;
    const current = notifications.find((notification) => String(notification.id) === notificationKey);
    if (Number(current?.is_read) === 1) return true;

    setNotifications((prev) =>
      prev.map((notification) =>
        String(notification.id) === notificationKey
          ? { ...notification, is_read: 1 }
          : notification
      )
    );
    try {
      const res = await fetch(
        `${API}/api/vine/notifications/${encodeURIComponent(notificationKey)}/read`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || Number(data?.is_read) !== 1) throw new Error("Notification read update failed");
      // Re-apply after the request so a concurrent socket refresh cannot leave
      // this item visually unread.
      setNotifications((prev) =>
        prev.map((notification) =>
          String(notification.id) === notificationKey
            ? { ...notification, is_read: 1 }
            : notification
        )
      );
      return true;
    } catch {
      setNotifications((prev) =>
        prev.map((notification) =>
          String(notification.id) === notificationKey
            ? { ...notification, is_read: 0 }
            : notification
        )
      );
      return false;
    }
  };

  const openNotification = async (notification) => {
    await markRead(notification.id);
    const target = resolveNotificationPath(notification);
    if (target) navigate(target);
  };

  const respondFollowRequest = async (notification, action) => {
    let requestId = getMeta(notification).follow_request_id;
    if (!requestId) {
      try {
        const res = await fetch(`${API}/api/vine/users/me/follow-requests`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const list = await res.json();
        const match = Array.isArray(list)
          ? list.find((r) => String(r.username || "").toLowerCase() === String(notification.username || "").toLowerCase())
          : null;
        requestId = match?.id || null;
      } catch {
        requestId = null;
      }
    }
    if (!requestId) return;
    try {
      const res = await fetch(`${API}/api/vine/users/follow-requests/${requestId}/respond`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) return;
      await markRead(notification.id);
      setNotifications((prev) => prev.filter((n) => n.id !== notification.id));
    } catch (err) {
      console.error("Follow request response failed", err);
    }
  };

  const visibleNotifications = notificationFilter === "unread"
    ? notifications.filter((notification) => Number(notification?.is_read) !== 1)
    : notifications;

  const startBirthdayDm = async (notification) => {
    const userId = Number(notification?.actor_id || getMeta(notification)?.birthday_user_id || 0);
    if (!userId) return;
    try {
      const res = await fetch(`${API}/api/dms/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "Cannot start conversation");
        return;
      }
      await markRead(notification.id);
      if (data.conversationId) {
        navigate(`/vine/dms/${data.conversationId}`);
        return;
      }
      const p = new URLSearchParams({
        username: getActorUsername(notification),
        displayName: getActorDisplayName(notification),
      });
      navigate(`/vine/dms/new/${userId}?${p.toString()}`);
    } catch (err) {
      console.error("Failed to start birthday DM", err);
      alert("Cannot start conversation");
    }
  };
  
  
  return (
    <div className="vine-notifications-page">

      {/* Top bar */}
      <div className="vine-profile-topbar">
        <button
          className="notif-topbar-back"
          onClick={() => navigate("/vine/feed")}
          aria-label="Back to feed"
        >
          <span className="notif-topbar-back-icon">←</span>
          <span className="notif-topbar-back-label">Feed</span>
        </button>
        <h3>Notifications</h3>
      </div>

      <div className="notif-filter-bar" role="tablist" aria-label="Notification filters">
        <button
          type="button"
          role="tab"
          aria-selected={notificationFilter === "all"}
          className={notificationFilter === "all" ? "active" : ""}
          onClick={() => setNotificationFilter("all")}
        >
          All
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={notificationFilter === "unread"}
          className={notificationFilter === "unread" ? "active" : ""}
          onClick={() => setNotificationFilter("unread")}
        >
          Unread
        </button>
      </div>

      {/* Empty state */}
      {visibleNotifications.length === 0 && (
        <div className="empty-notifs">
          <strong>
            {notificationFilter === "unread" ? "No unread notifications" : "No notifications yet"}
          </strong>
          <span>
            {notificationFilter === "unread"
              ? "Notifications you have not opened will appear here."
              : "New activity will appear here."}
          </span>
        </div>
      )}

      {/* List */}
     
      {visibleNotifications.length > 0 && <div className="notif-list-window">
      {visibleNotifications.map(n => (
  <div
    key={n.id}
    className={`notif-row ${Number(n.is_read) !== 1 ? "unread" : ""}`}
    role="button"
    tabIndex={0}
    onClick={() => openNotification(n)}
    onKeyDown={(event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      void openNotification(n);
    }}
    
  
  >
    <div className="notif-avatar">
      {n.avatar_url ? (
        <img
          src={n.avatar_url}
          alt={getActorDisplayName(n)}
          onClick={(e) => {
            e.stopPropagation();
            void openActorProfile(n);
          }}
        />
      ) : (
        <span
          onClick={(e) => {
            e.stopPropagation();
            void openActorProfile(n);
          }}
        >
          {getActorDisplayName(n)[0]?.toUpperCase() || "U"}
        </span>
      )}
    </div>

    <div className="notif-body">
      <div className="notif-text">
      {isNew(n.created_at) && <span className="new-badge">NEW</span>}
        <strong
          className="notif-user"
          onClick={(e) => {
            e.stopPropagation();
            void openActorProfile(n);
          }}
        >
          <span>{getActorDisplayName(n)}</span>
          {(Number(n.is_verified) === 1 || ["vine guardian","vine_guardian","vine news","vine_news"].includes(getActorUsername(n).toLowerCase())) && (
            <span className={`verified ${["vine guardian","vine_guardian","vine news","vine_news"].includes(getActorUsername(n).toLowerCase()) ? "guardian" : ""}`}>
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none">
                <path
                  d="M20 6L9 17l-5-5"
                  stroke="white"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          )}
        </strong>{" "}
        {renderText(n)}
      </div>

      <div className="notif-time">
        {timeAgo(n.created_at)}
         </div>
      {n.type === "birthday" && (
        <div className="notif-meta-row">
          <span className="notif-birthday-badge">🎉 Birthday today</span>
        </div>
      )}
      {n.type === "follow_request" && Number(n.is_read) !== 1 && (
        <div
          className="notif-actions"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="notif-action accept"
            onClick={() => respondFollowRequest(n, "accept")}
          >
            Accept
          </button>
          <button
            className="notif-action decline"
            onClick={() => respondFollowRequest(n, "reject")}
          >
            Rescind
          </button>
        </div>
      )}
      {hasPostContext(n) && (
        <div className="notif-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className="notif-action feed-jump"
            onClick={async () => {
              await markRead(n.id);
              const target = buildFeedTarget(n);
              if (target) navigate(target);
            }}
          >
            View in feed
          </button>
        </div>
      )}
      {n.type === "birthday" && (
        <div className="notif-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className="notif-action birthday-wish"
            onClick={() => startBirthdayDm(n)}
          >
            🎂 Send birthday wish
          </button>
        </div>
      )}

    </div>
    {Number(n.is_read) !== 1 && <span className="notif-unread-dot" aria-hidden="true" />}
  </div>
))}
      </div>}

    </div>
  );
}
