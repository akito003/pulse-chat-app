/**
 * Throttles outgoing `typing:start` events and debounces `typing:stop`
 * after inactivity, while stopping immediately on send, clear,
 * conversation switch, or unmount.
 */
export function createTypingController({
  emitStart,
  emitStop,
  throttleMs = 1500,
  inactivityMs = 2000,
  now = () => Date.now(),
} = {}) {
  let isTyping = false;
  let lastStartAt = 0;
  let inactivityTimer = null;
  let currentReceiverId = null;
  let isAi = false;

  function clearInactivityTimer() {
    if (inactivityTimer !== null) {
      clearTimeout(inactivityTimer);
      inactivityTimer = null;
    }
  }

  function stop() {
    clearInactivityTimer();
    if (isTyping && currentReceiverId && !isAi) {
      emitStop?.(currentReceiverId);
    }
    isTyping = false;
    lastStartAt = 0;
  }

  function setConversation({ receiverId = null, isAi: nextIsAi = false } = {}) {
    if (currentReceiverId !== receiverId || isAi !== nextIsAi) {
      stop();
    }
    currentReceiverId = receiverId;
    isAi = Boolean(nextIsAi);
  }

  function onTextChange(nextText) {
    if (isAi || !currentReceiverId) return;

    if (!nextText || !nextText.trim()) {
      stop();
      return;
    }

    const currentMs = now();
    if (!isTyping || currentMs - lastStartAt >= throttleMs) {
      isTyping = true;
      lastStartAt = currentMs;
      emitStart?.(currentReceiverId);
    }

    clearInactivityTimer();
    inactivityTimer = setTimeout(() => {
      stop();
    }, inactivityMs);
  }

  function destroy() {
    stop();
  }

  return {
    setConversation,
    onTextChange,
    stop,
    destroy,
    _state: () => ({ isTyping, lastStartAt, currentReceiverId, isAi }),
  };
}
