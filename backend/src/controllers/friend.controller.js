import User from "../models/user.model.js";
import Friendship from "../models/friendship.model.js";
import {
  buildPairKey,
  isValidObjectId,
  sanitizePublicUser,
} from "../lib/friendship.js";
import {
  clearTypingPair,
  getReceiverSocketIds,
  io,
  isUserOnline,
  syncOnlinePresenceForUsers,
} from "../lib/socket.js";

const DISCOVER_RESULT_LIMIT = 20;

function resolveDeps(deps = {}) {
  return {
    UserModel: deps.UserModel || User,
    FriendshipModel: deps.FriendshipModel || Friendship,
    isUserOnlineFn: deps.isUserOnlineFn || isUserOnline,
    getSocketIdsFn: deps.getSocketIdsFn || getReceiverSocketIds,
    ioServer: deps.ioServer || io,
    syncPresenceFn: deps.syncPresenceFn || syncOnlinePresenceForUsers,
    clearTypingPairFn: deps.clearTypingPairFn || clearTypingPair,
    now: deps.now || (() => Date.now()),
  };
}

function emitEventToParticipants({
  event,
  payload,
  actorId,
  peerId,
  clientSocketId,
  getSocketIdsFn,
  ioServer,
}) {
  if (peerId) {
    const peerSockets = getSocketIdsFn(peerId);
    peerSockets.forEach((socketId) => {
      ioServer.to(socketId).emit(event, payload);
    });
  }

  if (actorId) {
    const actorSockets = getSocketIdsFn(actorId);
    actorSockets.forEach((socketId) => {
      if (!clientSocketId || socketId !== clientSocketId) {
        ioServer.to(socketId).emit(event, payload);
      }
    });
  }
}

async function resolveSelectLimitQuery(queryPromise) {
  return await queryPromise;
}

/**
 * GET /api/friends/discover?q=<search>
 * Search registered users (excluding authenticated user) with relationship state
 * and authorized online status (only exposed for accepted friends).
 */
export const discoverUsers = async (req, res, deps = {}) => {
  const { UserModel, FriendshipModel, isUserOnlineFn } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();
    const rawQuery = typeof req.query?.q === "string" ? req.query.q : "";
    const trimmedQuery = rawQuery.trim();

    const filter = { _id: { $ne: loggedInUserId } };
    if (trimmedQuery) {
      const sanitizedQuery = trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.fullName = { $regex: sanitizedQuery, $options: "i" };
    }

    let query = UserModel.find(filter);
    if (typeof query?.select === "function") {
      query = query.select("_id fullName profilePic");
    }
    if (typeof query?.limit === "function") {
      query = query.limit(DISCOVER_RESULT_LIMIT);
    }

    const candidates = (await resolveSelectLimitQuery(query)).slice(0, DISCOVER_RESULT_LIMIT);
    if (candidates.length === 0) {
      return res.status(200).json([]);
    }

    const candidateIds = candidates.map((u) => u._id);
    const relationships = await FriendshipModel.find({
      $or: [
        { requester: loggedInUserId, recipient: { $in: candidateIds } },
        { recipient: loggedInUserId, requester: { $in: candidateIds } },
      ],
    });

    const relationshipByPeer = new Map();
    for (const rel of relationships) {
      const reqId = rel.requester?.toString?.();
      const recId = rel.recipient?.toString?.();
      const peerId = reqId === myIdStr ? recId : reqId;
      if (peerId) {
        relationshipByPeer.set(peerId, rel);
      }
    }

    const results = candidates.map((user) => {
      const peerId = user._id.toString();
      const rel = relationshipByPeer.get(peerId);

      let relationshipState = "none";
      let requestId = null;
      let authorizedOnline = false;

      if (rel) {
        if (rel.status === "accepted") {
          relationshipState = "accepted";
          authorizedOnline = Boolean(isUserOnlineFn(peerId));
        } else if (rel.status === "pending") {
          relationshipState =
            rel.requester?.toString?.() === myIdStr ? "pending_sent" : "pending_received";
          requestId = rel._id?.toString?.() || null;
        }
      }

      return sanitizePublicUser(user, {
        isOnline: authorizedOnline,
        relationshipState,
        requestId,
      });
    });

    return res.status(200).json(results);
  } catch (error) {
    console.error("Error in discoverUsers controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/friends
 * Returns accepted friends with public profile, online status, and friendship creation date.
 */
export const getFriends = async (req, res, deps = {}) => {
  const { UserModel, FriendshipModel, isUserOnlineFn } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();

    const acceptedDocs = await FriendshipModel.find({
      status: "accepted",
      $or: [{ requester: loggedInUserId }, { recipient: loggedInUserId }],
    });

    if (!acceptedDocs || acceptedDocs.length === 0) {
      return res.status(200).json([]);
    }

    const friendshipMeta = new Map();
    const friendObjectIds = [];

    for (const doc of acceptedDocs) {
      const reqId = doc.requester?.toString?.();
      const recId = doc.recipient?.toString?.();
      const peerObjId = reqId === myIdStr ? doc.recipient : doc.requester;
      const peerIdStr = peerObjId?.toString?.();
      if (!peerIdStr || peerIdStr === myIdStr) continue;

      friendObjectIds.push(peerObjId);
      friendshipMeta.set(peerIdStr, {
        friendshipId: doc._id?.toString?.(),
        friendsSince: doc.respondedAt || doc.updatedAt || doc.createdAt,
        createdAt: doc.createdAt,
      });
    }

    if (friendObjectIds.length === 0) {
      return res.status(200).json([]);
    }

    let userQuery = UserModel.find({ _id: { $in: friendObjectIds } });
    if (typeof userQuery?.select === "function") {
      userQuery = userQuery.select("_id fullName profilePic");
    }
    const friendUsers = await resolveSelectLimitQuery(userQuery);

    const formatted = friendUsers
      .map((user) => {
        const peerIdStr = user._id.toString();
        const meta = friendshipMeta.get(peerIdStr) || {};
        return sanitizePublicUser(user, {
          isOnline: Boolean(isUserOnlineFn(peerIdStr)),
          friendshipId: meta.friendshipId,
          friendsSince: meta.friendsSince,
          createdAt: meta.createdAt,
        });
      })
      .sort((a, b) => (a.fullName || "").localeCompare(b.fullName || ""));

    return res.status(200).json(formatted);
  } catch (error) {
    console.error("Error in getFriends controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/friends/requests
 * Returns incoming and outgoing pending friend requests separately.
 */
export const getFriendRequests = async (req, res, deps = {}) => {
  const { UserModel, FriendshipModel } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();

    const pendingDocs = await FriendshipModel.find({
      status: "pending",
      $or: [{ requester: loggedInUserId }, { recipient: loggedInUserId }],
    });

    if (!pendingDocs || pendingDocs.length === 0) {
      return res.status(200).json({ incoming: [], outgoing: [] });
    }

    const peerObjectIds = [];
    for (const doc of pendingDocs) {
      const reqId = doc.requester?.toString?.();
      peerObjectIds.push(reqId === myIdStr ? doc.recipient : doc.requester);
    }

    let userQuery = UserModel.find({ _id: { $in: peerObjectIds } });
    if (typeof userQuery?.select === "function") {
      userQuery = userQuery.select("_id fullName profilePic");
    }
    const peerUsers = await resolveSelectLimitQuery(userQuery);

    const userMap = new Map();
    for (const u of peerUsers) {
      userMap.set(u._id.toString(), u);
    }

    const incoming = [];
    const outgoing = [];

    const sortedDocs = [...pendingDocs].sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );

    for (const doc of sortedDocs) {
      const reqId = doc.requester?.toString?.();
      const recId = doc.recipient?.toString?.();
      const isOutgoing = reqId === myIdStr;
      const peerId = isOutgoing ? recId : reqId;
      const peerUser = userMap.get(peerId);
      if (!peerUser) continue;

      const entry = {
        _id: doc._id.toString(),
        requestId: doc._id.toString(),
        createdAt: doc.createdAt,
        user: sanitizePublicUser(peerUser),
      };

      if (isOutgoing) {
        outgoing.push(entry);
      } else {
        incoming.push(entry);
      }
    }

    return res.status(200).json({ incoming, outgoing });
  } catch (error) {
    console.error("Error in getFriendRequests controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/friends/request/:userId
 * Sends a friend request to target userId with duplicate/reverse/race protection.
 */
export const sendFriendRequest = async (req, res, deps = {}) => {
  const {
    UserModel,
    FriendshipModel,
    getSocketIdsFn,
    ioServer,
    now,
  } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();
    const { userId: targetUserId } = req.params;
    const clientSocketId = req.headers?.["x-socket-id"];

    if (!isValidObjectId(targetUserId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    if (targetUserId.toString() === myIdStr) {
      return res.status(400).json({ message: "You cannot send a friend request to yourself" });
    }

    let userQuery = UserModel.findById(targetUserId);
    if (typeof userQuery?.select === "function") {
      userQuery = userQuery.select("_id fullName profilePic");
    }
    const targetUser = await resolveSelectLimitQuery(userQuery);
    if (!targetUser) {
      return res.status(404).json({ message: "User not found" });
    }

    const pairKey = buildPairKey(myIdStr, targetUserId);
    const currentDate = new Date(now());

    const respondWithExistingConflict = (existing) => {
      if (!existing) {
        return res.status(409).json({
          message: "Unable to create friend request due to concurrent update",
        });
      }
      if (existing.status === "accepted") {
        return res.status(409).json({
          message: "You are already friends with this user",
          code: "ALREADY_FRIENDS",
        });
      }
      if (existing.status === "pending") {
        if (existing.requester?.toString?.() === myIdStr) {
          return res.status(409).json({
            message: "Friend request already sent",
            code: "REQUEST_ALREADY_SENT",
            requestId: existing._id?.toString?.(),
          });
        }
        return res.status(409).json({
          message: "This user has already sent you an incoming friend request",
          code: "INCOMING_REQUEST_EXISTS",
          requestId: existing._id?.toString?.(),
        });
      }
      return res.status(409).json({
        message: "Concurrent friend request state changed, please retry",
      });
    };

    const reactivateFilter = {
      pairKey,
      status: { $in: ["rejected", "removed"] },
    };
    const reactivateUpdate = {
      $set: {
        requester: loggedInUserId,
        recipient: targetUser._id,
        status: "pending",
        respondedAt: null,
        createdAt: currentDate,
      },
    };

    // Attempt atomic reactivation if an inactive relationship previously existed
    let friendshipDoc = await FriendshipModel.findOneAndUpdate(
      reactivateFilter,
      reactivateUpdate,
      { new: true }
    );

    if (!friendshipDoc) {
      const existing = await FriendshipModel.findOne({ pairKey });
      if (existing) {
        if (existing.status === "rejected" || existing.status === "removed") {
          friendshipDoc = await FriendshipModel.findOneAndUpdate(
            reactivateFilter,
            reactivateUpdate,
            { new: true }
          );
          if (!friendshipDoc) {
            return respondWithExistingConflict(await FriendshipModel.findOne({ pairKey }));
          }
        } else {
          return respondWithExistingConflict(existing);
        }
      } else {
        try {
          friendshipDoc = await FriendshipModel.create({
            requester: loggedInUserId,
            recipient: targetUser._id,
            pairKey,
            status: "pending",
            respondedAt: null,
          });
        } catch (createErr) {
          if (createErr?.code === 11000) {
            const raced = await FriendshipModel.findOne({ pairKey });
            if (raced && (raced.status === "rejected" || raced.status === "removed")) {
              friendshipDoc = await FriendshipModel.findOneAndUpdate(
                reactivateFilter,
                reactivateUpdate,
                { new: true }
              );
            }
            if (!friendshipDoc) {
              return respondWithExistingConflict(
                raced || (await FriendshipModel.findOne({ pairKey }))
              );
            }
          } else {
            throw createErr;
          }
        }
      }
    }

    const requestIdStr = friendshipDoc._id.toString();
    const requesterProfile = sanitizePublicUser(req.user);
    const recipientProfile = sanitizePublicUser(targetUser);

    const eventPayload = {
      requestId: requestIdStr,
      requesterId: myIdStr,
      recipientId: targetUser._id.toString(),
      requester: requesterProfile,
      recipient: recipientProfile,
      createdAt: friendshipDoc.createdAt || currentDate,
    };

    emitEventToParticipants({
      event: "friend:request_received",
      payload: eventPayload,
      actorId: myIdStr,
      peerId: targetUser._id.toString(),
      clientSocketId,
      getSocketIdsFn,
      ioServer,
    });

    return res.status(201).json({
      _id: requestIdStr,
      requestId: requestIdStr,
      requesterId: myIdStr,
      recipientId: targetUser._id.toString(),
      status: friendshipDoc.status,
      createdAt: friendshipDoc.createdAt || currentDate,
      user: recipientProfile,
    });
  } catch (error) {
    console.error("Error in sendFriendRequest controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/friends/respond/:requestId
 * Accepts or rejects a pending friend request; only the recipient may respond.
 */
export const respondToFriendRequest = async (req, res, deps = {}) => {
  const {
    UserModel,
    FriendshipModel,
    isUserOnlineFn,
    getSocketIdsFn,
    ioServer,
    syncPresenceFn,
    now,
  } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();
    const { requestId } = req.params;
    const { action } = req.body || {};
    const clientSocketId = req.headers?.["x-socket-id"];

    if (action !== "accept" && action !== "reject") {
      return res.status(400).json({ message: "Action must be 'accept' or 'reject'" });
    }

    if (!isValidObjectId(requestId)) {
      return res.status(400).json({ message: "Invalid friend request ID" });
    }

    const nextStatus = action === "accept" ? "accepted" : "rejected";
    const respondedAt = new Date(now());

    // Conditional update prevents concurrent accept/reject races
    const updated = await FriendshipModel.findOneAndUpdate(
      {
        _id: requestId,
        recipient: loggedInUserId,
        status: "pending",
      },
      {
        $set: { status: nextStatus, respondedAt },
      },
      { new: true }
    );

    if (!updated) {
      const existing = await FriendshipModel.findById(requestId);
      if (!existing) {
        return res.status(404).json({ message: "Friend request not found" });
      }
      if (existing.recipient?.toString?.() !== myIdStr) {
        return res.status(403).json({
          message: "Forbidden: only the recipient can respond to this request",
        });
      }
      return res.status(409).json({
        message: "This friend request has already been processed",
      });
    }

    const requesterIdStr = updated.requester.toString();

    if (action === "accept") {
      let userQuery = UserModel.findById(requesterIdStr);
      if (typeof userQuery?.select === "function") {
        userQuery = userQuery.select("_id fullName profilePic");
      }
      const requesterUser = await resolveSelectLimitQuery(userQuery);

      await syncPresenceFn([requesterIdStr, myIdStr]);

      const requesterProfile = sanitizePublicUser(
        requesterUser || { _id: requesterIdStr },
        {
          isOnline: Boolean(isUserOnlineFn(requesterIdStr)),
          friendshipId: updated._id.toString(),
          friendsSince: respondedAt,
          createdAt: updated.createdAt,
        }
      );

      const recipientProfile = sanitizePublicUser(req.user, {
        isOnline: Boolean(isUserOnlineFn(myIdStr)),
        friendshipId: updated._id.toString(),
        friendsSince: respondedAt,
        createdAt: updated.createdAt,
      });

      emitEventToParticipants({
        event: "friend:request_accepted",
        payload: {
          requestId: updated._id.toString(),
          requesterId: requesterIdStr,
          recipientId: myIdStr,
          requester: requesterProfile,
          recipient: recipientProfile,
          friendsSince: respondedAt,
        },
        actorId: myIdStr,
        peerId: requesterIdStr,
        clientSocketId,
        getSocketIdsFn,
        ioServer,
      });

      return res.status(200).json({
        message: "Friend request accepted",
        requestId: updated._id.toString(),
        status: updated.status,
        friend: requesterProfile,
        friendsSince: respondedAt,
      });
    }

    emitEventToParticipants({
      event: "friend:request_rejected",
      payload: {
        requestId: updated._id.toString(),
        requesterId: requesterIdStr,
        recipientId: myIdStr,
        rejectedAt: respondedAt,
      },
      actorId: myIdStr,
      peerId: requesterIdStr,
      clientSocketId,
      getSocketIdsFn,
      ioServer,
    });

    return res.status(200).json({
      message: "Friend request rejected",
      requestId: updated._id.toString(),
      status: updated.status,
    });
  } catch (error) {
    console.error("Error in respondToFriendRequest controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * DELETE /api/friends/request/:userId
 * Cancels an outgoing pending request initiated by the authenticated requester.
 */
export const cancelFriendRequest = async (req, res, deps = {}) => {
  const { FriendshipModel, getSocketIdsFn, ioServer, now } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();
    const { userId: targetUserId } = req.params;
    const clientSocketId = req.headers?.["x-socket-id"];

    if (!isValidObjectId(targetUserId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    if (targetUserId.toString() === myIdStr) {
      return res.status(400).json({ message: "Invalid target user ID" });
    }

    const pairKey = buildPairKey(myIdStr, targetUserId);
    const cancelled = await FriendshipModel.findOneAndUpdate(
      {
        pairKey,
        requester: loggedInUserId,
        recipient: targetUserId,
        status: "pending",
      },
      {
        $set: { status: "removed", respondedAt: new Date(now()) },
      },
      { new: true }
    );

    if (!cancelled) {
      const existing = await FriendshipModel.findOne({ pairKey });
      if (!existing || existing.status === "removed" || existing.status === "rejected") {
        return res.status(404).json({ message: "Pending friend request not found" });
      }
      if (existing.status === "pending" && existing.requester?.toString?.() !== myIdStr) {
        return res.status(403).json({
          message: "Forbidden: only the original requester can cancel this request",
        });
      }
      return res.status(409).json({ message: "Friend request is no longer pending" });
    }

    emitEventToParticipants({
      event: "friend:request_cancelled",
      payload: {
        requestId: cancelled._id.toString(),
        requesterId: myIdStr,
        recipientId: targetUserId.toString(),
      },
      actorId: myIdStr,
      peerId: targetUserId.toString(),
      clientSocketId,
      getSocketIdsFn,
      ioServer,
    });

    return res.status(200).json({
      message: "Friend request cancelled",
      requestId: cancelled._id.toString(),
      recipientId: targetUserId.toString(),
    });
  } catch (error) {
    console.error("Error in cancelFriendRequest controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * DELETE /api/friends/:userId
 * Unfriends an accepted friend by marking the relationship as 'removed'.
 * Preserves existing message history.
 */
export const removeFriend = async (req, res, deps = {}) => {
  const {
    FriendshipModel,
    getSocketIdsFn,
    ioServer,
    syncPresenceFn,
    clearTypingPairFn,
    now,
  } = resolveDeps(deps);

  try {
    const loggedInUserId = req.user._id;
    const myIdStr = loggedInUserId.toString();
    const { userId: peerUserId } = req.params;
    const clientSocketId = req.headers?.["x-socket-id"];

    if (!isValidObjectId(peerUserId)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    if (peerUserId.toString() === myIdStr) {
      return res.status(400).json({ message: "Invalid target user ID" });
    }

    const pairKey = buildPairKey(myIdStr, peerUserId);
    const respondedAt = new Date(now());

    const removed = await FriendshipModel.findOneAndUpdate(
      {
        pairKey,
        status: "accepted",
        $or: [{ requester: loggedInUserId }, { recipient: loggedInUserId }],
      },
      {
        $set: { status: "removed", respondedAt },
      },
      { new: true }
    );

    if (!removed) {
      return res.status(404).json({ message: "Accepted friendship not found" });
    }

    clearTypingPairFn(myIdStr, peerUserId.toString());
    await syncPresenceFn([myIdStr, peerUserId.toString()]);

    emitEventToParticipants({
      event: "friend:removed",
      payload: {
        friendshipId: removed._id.toString(),
        removedBy: myIdStr,
        userId: myIdStr,
        peerId: peerUserId.toString(),
        removedAt: respondedAt,
      },
      actorId: myIdStr,
      peerId: peerUserId.toString(),
      clientSocketId,
      getSocketIdsFn,
      ioServer,
    });

    return res.status(200).json({
      message: "Friend removed",
      userId: peerUserId.toString(),
      removedAt: respondedAt,
    });
  } catch (error) {
    console.error("Error in removeFriend controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};
