const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const TUESDAY_AI_ID = "tuesday-ai-companion";

function isValidPersistedId(id) {
  return typeof id === "string" && OBJECT_ID_REGEX.test(id);
}

/**
 * Resolves the receipt status for an outgoing persisted 1:1 message.
 * Returns null for incoming, AI, optimistic/unsaved, or legacy untracked messages.
 */
export function getReceiptStatus(message, { isOwn = false, isAi = false, selectedUser = null } = {}) {
  if (!message || !isOwn || isAi) return null;
  if (
    selectedUser?.isAi ||
    selectedUser?._id === TUESDAY_AI_ID ||
    message.isAi ||
    message.senderId === TUESDAY_AI_ID ||
    message.receiverId === TUESDAY_AI_ID
  ) {
    return null;
  }

  // Exclude temporary optimistic / unpersisted messages
  if (message.isOptimistic || message.pending || !isValidPersistedId(message._id)) {
    return null;
  }

  // Legacy/untracked messages never display receipt indicators, even if timestamps exist
  if (message.receiptsTracked !== true) {
    return null;
  }

  // Seen takes precedence over delivered
  if (message.seenAt != null) {
    return "seen";
  }

  if (message.deliveredAt != null) {
    return "delivered";
  }

  return "sent";
}
