import React, { useEffect, useMemo, useState } from "react";
import { sortUsersByActivity, useChatStore } from "../store/useChatStore.js";
import { useAuthStore } from "../store/useAuthStore.js";
import { useFriendStore } from "../store/useFriendStore.js";
import { SidebarSkeleton } from "./SkeletonLoader.jsx";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  MessageSquare,
  Search,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import NewChatModal from "./NewChatModal.jsx";
import FriendRequestsModal from "./FriendRequestsModal.jsx";
import { TUESDAY_USER } from "../store/useAiStore.js";
import { formatConversationTime } from "../lib/utils.js";

function renderLastMessagePreview(lastMsg, emptyLabel) {
  if (!lastMsg) {
    return <span className="text-zinc-600 italic">{emptyLabel}</span>;
  }
  if (lastMsg.image && !lastMsg.text) {
    return (
      <span className="inline-flex items-center gap-1 text-zinc-400">
        <span>📷</span>
        <span>Photo</span>
      </span>
    );
  }
  if (lastMsg.video && !lastMsg.text) {
    return (
      <span className="inline-flex items-center gap-1 text-zinc-400">
        <span>🎥</span>
        <span>Video</span>
      </span>
    );
  }
  return (
    lastMsg.text ||
    (lastMsg.image ? "📷 Photo" : lastMsg.video ? "🎥 Video" : "")
  );
}

const ConversationRow = ({
  user,
  isSelected,
  isOnline,
  allowPresence,
  unreadCount,
  lastMsg,
  emptyLabel,
  onSelect,
}) => (
  <button
    type="button"
    onClick={() => onSelect(user)}
    className={`w-full p-2.5 sm:p-3 flex items-center gap-3 transition-colors relative text-left group cursor-pointer ${
      isSelected
        ? "bg-zinc-800/80 border-r-2 border-indigo-500"
        : "hover:bg-zinc-900/60"
    }`}
    title={user.fullName}
  >
    <div className="relative mx-auto md:mx-auto lg:mx-0 shrink-0">
      {user.profilePic ? (
        <img
          src={user.profilePic}
          alt={user.fullName}
          className="w-11 h-11 object-cover rounded-full border border-zinc-800"
        />
      ) : (
        <div className="w-11 h-11 rounded-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/20 flex items-center justify-center font-bold text-sm">
          {user.fullName?.charAt(0)?.toUpperCase() || "U"}
        </div>
      )}
      {allowPresence && isOnline && (
        <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-500 rounded-full ring-2 ring-zinc-950" />
      )}
      {unreadCount > 0 && (
        <span className="hidden md:flex lg:hidden absolute -top-1 -right-1 min-w-4 h-4 px-1 items-center justify-center rounded-full bg-indigo-600 text-white font-bold text-[9px] shadow-sm">
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      )}
    </div>

    <div className="block md:hidden lg:block text-left min-w-0 flex-1">
      <div className="flex items-center justify-between gap-1 mb-0.5">
        <span
          className={`font-medium text-sm truncate ${
            unreadCount > 0 ? "text-white font-semibold" : "text-zinc-200"
          }`}
        >
          {user.fullName}
        </span>
        {lastMsg?.createdAt && (
          <span
            className={`text-[11px] font-mono shrink-0 ${
              unreadCount > 0 ? "text-indigo-400 font-medium" : "text-zinc-500"
            }`}
          >
            {formatConversationTime(lastMsg.createdAt)}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-1">
        <p
          className={`text-xs truncate max-w-[155px] ${
            unreadCount > 0 ? "text-zinc-200 font-medium" : "text-zinc-500"
          }`}
        >
          {renderLastMessagePreview(lastMsg, emptyLabel)}
        </p>

        {unreadCount > 0 && (
          <span className="shrink-0 min-w-5 h-5 px-1.5 flex items-center justify-center rounded-full bg-indigo-600 text-white font-bold text-[10px] shadow-sm">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </div>
    </div>
  </button>
);

const Sidebar = () => {
  const {
    getUsers,
    users,
    selectedUser,
    setSelectedUser,
    isUsersLoading,
    unreadCounts,
  } = useChatStore();
  const { onlineUsers } = useAuthStore();
  const {
    friends,
    incomingRequests,
    outgoingRequests,
    isLoading: isFriendsLoading,
    actionLoading,
    respondToFriendRequest,
    cancelFriendRequest,
  } = useFriendStore();

  const [showOnlineOnly, setShowOnlineOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isDiscoverOpen, setIsDiscoverOpen] = useState(false);
  const [isRequestsOpen, setIsRequestsOpen] = useState(false);
  const [isRequestsExpanded, setIsRequestsExpanded] = useState(true);

  useEffect(() => {
    getUsers();
  }, [getUsers]);

  const { friendsList, dmOnlyConversations, onlineFriendCount } = useMemo(() => {
    const dmMap = new Map(users.map((u) => [u._id, u]));
    const friendIds = new Set(friends.map((f) => f._id));
    const lowerQuery = searchQuery.toLowerCase();

    const mergedFriends = sortUsersByActivity(
      friends.map((friend) => ({
        ...friend,
        lastMessage: dmMap.get(friend._id)?.lastMessage || null,
      }))
    );

    const onlineCount = mergedFriends.filter((f) =>
      onlineUsers.includes(f._id)
    ).length;

    const visibleFriends = mergedFriends
      .filter((f) => (showOnlineOnly ? onlineUsers.includes(f._id) : true))
      .filter((f) => (f.fullName || "").toLowerCase().includes(lowerQuery));

    // Only show historical non-friend DM conversations under Direct Messages to avoid duplicates
    const visibleDms = showOnlineOnly
      ? []
      : users
          .filter((u) => !friendIds.has(u._id))
          .filter((u) => (u.fullName || "").toLowerCase().includes(lowerQuery));

    return {
      friendsList: visibleFriends,
      dmOnlyConversations: visibleDms,
      onlineFriendCount: onlineCount,
    };
  }, [users, friends, onlineUsers, showOnlineOnly, searchQuery]);

  if (isUsersLoading && isFriendsLoading && friends.length === 0 && users.length === 0) {
    return <SidebarSkeleton />;
  }

  const totalPendingRequests = incomingRequests.length + outgoingRequests.length;

  return (
    <aside className="h-full w-full md:w-20 lg:w-72 border-r border-zinc-800/80 flex flex-col transition-all duration-200 bg-zinc-950/40">
      {/* Header */}
      <div className="border-b border-zinc-800/80 w-full p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-5 h-5 text-indigo-400 shrink-0" />
            <span className="font-semibold text-zinc-100 inline md:hidden lg:inline text-sm truncate">
              Messages
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setIsRequestsOpen(true)}
              className="relative p-1.5 rounded-lg text-zinc-400 hover:text-indigo-400 hover:bg-zinc-800/80 transition-colors cursor-pointer"
              title="Friend Requests"
              aria-label="Open Friend Requests"
            >
              <UserCheck className="w-4 h-4" />
              {incomingRequests.length > 0 && (
                <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 flex items-center justify-center rounded-full bg-indigo-600 text-white font-bold text-[9px]">
                  {incomingRequests.length > 9 ? "9+" : incomingRequests.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setIsDiscoverOpen(true)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-indigo-400 hover:bg-zinc-800/80 transition-colors cursor-pointer"
              title="Discover People"
              aria-label="Discover People"
            >
              <UserPlus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative block md:hidden lg:block">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            placeholder="Filter friends & chats..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 bg-zinc-900/80 border border-zinc-800 rounded-lg text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 transition-colors"
          />
        </div>

        {/* Online filter toggle */}
        <div className="flex md:hidden lg:flex items-center justify-between pt-0.5">
          <label className="cursor-pointer flex items-center gap-2 text-xs text-zinc-400 select-none">
            <input
              type="checkbox"
              checked={showOnlineOnly}
              onChange={(e) => setShowOnlineOnly(e.target.checked)}
              className="w-3.5 h-3.5 rounded bg-zinc-900 border-zinc-700 text-indigo-600 focus:ring-0 focus:ring-offset-0 cursor-pointer accent-indigo-600"
            />
            <span>Show online only</span>
          </label>
          <span className="text-[11px] text-zinc-500 font-mono">
            ({onlineFriendCount} online)
          </span>
        </div>
      </div>

      {/* Scrollable Sections */}
      <div className="overflow-y-auto w-full py-2 flex-1 scrollbar-thin scrollbar-thumb-zinc-800">
        {/* Tuesday AI Companion (separate section) */}
        <div className="px-2 mb-2">
          <button
            type="button"
            onClick={() => setSelectedUser(TUESDAY_USER)}
            className={`w-full p-2.5 rounded-xl flex items-center gap-3 transition-all relative text-left group cursor-pointer ${
              selectedUser?._id === TUESDAY_USER._id
                ? "bg-violet-950/40 border border-violet-500/40 shadow-lg shadow-violet-950/20"
                : "hover:bg-zinc-900/70 border border-transparent"
            }`}
            title="Tuesday"
          >
            <div className="relative mx-auto md:mx-auto lg:mx-0 shrink-0">
              <div className="w-11 h-11 rounded-full bg-gradient-to-tr from-violet-600 via-indigo-600 to-fuchsia-500 flex items-center justify-center shadow-md shadow-violet-600/25 group-hover:scale-105 transition-transform">
                <Sparkles className="w-5 h-5 text-white" />
              </div>
              <span className="absolute -top-0.5 -right-0.5 w-3 h-3 bg-fuchsia-400 rounded-full ring-2 ring-zinc-950" />
            </div>

            <div className="block md:hidden lg:block text-left min-w-0 flex-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sm text-zinc-100 group-hover:text-white transition-colors">
                  Tuesday
                </span>
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide uppercase bg-violet-500/20 text-violet-300 border border-violet-500/30">
                  AI
                </span>
              </div>
              <p className="text-xs text-zinc-500 truncate">Active</p>
            </div>
          </button>
        </div>

        {/* 1. FRIENDS SECTION */}
        <div className="flex md:hidden lg:flex items-center gap-2 px-4 py-1.5 mt-1">
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
            Friends
          </span>
          <span className="text-[10px] font-mono text-zinc-600">
            ({friends.length})
          </span>
          <div className="flex-1 h-px bg-zinc-800/80" />
        </div>

        {friendsList.map((friend) => (
          <ConversationRow
            key={friend._id}
            user={friend}
            isSelected={selectedUser?._id === friend._id}
            isOnline={onlineUsers.includes(friend._id)}
            allowPresence={true}
            unreadCount={unreadCounts?.[friend._id] || 0}
            lastMsg={friend.lastMessage}
            emptyLabel={
              onlineUsers.includes(friend._id)
                ? "Online · Say hello"
                : "Friend · Tap to chat"
            }
            onSelect={setSelectedUser}
          />
        ))}

        {friendsList.length === 0 && (
          <div className="block md:hidden lg:block text-center text-zinc-500 py-5 px-4 text-xs space-y-2">
            <p>
              {friends.length === 0
                ? "No friends yet. Discover people to connect."
                : "No friends match the current filter."}
            </p>
            {friends.length === 0 && (
              <button
                type="button"
                onClick={() => setIsDiscoverOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/15 border border-indigo-500/20 text-indigo-400 hover:bg-indigo-600/25 transition-colors text-xs font-medium cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Discover People</span>
              </button>
            )}
          </div>
        )}

        {/* 2. DIRECT MESSAGES SECTION */}
        <div className="flex md:hidden lg:flex items-center gap-2 px-4 py-1.5 mt-2">
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
            Direct Messages
          </span>
          {dmOnlyConversations.length > 0 && (
            <span className="text-[10px] font-mono text-zinc-600">
              ({dmOnlyConversations.length})
            </span>
          )}
          <div className="flex-1 h-px bg-zinc-800/80" />
        </div>

        {dmOnlyConversations.map((user) => (
          <ConversationRow
            key={user._id}
            user={user}
            isSelected={selectedUser?._id === user._id}
            isOnline={false}
            allowPresence={false}
            unreadCount={unreadCounts?.[user._id] || 0}
            lastMsg={user.lastMessage}
            emptyLabel="Conversation history"
            onSelect={setSelectedUser}
          />
        ))}

        {dmOnlyConversations.length === 0 && (
          <div className="block md:hidden lg:block px-4 py-2.5 text-[11px] text-zinc-600 flex items-center gap-1.5">
            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            <span>
              {users.length > 0
                ? "Active friend chats appear above"
                : "No past direct messages"}
            </span>
          </div>
        )}

        {/* 3. FRIEND REQUESTS SECTION (Compact & Expandable) */}
        <div className="block md:hidden lg:block mt-2">
          <div className="flex items-center justify-between px-4 py-1.5">
            <button
              type="button"
              onClick={() => setIsRequestsExpanded((prev) => !prev)}
              className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
            >
              {isRequestsExpanded ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronRight className="w-3 h-3" />
              )}
              <span>Friend Requests</span>
              {incomingRequests.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[9px] font-bold">
                  {incomingRequests.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setIsRequestsOpen(true)}
              className="text-[10px] font-mono text-indigo-400 hover:text-indigo-300 cursor-pointer"
            >
              View all
            </button>
          </div>

          {isRequestsExpanded && (
            <div className="px-2 space-y-1.5">
              {totalPendingRequests === 0 ? (
                <p className="px-2 py-2 text-[11px] text-zinc-600">
                  No pending requests
                </p>
              ) : (
                <>
                  {incomingRequests.map((req) => {
                    const reqId = req.requestId || req._id;
                    const user = req.user || {};
                    const isBusy = Boolean(actionLoading[`respond:${reqId}`]);

                    return (
                      <div
                        key={reqId}
                        className="p-2 rounded-xl bg-zinc-900/70 border border-zinc-800/80 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/20 flex items-center justify-center font-bold text-xs shrink-0">
                            {user.fullName?.charAt(0)?.toUpperCase() || "U"}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-zinc-200 truncate">
                              {user.fullName}
                            </p>
                            <p className="text-[10px] text-indigo-400">
                              Incoming request
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => respondToFriendRequest(reqId, "accept")}
                            className="p-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 transition-colors disabled:opacity-50 cursor-pointer"
                            title="Accept"
                            aria-label={`Accept request from ${user.fullName}`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => respondToFriendRequest(reqId, "reject")}
                            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 transition-colors disabled:opacity-50 cursor-pointer"
                            title="Reject"
                            aria-label={`Reject request from ${user.fullName}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {outgoingRequests.map((req) => {
                    const reqId = req.requestId || req._id;
                    const user = req.user || {};
                    const isBusy = Boolean(actionLoading[`cancel:${user._id}`]);

                    return (
                      <div
                        key={reqId}
                        className="p-2 rounded-xl bg-zinc-900/40 border border-zinc-800/60 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700 flex items-center justify-center font-bold text-xs shrink-0">
                            {user.fullName?.charAt(0)?.toUpperCase() || "U"}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-zinc-300 truncate">
                              {user.fullName}
                            </p>
                            <p className="text-[10px] text-zinc-500 flex items-center gap-1">
                              <Clock className="w-2.5 h-2.5" />
                              <span>Request Sent</span>
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => cancelFriendRequest(user._id)}
                          className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200 transition-colors disabled:opacity-50 cursor-pointer"
                          title="Cancel request"
                          aria-label={`Cancel request to ${user.fullName}`}
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <X className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <NewChatModal
        isOpen={isDiscoverOpen}
        onClose={() => setIsDiscoverOpen(false)}
      />

      <FriendRequestsModal
        isOpen={isRequestsOpen}
        onClose={() => setIsRequestsOpen(false)}
      />
    </aside>
  );
};

export default Sidebar;

