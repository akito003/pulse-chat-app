import { create } from "zustand";
import toast from "react-hot-toast";
import { axiosInstance } from "../lib/axios.js";
import { useAuthStore } from "./useAuthStore.js";

/**
 * Sorts a list of conversation users by latest message activity descending,
 * placing inactive conversations (no lastMessage) at the end sorted by name.
 */
export function sortUsersByActivity(userList = []) {
  return [...userList].sort((a, b) => {
    const timeA = a.lastMessage?.createdAt
      ? new Date(a.lastMessage.createdAt).getTime()
      : 0;
    const timeB = b.lastMessage?.createdAt
      ? new Date(b.lastMessage.createdAt).getTime()
      : 0;

    if (timeA > 0 && timeB > 0) {
      return timeB - timeA;
    }
    if (timeA > 0) return -1;
    if (timeB > 0) return 1;
    return (a.fullName || "").localeCompare(b.fullName || "");
  });
}

const TYPING_SAFETY_TIMEOUT_MS = 3500;
const MAX_SEEN_BATCH_SIZE = 100;
const MAX_PENDING_RECEIPTS = 200;
const TUESDAY_AI_ID = "tuesday-ai-companion";
const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const UNREAD_SYNC_CHANNEL_NAME = "pulse-unread-sync";
const UNREAD_SYNC_TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const typingTimeouts = new Map();
const pendingReceipts = new Map();
const seenConfirmationListeners = new Set();
const unreadMessageIdsByPeer = new Map(); // Map<peerId, Set<messageId>>
let acknowledgedDeliveredIds = new Set();
let lastAckUserId = null;
let lastAckSocket = null;
let lastReceiptUserId = null;
let latestMessagesRequestSeq = 0;
let activeConnectSocket = null;
let activeConnectHandler = null;
let authStoreUnsubscribe = null;
let unreadSyncChannel = null;
let unreadSyncMessageHandler = null;

function isValidObjectId(id) {
  return typeof id === "string" && OBJECT_ID_REGEX.test(id);
}

function isTuesdayAiPeer(userOrId) {
  if (!userOrId) return false;
  if (typeof userOrId === "string") {
    return userOrId === TUESDAY_AI_ID;
  }
  return userOrId._id === TUESDAY_AI_ID || userOrId.isAi === true;
}

function handleUnreadSyncEvent(event) {
  const data = event?.data;
  if (!data || data.type !== "conversation:cleared") return;
  if (data.tabId && data.tabId === UNREAD_SYNC_TAB_ID) return;

  const currentAuthUserId = useAuthStore.getState().authUser?._id || null;
  if (!currentAuthUserId || data.authUserId !== currentAuthUserId) return;

  const peerId = data.peerId;
  if (!peerId || isTuesdayAiPeer(peerId)) return;

  unreadMessageIdsByPeer.delete(peerId);
  const currentUnreadCounts = useChatStore.getState().unreadCounts || {};
  if ((currentUnreadCounts[peerId] || 0) !== 0) {
    useChatStore.setState({
      unreadCounts: { ...currentUnreadCounts, [peerId]: 0 },
    });
  }
}

function ensureUnreadSyncChannel() {
  if (unreadSyncChannel) return unreadSyncChannel;
  const ChannelClass =
    typeof globalThis !== "undefined" ? globalThis.BroadcastChannel : undefined;
  if (typeof ChannelClass !== "function") return null;

  try {
    const channel = new ChannelClass(UNREAD_SYNC_CHANNEL_NAME);
    const handler = (event) => {
      handleUnreadSyncEvent(event);
    };
    if (typeof channel.addEventListener === "function") {
      channel.addEventListener("message", handler);
    } else {
      channel.onmessage = handler;
    }
    if (typeof channel.unref === "function") {
      channel.unref();
    }
    unreadSyncChannel = channel;
    unreadSyncMessageHandler = handler;
    return unreadSyncChannel;
  } catch {
    return null;
  }
}

function closeUnreadSyncChannel() {
  const channel = unreadSyncChannel;
  const handler = unreadSyncMessageHandler;
  unreadSyncChannel = null;
  unreadSyncMessageHandler = null;
  if (!channel) return;

  try {
    if (handler && typeof channel.removeEventListener === "function") {
      channel.removeEventListener("message", handler);
    } else if ("onmessage" in channel) {
      channel.onmessage = null;
    }
  } catch {
    // Ignore listener cleanup errors
  }

  try {
    if (typeof channel.close === "function") {
      channel.close();
    }
  } catch {
    // Ignore channel close errors
  }
}

function broadcastConversationCleared(peerId) {
  if (!peerId || isTuesdayAiPeer(peerId)) return;
  const authUserId = useAuthStore.getState().authUser?._id || null;
  if (!authUserId) return;

  const payload = {
    type: "conversation:cleared",
    authUserId,
    peerId,
    tabId: UNREAD_SYNC_TAB_ID,
  };

  if (unreadSyncChannel) {
    try {
      unreadSyncChannel.postMessage(payload);
    } catch {
      // Ignore BroadcastChannel post errors
    }
    return;
  }

  const ChannelClass =
    typeof globalThis !== "undefined" ? globalThis.BroadcastChannel : undefined;
  if (typeof ChannelClass !== "function") return;

  let tempChannel = null;
  try {
    tempChannel = new ChannelClass(UNREAD_SYNC_CHANNEL_NAME);
    tempChannel.postMessage(payload);
  } catch {
    // Ignore BroadcastChannel errors when unavailable
  } finally {
    try {
      if (tempChannel && typeof tempChannel.close === "function") {
        tempChannel.close();
      }
    } catch {
      // Ignore channel close errors
    }
  }
}

function mergeTimestamp(existingValue, incomingValue) {
  if (!incomingValue) return existingValue ?? null;
  const incomingMs = new Date(incomingValue).getTime();
  if (Number.isNaN(incomingMs)) return existingValue ?? null;
  if (!existingValue) return incomingValue;
  const existingMs = new Date(existingValue).getTime();
  if (Number.isNaN(existingMs)) return incomingValue;
  return incomingMs > existingMs ? incomingValue : existingValue;
}

function syncReceiptUserContext(userId) {
  const normalizedId = userId || null;
  if (!normalizedId || lastReceiptUserId !== normalizedId) {
    pendingReceipts.clear();
    unreadMessageIdsByPeer.clear();
    lastReceiptUserId = normalizedId;
  }
}

function ensureAuthSubscription() {
  if (authStoreUnsubscribe) return;
  if (typeof useAuthStore?.subscribe !== "function") return;

  lastReceiptUserId = useAuthStore.getState()?.authUser?._id || null;
  authStoreUnsubscribe = useAuthStore.subscribe((state) => {
    const uid = state?.authUser?._id || null;
    const prevUserId = lastReceiptUserId;
    syncReceiptUserContext(uid);
    if (!uid || (prevUserId && uid !== prevUserId)) {
      acknowledgedDeliveredIds = new Set();
      lastAckUserId = null;
      lastAckSocket = null;
      latestMessagesRequestSeq++;
      unreadMessageIdsByPeer.clear();
    }
    if (!uid) {
      closeUnreadSyncChannel();
    }
  });
}

function upsertPendingReceipt(messageId, update) {
  if (!isValidObjectId(messageId) || !update) return;
  const existing = pendingReceipts.get(messageId) || {
    deliveredAt: null,
    seenAt: null,
  };
  const nextDeliveredAt = mergeTimestamp(existing.deliveredAt, update.deliveredAt);
  const nextSeenAt = mergeTimestamp(existing.seenAt, update.seenAt);

  if (pendingReceipts.has(messageId)) {
    pendingReceipts.delete(messageId);
  } else if (pendingReceipts.size >= MAX_PENDING_RECEIPTS) {
    const oldestKey = pendingReceipts.keys().next().value;
    if (oldestKey !== undefined) {
      pendingReceipts.delete(oldestKey);
    }
  }

  pendingReceipts.set(messageId, {
    deliveredAt: nextDeliveredAt,
    seenAt: nextSeenAt,
  });
}

function applyPendingReceipt(msg) {
  if (!msg || !msg._id) return msg;
  const pending = pendingReceipts.get(msg._id);
  if (!pending) return msg;

  pendingReceipts.delete(msg._id);
  const nextDeliveredAt = mergeTimestamp(msg.deliveredAt, pending.deliveredAt);
  const nextSeenAt = mergeTimestamp(msg.seenAt, pending.seenAt);
  if (nextDeliveredAt === msg.deliveredAt && nextSeenAt === msg.seenAt) {
    return msg;
  }

  return {
    ...msg,
    deliveredAt: nextDeliveredAt,
    seenAt: nextSeenAt,
  };
}

function syncAckTrackingContext(userId, socket) {
  if (lastAckUserId !== userId || lastAckSocket !== socket) {
    acknowledgedDeliveredIds = new Set();
    lastAckUserId = userId || null;
    lastAckSocket = socket || null;
  }
}

function isEligibleIncomingMessage(msg, authUserId) {
  if (!msg || !authUserId) return false;
  if (!isValidObjectId(msg._id)) return false;
  if (msg.receiptsTracked !== true) return false;
  if (msg.isAi || msg.senderId === TUESDAY_AI_ID || msg.receiverId === TUESDAY_AI_ID) {
    return false;
  }
  return msg.receiverId === authUserId && msg.senderId !== authUserId;
}

function emitDeliveryAcks(candidateMessages = []) {
  const { authUser, socket } = useAuthStore.getState();
  if (!authUser?._id || !socket || socket.connected === false) return;

  syncAckTrackingContext(authUser._id, socket);

  for (const msg of candidateMessages) {
    if (!isEligibleIncomingMessage(msg, authUser._id)) continue;
    if (msg.deliveredAt) continue;
    if (acknowledgedDeliveredIds.has(msg._id)) continue;

    acknowledgedDeliveredIds.add(msg._id);
    socket.emit("message:delivered", { messageId: msg._id });
  }
}

export const useChatStore = create((set, get) => ({
  messages: [],
  users: [],
  selectedUser: null,
  isUsersLoading: false,
  isMessagesLoading: false,
  unreadCounts: {}, // Map: userId -> unread count
  processedMessageIds: new Set(),
  typingUsers: {}, // Map: senderId -> true

  getUsers: async () => {
    set({ isUsersLoading: true });
    try {
      const res = await axiosInstance.get("/messages/users");
      const sorted = sortUsersByActivity(res.data);
      set({ users: sorted });
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to load users");
    } finally {
      set({ isUsersLoading: false });
    }
  },

  getMessages: async (userId) => {
    ensureAuthSubscription();
    const requestSeq = ++latestMessagesRequestSeq;
    const requestAuthUserId = useAuthStore.getState().authUser?._id || null;
    syncReceiptUserContext(requestAuthUserId);

    set({ isMessagesLoading: true });
    try {
      const res = await axiosInstance.get(`/messages/${userId}`);
      const loadedMessages = Array.isArray(res.data) ? res.data : [];

      const currentAuthUserId = useAuthStore.getState().authUser?._id || null;
      if (!currentAuthUserId || currentAuthUserId !== requestAuthUserId) {
        return;
      }

      const mergedMessages = loadedMessages.map(applyPendingReceipt);

      // Acknowledge undelivered incoming messages for the still-authenticated recipient
      emitDeliveryAcks(mergedMessages);

      // Guard against stale REST response arriving after conversation switch or clear
      const currentSelected = get().selectedUser;
      if (
        requestSeq !== latestMessagesRequestSeq ||
        (currentSelected && currentSelected._id !== userId)
      ) {
        return;
      }

      // Clear unread count for the active conversation
      if (!isTuesdayAiPeer(userId)) {
        unreadMessageIdsByPeer.delete(userId);
        const unreadCounts = { ...get().unreadCounts, [userId]: 0 };
        set({ messages: mergedMessages, unreadCounts });
        broadcastConversationCleared(userId);
      } else {
        set({ messages: mergedMessages });
      }
    } catch (error) {
      const currentAuthUserId = useAuthStore.getState().authUser?._id || null;
      const currentSelected = get().selectedUser;
      if (
        requestSeq === latestMessagesRequestSeq &&
        currentAuthUserId &&
        currentAuthUserId === requestAuthUserId &&
        (!currentSelected || currentSelected._id === userId)
      ) {
        set({ messages: [] });
        toast.error(error.response?.data?.message || "Failed to load messages");
      }
    } finally {
      if (requestSeq === latestMessagesRequestSeq) {
        set({ isMessagesLoading: false });
      }
    }
  },

  setSelectedUser: (selectedUser) => {
    ensureAuthSubscription();
    latestMessagesRequestSeq++;
    if (selectedUser?._id && !isTuesdayAiPeer(selectedUser)) {
      unreadMessageIdsByPeer.delete(selectedUser._id);
      const unreadCounts = { ...get().unreadCounts, [selectedUser._id]: 0 };
      set({ selectedUser, unreadCounts });
      broadcastConversationCleared(selectedUser._id);
    } else {
      set({ selectedUser });
    }
  },

  sendMessage: async (messageData) => {
    ensureAuthSubscription();
    const { selectedUser, messages, users, processedMessageIds } = get();
    if (!selectedUser) {
      const errorMsg = "No conversation selected";
      toast.error(errorMsg);
      throw new Error(errorMsg);
    }

    const socket = useAuthStore.getState().socket;
    const socketId = socket?.id;

    try {
      const res = await axiosInstance.post(
        `/messages/send/${selectedUser._id}`,
        messageData,
        {
          headers: socketId ? { "x-socket-id": socketId } : {},
        }
      );

      const savedMessage = applyPendingReceipt(res.data);

      // Mark message ID as processed to guard against socket loopback
      const updatedProcessedIds = new Set(processedMessageIds);
      if (savedMessage?._id) {
        updatedProcessedIds.add(savedMessage._id);
      }

      // Update conversation's lastMessage and re-sort conversations reactively
      let foundInUsers = false;
      const updatedUsers = users.map((u) => {
        if (u._id === selectedUser._id) {
          foundInUsers = true;
          return { ...u, lastMessage: savedMessage };
        }
        return u;
      });
      if (!foundInUsers) {
        updatedUsers.unshift({
          _id: selectedUser._id,
          fullName: selectedUser.fullName,
          profilePic: selectedUser.profilePic || "",
          lastMessage: savedMessage,
        });
      }

      const sortedUsers = sortUsersByActivity(updatedUsers);

      const alreadyInMessages = savedMessage?._id
        ? messages.some((m) => m._id === savedMessage._id)
        : false;

      set({
        messages: alreadyInMessages ? messages : [...messages, savedMessage],
        users: sortedUsers,
        processedMessageIds: updatedProcessedIds,
      });

      return savedMessage;
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to send message");
      throw error;
    }
  },

  handleIncomingMessage: (newMessage) => {
    ensureAuthSubscription();
    if (!newMessage || !newMessage._id) return;

    const { processedMessageIds, selectedUser, users, messages, unreadCounts } = get();
    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser) return;

    syncReceiptUserContext(currentAuthUser._id);

    // 1. Duplicate event protection
    if (processedMessageIds.has(newMessage._id)) {
      return;
    }
    const updatedProcessedIds = new Set(processedMessageIds);
    updatedProcessedIds.add(newMessage._id);

    const hydratedMessage = applyPendingReceipt(newMessage);

    const isOwnMessage = hydratedMessage.senderId === currentAuthUser._id;
    const otherUserId = isOwnMessage ? hydratedMessage.receiverId : hydratedMessage.senderId;
    const isAiConversation =
      hydratedMessage.isAi === true ||
      isTuesdayAiPeer(hydratedMessage.senderId) ||
      isTuesdayAiPeer(hydratedMessage.receiverId) ||
      isTuesdayAiPeer(otherUserId);
    const isCurrentlyOpen = selectedUser && selectedUser._id === otherUserId;

    // 2. Active conversation transcript update
    let updatedMessages = messages;
    if (isCurrentlyOpen) {
      const exists = messages.some((m) => m._id === hydratedMessage._id);
      if (!exists) {
        updatedMessages = [...messages, hydratedMessage];
      }
    }

    // 3. Unread count tracking
    const newUnreadCounts = { ...unreadCounts };
    if (isAiConversation) {
      // Never track unread counts for Tuesday AI
    } else if (isCurrentlyOpen) {
      unreadMessageIdsByPeer.delete(otherUserId);
      newUnreadCounts[otherUserId] = 0;
    } else if (!isOwnMessage && !hydratedMessage.seenAt && otherUserId) {
      let peerUnreadIds = unreadMessageIdsByPeer.get(otherUserId);
      if (!peerUnreadIds) {
        peerUnreadIds = new Set();
        unreadMessageIdsByPeer.set(otherUserId, peerUnreadIds);
      }
      if (!peerUnreadIds.has(hydratedMessage._id)) {
        peerUnreadIds.add(hydratedMessage._id);
        newUnreadCounts[otherUserId] = (newUnreadCounts[otherUserId] || 0) + 1;
      }
    }

    // 4. Update conversation list & re-sort
    let userFound = false;
    const updatedUsers = users.map((u) => {
      if (u._id === otherUserId) {
        userFound = true;
        return {
          ...u,
          lastMessage: hydratedMessage,
        };
      }
      return u;
    });

    if (!userFound) {
      get().getUsers();
    }

    const sortedUsers = sortUsersByActivity(updatedUsers);

    const alreadyInMessages =
      isCurrentlyOpen && messages.some((m) => m._id === hydratedMessage._id);

    set({
      messages: alreadyInMessages ? messages : updatedMessages,
      users: sortedUsers,
      unreadCounts: newUnreadCounts,
      processedMessageIds: updatedProcessedIds,
    });

    if (!isOwnMessage && hydratedMessage.senderId) {
      get().clearTypingForUser(hydratedMessage.senderId);
    }

    emitDeliveryAcks([hydratedMessage]);
  },

  handleReceiptUpdates: (payload, sourceSocket = null) => {
    ensureAuthSubscription();
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;
    const currentAuthUserId = useAuthStore.getState().authUser?._id || null;
    syncReceiptUserContext(currentAuthUserId);
    if (!currentAuthUserId) return;

    if (!payload || !Array.isArray(payload.updates) || payload.updates.length === 0) {
      return;
    }

    const updateMap = new Map();
    const confirmedSeenIds = [];
    for (const update of payload.updates) {
      if (update && isValidObjectId(update.messageId)) {
        const existing = updateMap.get(update.messageId);
        const mergedSeenAt = mergeTimestamp(existing?.seenAt ?? null, update.seenAt);
        if (mergedSeenAt) {
          confirmedSeenIds.push(update.messageId);
        }
        if (existing) {
          updateMap.set(update.messageId, {
            messageId: update.messageId,
            deliveredAt: mergeTimestamp(existing.deliveredAt, update.deliveredAt),
            seenAt: mergedSeenAt,
          });
        } else {
          updateMap.set(update.messageId, update);
        }
      }
    }
    if (updateMap.size === 0) return;

    const { messages, users } = get();
    const matchedInMessages = new Set();
    let messagesChanged = false;
    const nextMessages = messages.map((msg) => {
      const update = updateMap.get(msg._id);
      if (!update) return msg;

      matchedInMessages.add(msg._id);
      const nextDeliveredAt = mergeTimestamp(msg.deliveredAt, update.deliveredAt);
      const nextSeenAt = mergeTimestamp(msg.seenAt, update.seenAt);
      if (nextDeliveredAt === msg.deliveredAt && nextSeenAt === msg.seenAt) {
        return msg;
      }

      messagesChanged = true;
      return {
        ...msg,
        deliveredAt: nextDeliveredAt,
        seenAt: nextSeenAt,
      };
    });

    // Preserve updates for messages not currently loaded in `messages`
    for (const [messageId, update] of updateMap.entries()) {
      if (!matchedInMessages.has(messageId)) {
        upsertPendingReceipt(messageId, update);
      }
    }

    let usersChanged = false;
    const nextUsers = users.map((u) => {
      const lastMsg = u.lastMessage;
      if (!lastMsg?._id) return u;
      const update = updateMap.get(lastMsg._id);
      if (!update) return u;

      const nextDeliveredAt = mergeTimestamp(lastMsg.deliveredAt, update.deliveredAt);
      const nextSeenAt = mergeTimestamp(lastMsg.seenAt, update.seenAt);
      if (nextDeliveredAt === lastMsg.deliveredAt && nextSeenAt === lastMsg.seenAt) {
        return u;
      }

      usersChanged = true;
      return {
        ...u,
        lastMessage: {
          ...lastMsg,
          deliveredAt: nextDeliveredAt,
          seenAt: nextSeenAt,
        },
      };
    });

    let unreadChanged = false;
    let nextUnreadCounts = get().unreadCounts;
    if (confirmedSeenIds.length > 0 && unreadMessageIdsByPeer.size > 0) {
      const seenIdSet = new Set(confirmedSeenIds);
      for (const [peerId, peerMessageIds] of unreadMessageIdsByPeer.entries()) {
        let peerUpdated = false;
        for (const seenId of seenIdSet) {
          if (peerMessageIds.delete(seenId)) {
            peerUpdated = true;
          }
        }
        if (peerUpdated) {
          if (!unreadChanged) {
            nextUnreadCounts = { ...nextUnreadCounts };
            unreadChanged = true;
          }
          if (peerMessageIds.size === 0) {
            unreadMessageIdsByPeer.delete(peerId);
            nextUnreadCounts[peerId] = 0;
          } else {
            nextUnreadCounts[peerId] = peerMessageIds.size;
          }
        }
      }
    }

    if (messagesChanged || usersChanged || unreadChanged) {
      set({
        ...(messagesChanged ? { messages: nextMessages } : {}),
        ...(usersChanged ? { users: nextUsers } : {}),
        ...(unreadChanged ? { unreadCounts: nextUnreadCounts } : {}),
      });
    }

    if (confirmedSeenIds.length > 0 && seenConfirmationListeners.size > 0) {
      const uniqueConfirmedIds = Array.from(new Set(confirmedSeenIds));
      for (const listener of seenConfirmationListeners) {
        listener(uniqueConfirmedIds);
      }
    }
  },

  subscribeToSeenConfirmations: (listener) => {
    if (typeof listener !== "function") return () => {};
    seenConfirmationListeners.add(listener);
    return () => {
      seenConfirmationListeners.delete(listener);
    };
  },

  markMessagesSeen: (messageIds = []) => {
    ensureAuthSubscription();
    if (!Array.isArray(messageIds) || messageIds.length === 0) return [];

    const { authUser, socket } = useAuthStore.getState();
    if (!authUser?._id || !socket || socket.connected === false) return [];

    const { selectedUser, messages } = get();
    if (selectedUser?._id === TUESDAY_AI_ID || selectedUser?.isAi) return [];

    const messageById = new Map();
    for (const msg of messages) {
      if (msg?._id) {
        messageById.set(msg._id, msg);
      }
    }

    const eligibleIds = [];
    const seenSet = new Set();

    for (const id of messageIds) {
      if (!isValidObjectId(id) || id === TUESDAY_AI_ID || seenSet.has(id)) {
        continue;
      }
      const msg = messageById.get(id);
      if (!isEligibleIncomingMessage(msg, authUser._id)) continue;
      if (msg.seenAt) continue;

      seenSet.add(id);
      eligibleIds.push(id);
    }

    for (let i = 0; i < eligibleIds.length; i += MAX_SEEN_BATCH_SIZE) {
      const chunk = eligibleIds.slice(i, i + MAX_SEEN_BATCH_SIZE);
      socket.emit("message:seen_bulk", { messageIds: chunk });
    }

    return eligibleIds;
  },

  clearTypingForUser: (senderId) => {
    if (!senderId) return;
    const existingTimer = typingTimeouts.get(senderId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      typingTimeouts.delete(senderId);
    }
    const { typingUsers } = get();
    if (typingUsers[senderId]) {
      const nextTypingUsers = { ...typingUsers };
      delete nextTypingUsers[senderId];
      set({ typingUsers: nextTypingUsers });
    }
  },

  clearTypingState: () => {
    for (const timer of typingTimeouts.values()) {
      clearTimeout(timer);
    }
    typingTimeouts.clear();
    set({ typingUsers: {} });
  },

  handleTypingStart: (senderId, sourceSocket = null) => {
    if (!senderId) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const existingTimer = typingTimeouts.get(senderId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      typingTimeouts.delete(senderId);
      const { typingUsers } = get();
      if (typingUsers[senderId]) {
        const nextTypingUsers = { ...typingUsers };
        delete nextTypingUsers[senderId];
        set({ typingUsers: nextTypingUsers });
      }
    }, TYPING_SAFETY_TIMEOUT_MS);

    typingTimeouts.set(senderId, timer);

    const { typingUsers } = get();
    if (!typingUsers[senderId]) {
      set({ typingUsers: { ...typingUsers, [senderId]: true } });
    }
  },

  handleTypingStop: (senderId, sourceSocket = null) => {
    if (!senderId) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;
    get().clearTypingForUser(senderId);
  },

  subscribeToMessages: () => {
    ensureAuthSubscription();
    ensureUnreadSyncChannel();
    const socket = useAuthStore.getState().socket;
    if (!socket) return;

    // Clean up any existing handlers first to prevent duplicate registrations
    socket.off("newMessage");
    socket.off("typing:start");
    socket.off("typing:stop");
    socket.off("message:status_update");

    if (activeConnectSocket && activeConnectHandler) {
      activeConnectSocket.off("connect", activeConnectHandler);
      activeConnectSocket = null;
      activeConnectHandler = null;
    }

    activeConnectHandler = () => {
      if (useAuthStore.getState().socket !== socket) return;
      acknowledgedDeliveredIds = new Set();
    };
    activeConnectSocket = socket;
    socket.on("connect", activeConnectHandler);

    socket.on("newMessage", (newMessage) => {
      if (useAuthStore.getState().socket !== socket) return;
      get().handleIncomingMessage(newMessage);
    });

    socket.on("typing:start", (payload) => {
      get().handleTypingStart(payload?.senderId, socket);
    });

    socket.on("typing:stop", (payload) => {
      get().handleTypingStop(payload?.senderId, socket);
    });

    socket.on("message:status_update", (payload) => {
      get().handleReceiptUpdates(payload, socket);
    });
  },

  unsubscribeFromMessages: () => {
    closeUnreadSyncChannel();
    const socket = useAuthStore.getState().socket;
    if (socket) {
      socket.off("newMessage");
      socket.off("typing:start");
      socket.off("typing:stop");
      socket.off("message:status_update");
    }
    if (activeConnectSocket && activeConnectHandler) {
      activeConnectSocket.off("connect", activeConnectHandler);
      activeConnectSocket = null;
      activeConnectHandler = null;
    }
    get().clearTypingState();
  },

  searchUsers: async (query) => {
    if (!query || !query.trim()) return [];
    try {
      const res = await axiosInstance.get("/messages/search", {
        params: { query: query.trim() },
      });
      return res.data;
    } catch (error) {
      console.error("Error searching users:", error);
      toast.error(error.response?.data?.message || "Failed to search users");
      return [];
    }
  },

  startConversationWithUser: (user) => {
    if (!user || !user._id) return;
    get().setSelectedUser(user);
  },
}));
