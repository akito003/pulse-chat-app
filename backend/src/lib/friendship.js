import Friendship, {
  FRIENDSHIP_STATUSES,
  buildPairKey,
  isValidObjectId,
} from "../models/friendship.model.js";
import Message from "../models/message.model.js";

export { FRIENDSHIP_STATUSES, buildPairKey, isValidObjectId };

/**
 * Strips sensitive/internal fields and returns only safe public user attributes.
 */
export function sanitizePublicUser(user, extra = {}) {
  if (!user) return null;
  const plain = typeof user.toObject === "function" ? user.toObject() : user;
  return {
    _id: plain._id?.toString ? plain._id.toString() : plain._id,
    fullName: plain.fullName || "",
    profilePic: plain.profilePic || "",
    ...extra,
  };
}

/**
 * Returns true if the two distinct users have an accepted friendship.
 */
export async function areUsersFriends(userIdA, userIdB, deps = {}) {
  const { FriendshipModel = Friendship } = deps;
  const pairKey = buildPairKey(userIdA, userIdB);
  if (!pairKey) return false;

  if (typeof FriendshipModel.exists === "function") {
    return Boolean(await FriendshipModel.exists({ pairKey, status: "accepted" }));
  }

  return Boolean(await FriendshipModel.findOne({ pairKey, status: "accepted" }));
}

/**
 * Returns a Set of ObjectId strings representing all accepted friends of userId.
 */
export async function getAcceptedFriendIds(userId, deps = {}) {
  const { FriendshipModel = Friendship } = deps;
  const uid = userId?.toString?.();
  if (!isValidObjectId(uid)) return new Set();

  const docs = await FriendshipModel.find({
    status: "accepted",
    $or: [{ requester: uid }, { recipient: uid }],
  });

  const friendIds = new Set();
  for (const doc of docs) {
    const reqId = doc.requester?.toString?.();
    const recId = doc.recipient?.toString?.();
    if (reqId === uid && recId && recId !== uid) {
      friendIds.add(recId);
    } else if (recId === uid && reqId && reqId !== uid) {
      friendIds.add(reqId);
    }
  }
  return friendIds;
}

/**
 * Checks whether viewerId is authorized to read conversation messages with otherUserId.
 * Access is granted if they are currently accepted friends OR if existing message
 * history exists between those two participants.
 */
export async function canUsersReadConversation(viewerId, otherUserId, deps = {}) {
  const {
    FriendshipModel = Friendship,
    MessageModel = Message,
  } = deps;

  const viewerStr = viewerId?.toString?.();
  const otherStr = otherUserId?.toString?.();

  if (!isValidObjectId(viewerStr) || !isValidObjectId(otherStr) || viewerStr === otherStr) {
    return { allowed: false, isFriend: false, hasHistory: false, invalid: true };
  }

  const isFriend = await areUsersFriends(viewerStr, otherStr, { FriendshipModel });
  if (isFriend) {
    return { allowed: true, isFriend: true, hasHistory: true, invalid: false };
  }

  const historyFilter = {
    $or: [
      { senderId: viewerStr, receiverId: otherStr },
      { senderId: otherStr, receiverId: viewerStr },
    ],
  };

  const hasHistory =
    typeof MessageModel.exists === "function"
      ? Boolean(await MessageModel.exists(historyFilter))
      : Boolean(await MessageModel.findOne(historyFilter));

  return {
    allowed: hasHistory,
    isFriend: false,
    hasHistory,
    invalid: false,
  };
}
