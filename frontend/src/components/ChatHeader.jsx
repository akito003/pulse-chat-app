import React, { useState } from "react";
import { useChatStore } from "../store/useChatStore.js";
import { useAuthStore } from "../store/useAuthStore.js";
import { useAiStore } from "../store/useAiStore.js";
import { useFriendStore } from "../store/useFriendStore.js";
import ModalDialog from "./ModalDialog.jsx";
import {
  Check,
  Clock,
  Loader2,
  Phone,
  RotateCcw,
  Sparkles,
  UserMinus,
  UserPlus,
  Video,
  X,
} from "lucide-react";
import toast from "react-hot-toast";

const ChatHeader = () => {
  const { selectedUser, setSelectedUser } = useChatStore();
  const { onlineUsers } = useAuthStore();
  const { clearAiHistory } = useAiStore();
  const {
    friends,
    incomingRequests,
    outgoingRequests,
    sendFriendRequest,
    respondToFriendRequest,
    cancelFriendRequest,
    removeFriend,
    actionLoading,
  } = useFriendStore();

  const [isUnfriendModalOpen, setIsUnfriendModalOpen] = useState(false);

  const isAi = selectedUser?.isAi;
  const isFriend = !isAi && friends.some((f) => f._id === selectedUser?._id);
  const isOnline = isFriend && onlineUsers.includes(selectedUser?._id);
  const incomingReq = !isAi
    ? incomingRequests.find((r) => r.user?._id === selectedUser?._id)
    : null;
  const outgoingReq = !isAi
    ? outgoingRequests.find((r) => r.user?._id === selectedUser?._id)
    : null;

  const handleCallClick = (type) => {
    toast(`${type} calling will be available in the next release!`, {
      icon: "📞",
      duration: 3000,
    });
  };

  const handleClearAi = async () => {
    if (window.confirm("Are you sure you want to clear this conversation?")) {
      await clearAiHistory();
    }
  };

  const handleConfirmUnfriend = async () => {
    if (!selectedUser?._id) return;
    await removeFriend(selectedUser._id);
    setIsUnfriendModalOpen(false);
  };

  const isBusy = Boolean(
    selectedUser?._id &&
      (actionLoading[`remove:${selectedUser._id}`] ||
        actionLoading[`send:${selectedUser._id}`] ||
        actionLoading[`cancel:${selectedUser._id}`] ||
        (incomingReq && actionLoading[`respond:${incomingReq.requestId || incomingReq._id}`]))
  );

  return (
    <div className="p-3.5 border-b border-zinc-800/80 bg-zinc-950/40 backdrop-blur-sm">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3 min-w-0">
          {/* Avatar */}
          <div className="relative shrink-0">
            {isAi ? (
              <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-violet-600 via-indigo-600 to-fuchsia-500 flex items-center justify-center shadow-md shadow-violet-600/25">
                <Sparkles className="w-5 h-5 text-white" />
              </div>
            ) : selectedUser.profilePic ? (
              <img
                src={selectedUser.profilePic}
                alt={selectedUser.fullName}
                className="w-10 h-10 object-cover rounded-full border border-zinc-800"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/20 flex items-center justify-center font-bold text-sm">
                {selectedUser.fullName?.charAt(0)?.toUpperCase() || "U"}
              </div>
            )}
            {!isAi && isFriend && isOnline && (
              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-500 rounded-full ring-2 ring-zinc-950" />
            )}
            {isAi && (
              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-fuchsia-400 rounded-full ring-2 ring-zinc-950" />
            )}
          </div>

          {/* User info */}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-zinc-100 text-sm leading-tight truncate">
                {selectedUser.fullName}
              </h3>
              {isAi && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold tracking-wide uppercase bg-violet-500/20 text-violet-300 border border-violet-500/30">
                  AI
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              {isAi ? (
                <span className="text-zinc-500">Active</span>
              ) : !isFriend ? (
                <span className="text-zinc-500">Not connected · History only</span>
              ) : isOnline ? (
                <span className="text-emerald-400 font-medium">Online</span>
              ) : (
                "Offline"
              )}
            </p>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {isAi ? (
            <button
              type="button"
              onClick={handleClearAi}
              className="p-2 text-zinc-400 hover:text-rose-400 hover:bg-zinc-800/60 rounded-lg transition-colors flex items-center gap-1.5 text-xs font-medium cursor-pointer"
              title="Clear chat"
            >
              <RotateCcw className="w-4 h-4" />
              <span className="hidden sm:inline">Clear Chat</span>
            </button>
          ) : isFriend ? (
            <>
              <button
                type="button"
                onClick={() => handleCallClick("Voice")}
                className="p-2 text-zinc-400 hover:text-indigo-400 hover:bg-zinc-800/60 rounded-lg transition-colors cursor-pointer"
                title="Voice call"
              >
                <Phone className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => handleCallClick("Video")}
                className="p-2 text-zinc-400 hover:text-indigo-400 hover:bg-zinc-800/60 rounded-lg transition-colors cursor-pointer"
                title="Video call"
              >
                <Video className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsUnfriendModalOpen(true)}
                className="p-2 text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
                title="Remove friend"
                aria-label="Remove friend"
              >
                <UserMinus className="w-4 h-4" />
              </button>
            </>
          ) : incomingReq ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                respondToFriendRequest(incomingReq.requestId || incomingReq._id, "accept")
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>Accept Request</span>
            </button>
          ) : outgoingReq ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => cancelFriendRequest(selectedUser._id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
              title="Cancel outgoing request"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Request Sent</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => sendFriendRequest(selectedUser._id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <UserPlus className="w-3.5 h-3.5" />
              )}
              <span>Add Friend</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSelectedUser(null)}
            className="p-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 rounded-lg transition-colors ml-1 cursor-pointer"
            title="Close chat"
            aria-label="Close chat"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Confirmation dialog for unfriending */}
      <ModalDialog
        isOpen={isUnfriendModalOpen}
        onClose={() => setIsUnfriendModalOpen(false)}
        labelledBy="unfriend-dialog-title"
        maxWidthClass="max-w-sm"
      >
        <div className="bg-zinc-900 border border-zinc-800/90 rounded-2xl p-5 shadow-2xl space-y-4">
          <div className="flex items-start justify-between gap-3">
            <h1 id="unfriend-dialog-title" className="text-sm font-semibold text-zinc-100">
              Remove Friend
            </h1>
            <button
              type="button"
              onClick={() => setIsUnfriendModalOpen(false)}
              className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              aria-label="Close confirmation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Remove <span className="text-zinc-200 font-medium">{selectedUser?.fullName}</span> from your friends? Existing message history stays readable, and you can reconnect anytime to resume messaging.
          </p>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              autoFocus
              onClick={() => setIsUnfriendModalOpen(false)}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={handleConfirmUnfriend}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white transition-colors disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
            >
              {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Remove Friend</span>
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};

export default ChatHeader;
