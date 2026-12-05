import { Server } from "socket.io";
import http from "http";
import express from "express";
import cookie from "cookie";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { verifyToken } from "@clerk/express";
import { resolveOrCreateMongoUser } from "./clerkUser.js";
import { areUsersFriends, getAcceptedFriendIds } from "./friendship.js";
import Message from "../models/message.model.js";

dotenv.config();

const TYPING_INACTIVITY_EXPIRY_MS = 5000;
const MAX_SEEN_BATCH_SIZE = 100;
const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

export function isValidMessageId(messageId) {
  if (typeof messageId !== "string") return false;
  if (!OBJECT_ID_REGEX.test(messageId)) return false;
  return mongoose.Types.ObjectId.isValid(messageId);
}

export function isValidReceiverId(receiverId, senderId) {
  if (typeof receiverId !== "string") return false;
  if (!OBJECT_ID_REGEX.test(receiverId)) return false;
  if (!mongoose.Types.ObjectId.isValid(receiverId)) return false;
  if (senderId && receiverId === senderId.toString()) return false;
  return true;
}

/**
 * Creates a multi-tab-safe, friendship-verified, non-persistent typing session tracker.
 */
export function createTypingManager(
  ioServer,
  { expiryMs = TYPING_INACTIVITY_EXPIRY_MS, areFriends = areUsersFriends } = {}
) {
  // pairKey ("senderId:receiverId") -> Set<socketId>
  const typingPairSockets = new Map();
  // socketId -> Set<pairKey>
  const socketTypingPairs = new Map();
  // timerKey ("senderId:receiverId:socketId") -> Timeout
  const typingTimers = new Map();
  // timerKey -> monotonic integer to prevent async check races with stop/disconnect
  const socketPairGenerations = new Map();
  // pairKey -> monotonic integer bumped when pair is cleared (e.g. unfriend)
  const pairEpochs = new Map();

  function bumpSocketPairGeneration(timerKey) {
    const next = (socketPairGenerations.get(timerKey) || 0) + 1;
    socketPairGenerations.set(timerKey, next);
    return next;
  }

  function bumpPairEpoch(pairKey) {
    const next = (pairEpochs.get(pairKey) || 0) + 1;
    pairEpochs.set(pairKey, next);
    return next;
  }

  function clearTimer(timerKey) {
    const existing = typingTimers.get(timerKey);
    if (existing) {
      clearTimeout(existing);
      typingTimers.delete(timerKey);
    }
  }

  function stopTypingForSocket(socketId, senderId, receiverId) {
    const pairKey = `${senderId}:${receiverId}`;
    const timerKey = `${pairKey}:${socketId}`;
    bumpSocketPairGeneration(timerKey);
    clearTimer(timerKey);

    const sockets = typingPairSockets.get(pairKey);
    if (sockets) {
      sockets.delete(socketId);
      if (sockets.size === 0) {
        typingPairSockets.delete(pairKey);
        ioServer.to(receiverId).emit("typing:stop", { senderId });
      }
    }

    const pairs = socketTypingPairs.get(socketId);
    if (pairs) {
      pairs.delete(pairKey);
      if (pairs.size === 0) {
        socketTypingPairs.delete(socketId);
      }
    }
  }

  function startTypingForSocket(socketId, senderId, receiverId) {
    const pairKey = `${senderId}:${receiverId}`;
    const timerKey = `${pairKey}:${socketId}`;

    if (!typingPairSockets.has(pairKey)) {
      typingPairSockets.set(pairKey, new Set());
    }
    typingPairSockets.get(pairKey).add(socketId);

    if (!socketTypingPairs.has(socketId)) {
      socketTypingPairs.set(socketId, new Set());
    }
    socketTypingPairs.get(socketId).add(pairKey);

    clearTimer(timerKey);
    const timer = setTimeout(() => {
      stopTypingForSocket(socketId, senderId, receiverId);
    }, expiryMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    typingTimers.set(timerKey, timer);

    ioServer.to(receiverId).emit("typing:start", { senderId });
  }

  function clearTypingPair(userIdA, userIdB) {
    const a = userIdA?.toString?.();
    const b = userIdB?.toString?.();
    if (!a || !b) return;

    const directions = [
      { senderId: a, receiverId: b },
      { senderId: b, receiverId: a },
    ];

    for (const { senderId, receiverId } of directions) {
      const pairKey = `${senderId}:${receiverId}`;
      bumpPairEpoch(pairKey);

      const sockets = typingPairSockets.get(pairKey);
      if (!sockets || sockets.size === 0) continue;

      for (const socketId of Array.from(sockets)) {
        const timerKey = `${pairKey}:${socketId}`;
        bumpSocketPairGeneration(timerKey);
        clearTimer(timerKey);

        const pairs = socketTypingPairs.get(socketId);
        if (pairs) {
          pairs.delete(pairKey);
          if (pairs.size === 0) {
            socketTypingPairs.delete(socketId);
          }
        }
      }

      typingPairSockets.delete(pairKey);
      ioServer.to(receiverId).emit("typing:stop", { senderId });
    }
  }

  function attachSocketHandlers(socket) {
    const senderId = socket.userId;

    socket.on("typing:start", async (payload) => {
      if (!payload || typeof payload !== "object") return;
      const { receiverId } = payload;
      if (!isValidReceiverId(receiverId, senderId)) return;

      const pairKey = `${senderId}:${receiverId}`;
      const timerKey = `${pairKey}:${socket.id}`;
      const gen = bumpSocketPairGeneration(timerKey);
      const epoch = pairEpochs.get(pairKey) || 0;

      let allowed = false;
      try {
        allowed = Boolean(await areFriends(senderId, receiverId));
      } catch {
        allowed = false;
      }

      if (!allowed || !socket.connected) return;
      if (socketPairGenerations.get(timerKey) !== gen) return;
      if ((pairEpochs.get(pairKey) || 0) !== epoch) return;

      startTypingForSocket(socket.id, senderId, receiverId);
    });

    socket.on("typing:stop", async (payload) => {
      if (!payload || typeof payload !== "object") return;
      const { receiverId } = payload;
      if (!isValidReceiverId(receiverId, senderId)) return;

      const pairKey = `${senderId}:${receiverId}`;
      const timerKey = `${pairKey}:${socket.id}`;
      const gen = bumpSocketPairGeneration(timerKey);

      let allowed = false;
      try {
        allowed = Boolean(await areFriends(senderId, receiverId));
      } catch {
        allowed = false;
      }

      if (!allowed) return;
      if (socketPairGenerations.get(timerKey) !== gen) return;

      stopTypingForSocket(socket.id, senderId, receiverId);
    });
  }

  function cleanupSocket(socketId, senderId) {
    const pairs = socketTypingPairs.get(socketId);
    if (!pairs) return;
    for (const pairKey of Array.from(pairs)) {
      const [, receiverId] = pairKey.split(":");
      stopTypingForSocket(socketId, senderId, receiverId);
    }
  }

  return {
    attachSocketHandlers,
    cleanupSocket,
    clearTypingPair,
    _state: { typingPairSockets, socketTypingPairs, typingTimers },
  };
}

/**
 * Friend-scoped Socket.IO presence manager.
 * Ensures users only receive online status for accepted friends.
 */
export function createPresenceManager(
  ioServer,
  socketMap,
  { getAcceptedFriendIdsFn = getAcceptedFriendIds } = {}
) {
  async function emitPresenceToUser(targetUserId) {
    const uid = targetUserId?.toString?.();
    if (!uid || !socketMap.has(uid)) return [];
    const friendIds = await getAcceptedFriendIdsFn(uid);
    if (!socketMap.has(uid)) return [];
    const visibleOnline = Array.from(friendIds).filter((fid) => socketMap.has(fid));
    ioServer.to(uid).emit("getOnlineUsers", visibleOnline);
    return visibleOnline;
  }

  async function handleUserConnected(socket, isFirstConnection) {
    const uid = socket.userId;
    const friendIds = await getAcceptedFriendIdsFn(uid);
    const visibleToSelf = Array.from(friendIds).filter((fid) => socketMap.has(fid));

    if (socket.connected) {
      socket.emit("getOnlineUsers", visibleToSelf);
    }

    if (isFirstConnection && socketMap.has(uid)) {
      await Promise.all(
        Array.from(friendIds)
          .filter((fid) => socketMap.has(fid))
          .map((fid) => emitPresenceToUser(fid))
      );
    }
  }

  async function handleUserLastDisconnect(userId) {
    const uid = userId?.toString?.();
    if (!uid) return;
    const friendIds = await getAcceptedFriendIdsFn(uid);
    await Promise.all(
      Array.from(friendIds)
        .filter((fid) => socketMap.has(fid))
        .map((fid) => emitPresenceToUser(fid))
    );
  }

  async function syncPresenceForUsers(userIds = []) {
    const uniqueIds = Array.from(
      new Set(userIds.filter(Boolean).map((id) => id.toString()))
    );
    await Promise.all(
      uniqueIds
        .filter((uid) => socketMap.has(uid))
        .map((uid) => emitPresenceToUser(uid))
    );
  }

  return {
    emitPresenceToUser,
    handleUserConnected,
    handleUserLastDisconnect,
    syncPresenceForUsers,
  };
}

/**
 * Creates authenticated, atomic, idempotent read receipt socket handlers.
 * Derives recipient identity exclusively from socket.userId.
 */
export function createReadReceiptManager(
  ioServer,
  {
    MessageModel = Message,
    maxBatchSize = MAX_SEEN_BATCH_SIZE,
    now = () => new Date(),
  } = {}
) {
  async function handleDelivered(socket, payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return;
    }

    const { messageId } = payload;
    if (!isValidMessageId(messageId)) {
      return;
    }

    const recipientId = socket.userId?.toString?.();
    if (!isValidMessageId(recipientId)) {
      return;
    }

    try {
      const timestamp = new Date(now());
      const updated = await MessageModel.findOneAndUpdate(
        {
          _id: messageId,
          receiverId: recipientId,
          receiptsTracked: true,
          deliveredAt: null,
        },
        { $set: { deliveredAt: timestamp } },
        { new: true }
      );

      if (!updated) {
        return;
      }

      const senderId = updated.senderId?.toString?.();
      if (!senderId) {
        return;
      }

      ioServer.to(senderId).emit("message:status_update", {
        updates: [
          {
            messageId: updated._id.toString(),
            deliveredAt: updated.deliveredAt,
            seenAt: updated.seenAt ?? null,
          },
        ],
      });
    } catch (error) {
      console.error("Error in message:delivered handler:", error.message);
    }
  }

  async function handleSeenBulk(socket, payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return;
    }

    const { messageIds } = payload;
    if (
      !Array.isArray(messageIds) ||
      messageIds.length === 0 ||
      messageIds.length > maxBatchSize
    ) {
      return;
    }

    const recipientId = socket.userId?.toString?.();
    if (!isValidMessageId(recipientId)) {
      return;
    }

    const dedupedIds = Array.from(
      new Set(messageIds.filter((id) => isValidMessageId(id)))
    );
    if (dedupedIds.length === 0) {
      return;
    }

    try {
      const seenTimestamp = new Date(now());

      const results = await Promise.all(
        dedupedIds.map(async (messageId) => {
          // Case 1: Neither deliveredAt nor seenAt is set -> establish both atomically
          let updated = await MessageModel.findOneAndUpdate(
            {
              _id: messageId,
              receiverId: recipientId,
              receiptsTracked: true,
              deliveredAt: null,
              seenAt: null,
            },
            { $set: { deliveredAt: seenTimestamp, seenAt: seenTimestamp } },
            { new: true }
          );

          // Case 2: deliveredAt is already set -> set only seenAt, preserving deliveredAt
          if (!updated) {
            updated = await MessageModel.findOneAndUpdate(
              {
                _id: messageId,
                receiverId: recipientId,
                receiptsTracked: true,
                deliveredAt: { $ne: null },
                seenAt: null,
              },
              { $set: { seenAt: seenTimestamp } },
              { new: true }
            );
          }

          return updated;
        })
      );

      const updatesBySender = new Map();
      const recipientUpdates = [];
      for (const doc of results) {
        if (!doc) continue;
        const senderId = doc.senderId?.toString?.();
        if (!senderId) continue;

        const updatePayload = {
          messageId: doc._id.toString(),
          deliveredAt: doc.deliveredAt,
          seenAt: doc.seenAt,
        };

        if (!updatesBySender.has(senderId)) {
          updatesBySender.set(senderId, []);
        }
        updatesBySender.get(senderId).push(updatePayload);

        if (senderId !== recipientId) {
          recipientUpdates.push(updatePayload);
        }
      }

      for (const [senderId, updates] of updatesBySender.entries()) {
        ioServer.to(senderId).emit("message:status_update", { updates });
      }

      if (recipientUpdates.length > 0) {
        ioServer.to(recipientId).emit("message:status_update", {
          updates: recipientUpdates,
        });
      }
    } catch (error) {
      console.error("Error in message:seen_bulk handler:", error.message);
    }
  }

  function attachSocketHandlers(socket) {
    socket.on("message:delivered", (payload) => {
      handleDelivered(socket, payload);
    });

    socket.on("message:seen_bulk", (payload) => {
      handleSeenBulk(socket, payload);
    });
  }

  return {
    attachSocketHandlers,
    handleDelivered,
    handleSeenBulk,
  };
}

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: ["http://localhost:5173"],
    credentials: true,
  },
});

// Map<string, Set<string>>: userId -> Set of active socket IDs
const userSocketMap = new Map();
const typingManager = createTypingManager(io);
const presenceManager = createPresenceManager(io, userSocketMap);
const readReceiptManager = createReadReceiptManager(io);

/**
 * Socket.io Authentication Middleware
 * Authenticates every socket connection using a verified Clerk session token.
 * Reads token from:
 * 1. handshake.auth.token
 * 2. Authorization header in handshake headers
 * 3. Cookie '__session' in handshake headers
 * Rejects connection if unauthenticated, invalid, or expired.
 * Resolves Clerk identity to MongoDB user and stores MongoDB _id as socket.userId.
 * Never trusts untrusted client-supplied identity (e.g. query.userId).
 */
io.use(async (socket, next) => {
  try {
    let token = null;

    // 1. Extract from handshake.auth.token
    if (socket.handshake.auth && socket.handshake.auth.token) {
      token = socket.handshake.auth.token;
    }

    // 2. Extract from Authorization header
    if (!token && socket.handshake.headers.authorization) {
      const authHeader = socket.handshake.headers.authorization;
      if (authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7).trim();
      } else {
        token = authHeader.trim();
      }
    }

    // 3. Extract from Clerk session cookie '__session'
    if (!token && socket.handshake.headers.cookie) {
      const parsedCookies = cookie.parse(socket.handshake.headers.cookie);
      token = parsedCookies.__session;
    }

    if (!token) {
      return next(new Error("Authentication error: No token provided"));
    }

    let clerkUserId = null;

    // Verify token using Clerk
    try {
      const verified = await verifyToken(token, {
        secretKey: process.env.CLERK_SECRET_KEY,
        jwtKey: process.env.CLERK_JWT_KEY,
      });
      clerkUserId = verified?.sub || verified?.userId;
    } catch (err) {
      return next(new Error("Authentication error: Invalid or expired token"));
    }

    if (!clerkUserId) {
      return next(new Error("Authentication error: Invalid token payload"));
    }

    // Resolve Clerk user to existing/new MongoDB User
    const mongoUser = await resolveOrCreateMongoUser(clerkUserId);
    if (!mongoUser) {
      return next(new Error("Authentication error: User not found in database"));
    }

    // Bind verified MongoDB user ID and details to socket
    socket.userId = mongoUser._id.toString();
    socket.clerkUserId = clerkUserId;
    socket.user = mongoUser;

    next();
  } catch (error) {
    return next(new Error("Authentication error: " + (error.message || "Unauthorized")));
  }
});

/**
 * Returns true if the given user currently has at least one active socket connection.
 */
export function isUserOnline(userId) {
  if (!userId) return false;
  const sockets = userSocketMap.get(userId.toString());
  return Boolean(sockets && sockets.size > 0);
}

/**
 * Returns an array of all active socket IDs for a given user ID.
 */
export function getReceiverSocketIds(userId) {
  if (!userId) return [];
  const sockets = userSocketMap.get(userId.toString());
  return sockets ? Array.from(sockets) : [];
}

/**
 * Backward-compatible helper returning the primary socket ID for a given user ID.
 */
export function getReceiverSocketId(userId) {
  const ids = getReceiverSocketIds(userId);
  return ids[0];
}

/**
 * Returns array of all currently online user IDs.
 */
export function getOnlineUsers() {
  return Array.from(userSocketMap.keys());
}

/**
 * Clears active typing tracking and timers between two users (e.g., upon unfriend).
 */
export function clearTypingPair(userIdA, userIdB) {
  typingManager.clearTypingPair(userIdA, userIdB);
}

/**
 * Re-emits friend-filtered online presence to the specified online users.
 */
export async function syncOnlinePresenceForUsers(userIds = []) {
  return presenceManager.syncPresenceForUsers(userIds);
}

io.on("connection", (socket) => {
  const userId = socket.userId;
  console.log(`User connected: ${userId} (socket ID: ${socket.id})`);

  socket.join(userId);

  const isFirstConnection = !userSocketMap.has(userId);
  if (isFirstConnection) {
    userSocketMap.set(userId, new Set());
  }
  userSocketMap.get(userId).add(socket.id);

  presenceManager.handleUserConnected(socket, isFirstConnection).catch((err) => {
    console.error("Error syncing online presence on connect:", err.message);
  });

  typingManager.attachSocketHandlers(socket);
  readReceiptManager.attachSocketHandlers(socket);

  socket.on("disconnect", () => {
    console.log(`User disconnected: ${userId} (socket ID: ${socket.id})`);
    typingManager.cleanupSocket(socket.id, userId);
    const sockets = userSocketMap.get(userId);
    if (sockets) {
      sockets.delete(socket.id);
      if (sockets.size === 0) {
        userSocketMap.delete(userId);
        // Only notify online accepted friends when their last connection terminates
        presenceManager.handleUserLastDisconnect(userId).catch((err) => {
          console.error("Error syncing online presence on disconnect:", err.message);
        });
      }
    }
  });
});

export { io, app, server, userSocketMap, typingManager, presenceManager };
