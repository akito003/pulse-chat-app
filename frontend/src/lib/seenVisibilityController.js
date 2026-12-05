const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
const TUESDAY_AI_ID = "tuesday-ai-companion";
const DEFAULT_THRESHOLDS = [0, 0.1, 0.25, 0.5];

function isValidObjectId(id) {
  return typeof id === "string" && OBJECT_ID_REGEX.test(id);
}

function isEntryVisibleEnough(entry, threshold = 0.5) {
  if (!entry?.isIntersecting) return false;
  const ratio =
    typeof entry.intersectionRatio === "number" ? entry.intersectionRatio : 0;
  if (ratio >= threshold) return true;

  const elHeight = entry.boundingClientRect?.height || 0;
  const rootWidth = entry.rootBounds?.width || 0;
  const rootHeight = entry.rootBounds?.height || 0;
  const rootArea = rootWidth * rootHeight;

  if (elHeight > 0 && rootArea > 0 && elHeight > rootHeight) {
    const interWidth = entry.intersectionRect?.width || 0;
    const interHeight = entry.intersectionRect?.height || 0;
    return (interWidth * interHeight) / rootArea >= threshold;
  }
  return false;
}

/**
 * Tracks individual incoming message elements via IntersectionObserver (threshold 0.5,
 * plus viewport-coverage support for tall messages), document visibilitychange events,
 * socket reconnect retries, and authoritative server seenAt confirmations.
 */
export function createSeenVisibilityController({
  getContext,
  onMarkSeen,
  subscribeToSeenConfirmations = null,
  subscribeToReconnect = null,
  ObserverClass = typeof IntersectionObserver !== "undefined"
    ? IntersectionObserver
    : null,
  doc = typeof document !== "undefined" ? document : null,
  isSocketConnected = () => true,
  threshold = 0.5,
} = {}) {
  const observedElements = new Map(); // messageId -> Element
  const elementToMessageId = new WeakMap(); // Element -> messageId
  const currentlyIntersectingIds = new Set(); // messageId currently meeting visibility threshold
  const inFlightIds = new Set(); // messageId emitted, awaiting server seenAt confirmation
  const confirmedIds = new Set(); // messageId confirmed seen by server

  let observer = null;
  let activeConversationId = null;
  let unsubscribeReconnect = null;
  let unsubscribeConfirmations = null;
  let destroyed = false;

  function confirmSeen(messageIds = []) {
    if (destroyed || !Array.isArray(messageIds) || messageIds.length === 0) {
      return;
    }
    for (const id of messageIds) {
      if (!isValidObjectId(id)) continue;
      inFlightIds.delete(id);
      confirmedIds.add(id);
    }
  }

  if (typeof subscribeToSeenConfirmations === "function") {
    unsubscribeConfirmations = subscribeToSeenConfirmations(confirmSeen);
  }

  function isEligibleMessage(messageId, ctx, messageById) {
    if (!isValidObjectId(messageId)) return false;
    if (!ctx?.authUserId || !ctx?.selectedUser?._id) return false;
    if (ctx.selectedUser.isAi || ctx.selectedUser._id === TUESDAY_AI_ID) {
      return false;
    }
    if (ctx.selectedUser._id !== activeConversationId) return false;
    if (confirmedIds.has(messageId)) {
      inFlightIds.delete(messageId);
      return false;
    }
    if (inFlightIds.has(messageId)) return false;

    const msg = messageById.get(messageId);
    if (!msg) return false;
    if (msg.receiptsTracked !== true) return false;
    if (msg.isAi || msg.senderId === TUESDAY_AI_ID || msg.receiverId === TUESDAY_AI_ID) {
      return false;
    }
    if (msg.senderId !== ctx.selectedUser._id) return false;
    if (msg.receiverId !== ctx.authUserId) return false;
    if (msg.seenAt) {
      inFlightIds.delete(messageId);
      confirmedIds.add(messageId);
      return false;
    }

    return true;
  }

  function flushCandidates(candidateIds, ctx) {
    if (destroyed || !candidateIds || candidateIds.length === 0) return;
    if (doc && doc.visibilityState !== "visible") return;
    if (!isSocketConnected()) return;
    if (!ctx?.selectedUser?._id || ctx.selectedUser._id !== activeConversationId) {
      return;
    }

    const messageById = new Map();
    for (const msg of ctx.messages || []) {
      if (msg?._id) {
        messageById.set(msg._id, msg);
      }
    }

    const batch = [];
    const seenInBatch = new Set();
    for (const id of candidateIds) {
      if (seenInBatch.has(id)) continue;
      if (!isEligibleMessage(id, ctx, messageById)) continue;
      seenInBatch.add(id);
      batch.push(id);
    }

    if (batch.length === 0) return;

    const emittedIds = onMarkSeen(batch);
    if (!Array.isArray(emittedIds) || emittedIds.length === 0) return;

    for (const id of emittedIds) {
      if (!confirmedIds.has(id)) {
        inFlightIds.add(id);
      }
    }
  }

  function handleIntersections(entries) {
    if (destroyed || !Array.isArray(entries)) return;

    const ctx = getContext();
    if (!ctx?.selectedUser?._id || ctx.selectedUser._id !== activeConversationId) {
      return;
    }

    const newlyVisible = [];
    for (const entry of entries) {
      const messageId = elementToMessageId.get(entry.target);
      if (!messageId) continue;

      if (isEntryVisibleEnough(entry, threshold)) {
        currentlyIntersectingIds.add(messageId);
        newlyVisible.push(messageId);
      } else {
        currentlyIntersectingIds.delete(messageId);
      }
    }

    flushCandidates(newlyVisible, ctx);
  }

  function recheckVisibleMessages() {
    if (destroyed) return;
    if (doc && doc.visibilityState !== "visible") return;
    if (currentlyIntersectingIds.size === 0) return;

    const ctx = getContext();
    const candidates = Array.from(currentlyIntersectingIds).filter((id) =>
      observedElements.has(id)
    );
    flushCandidates(candidates, ctx);
  }

  function handleReconnect() {
    if (destroyed || !activeConversationId) return;
    // Clear only unconfirmed in-flight IDs; server-confirmed IDs stay confirmed
    inFlightIds.clear();
    recheckVisibleMessages();
  }

  function handleVisibilityChange() {
    if (destroyed) return;
    if (doc?.visibilityState === "visible") {
      recheckVisibleMessages();
    }
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("visibilitychange", handleVisibilityChange);
  }

  function disconnectObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function cleanupReconnectListener() {
    if (typeof unsubscribeReconnect === "function") {
      unsubscribeReconnect();
      unsubscribeReconnect = null;
    }
  }

  function setConversation(conversationId, rootElement = null, { isAi = false } = {}) {
    if (destroyed) return;

    disconnectObserver();
    cleanupReconnectListener();
    currentlyIntersectingIds.clear();
    inFlightIds.clear();
    confirmedIds.clear();

    if (!conversationId || isAi || conversationId === TUESDAY_AI_ID) {
      activeConversationId = null;
      observedElements.clear();
      return;
    }

    activeConversationId = conversationId;

    if (typeof subscribeToReconnect === "function") {
      unsubscribeReconnect = subscribeToReconnect(handleReconnect);
    }

    if (ObserverClass) {
      observer = new ObserverClass(handleIntersections, {
        root: rootElement || null,
        threshold: DEFAULT_THRESHOLDS,
      });

      for (const el of observedElements.values()) {
        observer.observe(el);
      }
    }
  }

  function registerElement(messageId, element) {
    if (destroyed || !messageId) return;

    const existingEl = observedElements.get(messageId);
    if (!element) {
      if (existingEl) {
        observer?.unobserve(existingEl);
        observedElements.delete(messageId);
        currentlyIntersectingIds.delete(messageId);
      }
      return;
    }

    if (existingEl === element) {
      return;
    }

    if (existingEl) {
      observer?.unobserve(existingEl);
      currentlyIntersectingIds.delete(messageId);
    }

    observedElements.set(messageId, element);
    elementToMessageId.set(element, messageId);
    observer?.observe(element);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    disconnectObserver();
    cleanupReconnectListener();
    if (typeof unsubscribeConfirmations === "function") {
      unsubscribeConfirmations();
      unsubscribeConfirmations = null;
    }
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    observedElements.clear();
    currentlyIntersectingIds.clear();
    inFlightIds.clear();
    confirmedIds.clear();
    activeConversationId = null;
  }

  return {
    setConversation,
    registerElement,
    recheckVisibleMessages,
    handleReconnect,
    confirmSeen,
    destroy,
    _state: {
      observedElements,
      currentlyIntersectingIds,
      inFlightIds,
      confirmedIds,
    },
  };
}

/**
 * Positions a conversation scroll container at the bottom immediately before
 * enabling IntersectionObserver visibility tracking, preventing smooth-scroll
 * sweeps on conversation open from falsely marking off-screen history as seen.
 */
export function coordinateInitialPositionAndVisibility({
  container,
  conversationId,
  isAi = false,
  controller,
  onPositioned,
  raf = typeof requestAnimationFrame === "function"
    ? requestAnimationFrame
    : (cb) => setTimeout(cb, 0),
  cancelRaf = typeof cancelAnimationFrame === "function"
    ? cancelAnimationFrame
    : clearTimeout,
} = {}) {
  if (!controller) return () => {};

  if (!conversationId || isAi || !container) {
    controller.setConversation(null, null, { isAi: true });
    return () => {};
  }

  let cancelled = false;

  // Position immediately at the bottom before attaching IntersectionObserver
  container.scrollTop = container.scrollHeight;

  const frameId = raf(() => {
    if (cancelled) return;
    container.scrollTop = container.scrollHeight;
    onPositioned?.(conversationId);
    controller.setConversation(conversationId, container, { isAi: false });
  });

  return () => {
    cancelled = true;
    cancelRaf(frameId);
    controller.setConversation(null, null, { isAi: true });
  };
}
