import React, { useCallback, useEffect, useRef } from "react";
import { useChatStore } from "../store/useChatStore.js";
import { useAuthStore } from "../store/useAuthStore.js";
import { useAiStore } from "../store/useAiStore.js";
import { useFriendStore } from "../store/useFriendStore.js";
import ChatHeader from "./ChatHeader.jsx";
import MessageInput from "./MessageInput.jsx";
import MessageBubble from "./MessageBubble.jsx";
import { MessageSkeleton } from "./SkeletonLoader.jsx";
import { formatDate } from "../lib/utils.js";
import {
  coordinateInitialPositionAndVisibility,
  createSeenVisibilityController,
} from "../lib/seenVisibilityController.js";
import { MessageSquareDashed, Sparkles } from "lucide-react";

const ChatContainer = () => {
  const {
    messages,
    getMessages,
    isMessagesLoading,
    selectedUser,
    typingUsers,
  } = useChatStore();

  const {
    aiMessages,
    isAiLoading,
    isAiHistoryLoading,
    fetchAiHistory,
    sendAiMessage,
  } = useAiStore();

  const { authUser } = useAuthStore();
  const { friends } = useFriendStore();
  const messageEndRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const visibilityControllerRef = useRef(null);
  const initialPositionedConversationRef = useRef(null);

  const isAi = selectedUser?.isAi;
  const isFriend = !isAi && Boolean(selectedUser?._id && friends.some((f) => f._id === selectedUser._id));
  const activeMessages = isAi ? aiMessages : messages;
  const isLoading = isAi ? isAiHistoryLoading : isMessagesLoading;
  const isRecipientTyping =
    !isAi && isFriend && Boolean(selectedUser?._id && typingUsers[selectedUser._id] === true);

  const registerMessageVisibility = useCallback((messageId, element) => {
    visibilityControllerRef.current?.registerElement(messageId, element);
  }, []);

  useEffect(() => {
    const controller = createSeenVisibilityController({
      getContext: () => ({
        authUserId: useAuthStore.getState().authUser?._id || null,
        selectedUser: useChatStore.getState().selectedUser,
        messages: useChatStore.getState().messages,
      }),
      onMarkSeen: (messageIds) =>
        useChatStore.getState().markMessagesSeen(messageIds),
      subscribeToSeenConfirmations: (listener) =>
        useChatStore.getState().subscribeToSeenConfirmations(listener),
      subscribeToReconnect: (onReconnect) => {
        let activeSocket = useAuthStore.getState().socket;
        const attach = (sock) => {
          if (sock && typeof sock.on === "function") {
            sock.on("connect", onReconnect);
          }
        };
        const detach = (sock) => {
          if (sock && typeof sock.off === "function") {
            sock.off("connect", onReconnect);
          }
        };

        attach(activeSocket);

        const unsubStore = useAuthStore.subscribe((state) => {
          const nextSocket = state?.socket || null;
          if (nextSocket !== activeSocket) {
            detach(activeSocket);
            activeSocket = nextSocket;
            attach(activeSocket);
          }
        });

        return () => {
          unsubStore();
          detach(activeSocket);
        };
      },
      isSocketConnected: () => {
        const socket = useAuthStore.getState().socket;
        return Boolean(socket && socket.connected !== false);
      },
    });

    visibilityControllerRef.current = controller;

    return () => {
      controller.destroy();
      if (visibilityControllerRef.current === controller) {
        visibilityControllerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const controller = visibilityControllerRef.current;
    if (!controller) return;

    if (isLoading || !selectedUser?._id) {
      initialPositionedConversationRef.current = null;
      controller.setConversation(null, null, { isAi: true });
      return;
    }

    if (isAi) {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      }
      initialPositionedConversationRef.current = selectedUser._id;
      controller.setConversation(null, null, { isAi: true });
      return;
    }

    const cleanup = coordinateInitialPositionAndVisibility({
      container: scrollContainerRef.current,
      conversationId: selectedUser._id,
      isAi: false,
      controller,
      onPositioned: (convId) => {
        initialPositionedConversationRef.current = convId;
      },
    });

    return () => {
      cleanup();
      if (initialPositionedConversationRef.current === selectedUser._id) {
        initialPositionedConversationRef.current = null;
      }
    };
  }, [selectedUser?._id, isAi, isLoading]);

  useEffect(() => {
    if (selectedUser?.isAi) {
      fetchAiHistory();
    } else if (selectedUser?._id) {
      getMessages(selectedUser._id);
    }
  }, [
    selectedUser?._id,
    selectedUser?.isAi,
    getMessages,
    fetchAiHistory,
  ]);

  useEffect(() => {
    if (isLoading || !selectedUser?._id) return;
    if (initialPositionedConversationRef.current !== selectedUser._id) {
      return;
    }
    if (messageEndRef.current && activeMessages) {
      messageEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeMessages, isAiLoading, isRecipientTyping, isLoading, selectedUser?._id]);

  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-auto bg-zinc-950/20">
        <ChatHeader />
        <MessageSkeleton />
        <MessageInput />
      </div>
    );
  }

  // Group messages by date
  let lastDate = null;

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-zinc-950/20">
      <ChatHeader />

      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto p-4 space-y-2 scrollbar-thin scrollbar-thumb-zinc-800"
      >
        {activeMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-8 text-zinc-500">
            <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center mb-3">
              <MessageSquareDashed className="w-6 h-6 text-zinc-400" />
            </div>
            <p className="text-sm font-medium text-zinc-300">
              No messages yet
            </p>
            <p className="text-xs text-zinc-500 mt-1 max-w-xs">
              {isAi
                ? "Send a message to start the conversation."
                : isFriend
                ? `Say hello to ${selectedUser.fullName} to start this conversation!`
                : "Connect as friends to start messaging."}
            </p>
          </div>
        ) : (
          activeMessages.map((message, idx) => {
            const isOwn = isAi
              ? message.role === "user"
              : message.senderId === authUser._id;
            const messageDate = formatDate(message.createdAt);
            const showDateHeader = messageDate !== lastDate;
            if (showDateHeader) {
              lastDate = messageDate;
            }

            return (
              <React.Fragment key={message._id || idx}>
                {showDateHeader && (
                  <div className="flex justify-center my-4">
                    <span className="px-3 py-1 rounded-full bg-zinc-900/80 border border-zinc-800 text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
                      {messageDate}
                    </span>
                  </div>
                )}
                <MessageBubble
                  message={message}
                  isOwn={isOwn}
                  selectedUser={selectedUser}
                  onRegisterVisibility={
                    !isAi && !isOwn ? registerMessageVisibility : undefined
                  }
                />
              </React.Fragment>
            );
          })
        )}

        {/* Tuesday loading / typing indicator */}
        {isAi && isAiLoading && (
          <div className="flex items-center gap-2.5 mb-3">
            <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-violet-600 via-indigo-600 to-fuchsia-500 flex items-center justify-center shadow-sm shrink-0">
              <Sparkles className="w-3.5 h-3.5 text-white" />
            </div>
            <div className="px-4 py-2.5 rounded-2xl bg-zinc-800/80 border border-violet-500/20 text-xs text-zinc-400 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" />
              <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce [animation-delay:0.2s]" />
              <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce [animation-delay:0.4s]" />
              <span className="ml-1 text-zinc-400 text-xs">
                Tuesday is typing...
              </span>
            </div>
          </div>
        )}

        {/* User typing indicator */}
        {isRecipientTyping && (
          <div className="flex items-center gap-2.5 mb-3">
            <div className="shrink-0">
              {selectedUser.profilePic ? (
                <img
                  src={selectedUser.profilePic}
                  alt={selectedUser.fullName}
                  className="w-7 h-7 rounded-full object-cover border border-zinc-800"
                />
              ) : (
                <div className="w-7 h-7 rounded-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/20 flex items-center justify-center font-bold text-xs">
                  {selectedUser.fullName?.charAt(0)?.toUpperCase() || "U"}
                </div>
              )}
            </div>
            <div className="px-4 py-2.5 rounded-2xl bg-zinc-800/80 border border-zinc-700/40 text-xs text-zinc-400 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" />
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:0.2s]" />
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:0.4s]" />
            </div>
          </div>
        )}

        <div ref={messageEndRef} />
      </div>

      <MessageInput />
    </div>
  );
};

export default ChatContainer;
