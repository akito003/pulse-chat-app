/**
 * Automated Verification Suite for Read Receipt Visibility Detection (Phase 4)
 * Tests createSeenVisibilityController integrated with useChatStore and useAuthStore
 * using mocked IntersectionObserver and document visibilityState.
 */

import {
  coordinateInitialPositionAndVisibility,
  createSeenVisibilityController,
} from "../src/lib/seenVisibilityController.js";
import { useChatStore } from "../src/store/useChatStore.js";
import { useAuthStore } from "../src/store/useAuthStore.js";
import { axiosInstance } from "../src/lib/axios.js";

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";

function makeMsgId(n) {
  return `6800000000000000000000${n.toString(16).padStart(2, "0")}`;
}

function createMockSocket() {
  const listeners = new Map();
  const emitted = [];
  return {
    id: "vis-mock-socket",
    connected: true,
    emitted,
    listeners,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    off(event, fn) {
      if (!fn) {
        listeners.delete(event);
        return;
      }
      const fns = listeners.get(event) || [];
      listeners.set(event, fns.filter((f) => f !== fn));
    },
    emit(event, payload) {
      emitted.push({ event, payload });
    },
    trigger(event, payload) {
      for (const fn of listeners.get(event) || []) fn(payload);
    },
  };
}

function createMockEnv() {
  const observers = [];

  class MockIntersectionObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.observed = new Set();
      this.observeCalls = 0;
      this.unobserveCalls = 0;
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) {
      if (!this.disconnected) {
        this.observeCalls++;
        this.observed.add(el);
      }
    }
    unobserve(el) {
      this.unobserveCalls++;
      this.observed.delete(el);
    }
    disconnect() {
      this.disconnected = true;
      this.observed.clear();
    }
    trigger(entries) {
      this.callback(entries, this);
    }
  }

  const docListeners = new Map();
  const mockDoc = {
    visibilityState: "visible",
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    setVisibility(state) {
      this.visibilityState = state;
      for (const fn of docListeners.get("visibilitychange") || []) {
        fn();
      }
    },
    listenerCount(type) {
      return docListeners.get(type)?.size || 0;
    },
  };

  return { observers, MockIntersectionObserver, mockDoc };
}

function createStoreController(env, overrides = {}) {
  return createSeenVisibilityController({
    getContext: () => ({
      authUserId: useAuthStore.getState().authUser?._id || null,
      selectedUser: useChatStore.getState().selectedUser,
      messages: useChatStore.getState().messages,
    }),
    onMarkSeen: (ids) => useChatStore.getState().markMessagesSeen(ids),
    subscribeToSeenConfirmations: (listener) =>
      useChatStore.getState().subscribeToSeenConfirmations(listener),
    subscribeToReconnect: (onReconnect) => {
      const sock = useAuthStore.getState().socket;
      if (!sock) return () => {};
      sock.on("connect", onReconnect);
      return () => sock.off("connect", onReconnect);
    },
    ObserverClass: env.MockIntersectionObserver,
    doc: env.mockDoc,
    isSocketConnected: () => {
      const s = useAuthStore.getState().socket;
      return Boolean(s && s.connected !== false);
    },
    ...overrides,
  });
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: READ RECEIPT VISIBILITY SUITE (PHASE 4)");
  console.log("=================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  const origAxiosGet = axiosInstance.get;

  function setup(authUserId = USER_B, partner = { _id: USER_A, fullName: "User A" }) {
    const socket = createMockSocket();
    useAuthStore.setState({
      authUser: { _id: authUserId, fullName: "Current User" },
      socket,
    });
    useChatStore.setState({
      messages: [],
      users: [],
      selectedUser: partner,
      unreadCounts: {},
      processedMessageIds: new Set(),
      typingUsers: {},
    });
    const env = createMockEnv();
    const controller = createStoreController(env);
    return { socket, env, controller };
  }

  try {
    // 1. Incoming message at 50% visibility & 2. Below 50% visibility
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M1 = makeMsgId(1);
      const M2 = makeMsgId(2);
      useChatStore.setState({
        messages: [
          { _id: M1, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M2, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A, { id: "scroll-root" });
      const el1 = { id: "el1" };
      const el2 = { id: "el2" };
      controller.registerElement(M1, el1);
      controller.registerElement(M2, el2);

      const obs = env.observers[0];
      assert(
        Array.isArray(obs.options.threshold) && obs.options.threshold.includes(0.5),
        "1. IntersectionObserver configured with 0.5 threshold"
      );

      obs.trigger([
        { target: el1, isIntersecting: true, intersectionRatio: 0.5 },
        { target: el2, isIntersecting: true, intersectionRatio: 0.49 },
      ]);

      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        seenEmits.length === 1 &&
          seenEmits[0].payload.messageIds.length === 1 &&
          seenEmits[0].payload.messageIds[0] === M1,
        "1/2. Marks >=50% visible incoming message seen and excludes <50% visible message"
      );
      controller.destroy();
    }

    // 3. Outgoing message excluded
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_OUT = makeMsgId(3);
      useChatStore.setState({
        messages: [
          { _id: M_OUT, senderId: USER_B, receiverId: USER_A, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A);
      const elOut = { id: "elOut" };
      controller.registerElement(M_OUT, elOut);
      env.observers[0].trigger([{ target: elOut, isIntersecting: true, intersectionRatio: 1 }]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0,
        "3. Outgoing message at 100% visibility is excluded"
      );
      controller.destroy();
    }

    // 4. Tuesday AI excluded
    {
      const { socket, env, controller } = setup(USER_B, {
        _id: "tuesday-ai-companion",
        isAi: true,
      });
      useChatStore.setState({
        messages: [
          { _id: makeMsgId(4), senderId: "tuesday-ai-companion", receiverId: USER_B, isAi: true },
        ],
      });

      controller.setConversation("tuesday-ai-companion", null, { isAi: true });
      assert(env.observers.length === 0, "4. Tuesday AI conversation creates no IntersectionObserver");
      assert(socket.emitted.length === 0, "4. Tuesday AI emits zero seen events");
      controller.destroy();
    }

    // 5. Background tab does not mark seen & 6. Foregrounding re-evaluates visible messages without observer re-firing
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M5 = makeMsgId(5);
      const M6 = makeMsgId(6);
      useChatStore.setState({
        messages: [
          { _id: M5, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M6, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      env.mockDoc.visibilityState = "hidden";
      controller.setConversation(USER_A);
      const el5 = { id: "el5" };
      const el6 = { id: "el6" };
      controller.registerElement(M5, el5);
      controller.registerElement(M6, el6);

      // M5 is 80% visible while tab is hidden; M6 is off-screen
      env.observers[0].trigger([
        { target: el5, isIntersecting: true, intersectionRatio: 0.8 },
        { target: el6, isIntersecting: false, intersectionRatio: 0 },
      ]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0,
        "5. Background tab (visibilityState=hidden) does not mark messages seen"
      );

      // Tab returns to foreground; IntersectionObserver does NOT fire again
      env.mockDoc.setVisibility("visible");
      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        seenEmits.length === 1 &&
          seenEmits[0].payload.messageIds.length === 1 &&
          seenEmits[0].payload.messageIds[0] === M5,
        "6. Foregrounding re-evaluates visible M5 without needing observer re-fire, and keeps off-screen M6 unseen"
      );
      controller.destroy();
    }

    // 7. Conversation switching invalidates old observations
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_OLD = makeMsgId(7);
      useChatStore.setState({
        messages: [
          { _id: M_OLD, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A);
      const oldObs = env.observers[0];
      const elOld = { id: "elOld" };
      controller.registerElement(M_OLD, elOld);

      // Switch to USER_C
      useChatStore.setState({ selectedUser: { _id: USER_C }, messages: [] });
      controller.setConversation(USER_C);

      assert(oldObs.disconnected === true, "7. Switching conversation disconnects old observer");

      // Delayed callback from old observer fires after switch
      oldObs.trigger([{ target: elOld, isIntersecting: true, intersectionRatio: 1 }]);
      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0,
        "7. Delayed callback from old conversation does not acknowledge old messages"
      );
      controller.destroy();
    }

    // 8. Component unmount cleans up observers and listeners
    {
      const { env, controller } = setup(USER_B, { _id: USER_A });
      controller.setConversation(USER_A);
      const obs = env.observers[0];
      assert(env.mockDoc.listenerCount("visibilitychange") === 1, "8. visibilitychange listener attached");

      controller.destroy();
      assert(obs.disconnected === true, "8. destroy() disconnects IntersectionObserver");
      assert(env.mockDoc.listenerCount("visibilitychange") === 0, "8. destroy() removes visibilitychange listener");
    }

    // 9. Duplicate visibility callbacks do not generate duplicate acknowledgments
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M9 = makeMsgId(9);
      useChatStore.setState({
        messages: [
          { _id: M9, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A);
      const el9 = { id: "el9" };
      controller.registerElement(M9, el9);

      const obs = env.observers[0];
      obs.trigger([{ target: el9, isIntersecting: true, intersectionRatio: 0.75 }]);
      obs.trigger([{ target: el9, isIntersecting: false, intersectionRatio: 0 }]);
      obs.trigger([{ target: el9, isIntersecting: true, intersectionRatio: 0.9 }]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 1,
        "9. Repeated visibility callbacks do not generate duplicate seen acknowledgments"
      );
      controller.destroy();
    }

    // 10. Messages appended after initial observation & 11. REST-loaded and Socket.IO-loaded messages both work
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_REST = makeMsgId(10);
      const M_SOCK = makeMsgId(11);

      axiosInstance.get = async () => ({
        data: [{ _id: M_REST, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null }],
      });

      useChatStore.getState().subscribeToMessages();
      await useChatStore.getState().getMessages(USER_A);

      controller.setConversation(USER_A);
      const initialObsCount = env.observers.length;
      const elRest = { id: "elRest" };
      controller.registerElement(M_REST, elRest);
      env.observers[0].trigger([{ target: elRest, isIntersecting: true, intersectionRatio: 0.6 }]);

      // Now Socket.IO delivers a new message while conversation remains open
      socket.trigger("newMessage", {
        _id: M_SOCK,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      const elSock = { id: "elSock" };
      controller.registerElement(M_SOCK, elSock);
      env.observers[0].trigger([{ target: elSock, isIntersecting: true, intersectionRatio: 0.8 }]);

      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        env.observers.length === initialObsCount,
        "10. Observer is NOT recreated when new messages are appended"
      );
      assert(
        seenEmits.length === 2 &&
          seenEmits[0].payload.messageIds[0] === M_REST &&
          seenEmits[1].payload.messageIds[0] === M_SOCK,
        "10/11. Both REST-loaded and Socket.IO-appended messages are acknowledged when visible"
      );
      useChatStore.getState().unsubscribeFromMessages();
      controller.destroy();
    }

    // 12. Already-seen messages are not acknowledged again
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_SEEN = makeMsgId(12);
      useChatStore.setState({
        messages: [
          {
            _id: M_SEEN,
            senderId: USER_A,
            receiverId: USER_B,
            receiptsTracked: true,
            deliveredAt: "2026-11-27T10:00:00.000Z",
            seenAt: "2026-11-27T10:01:00.000Z",
          },
        ],
      });

      controller.setConversation(USER_A);
      const elSeen = { id: "elSeen" };
      controller.registerElement(M_SEEN, elSeen);
      env.observers[0].trigger([{ target: elSeen, isIntersecting: true, intersectionRatio: 1 }]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0,
        "12. Already-seen message is not acknowledged again"
      );
      controller.destroy();
    }

    // 13. Disconnected socket does not block IDs & 14. Reconnect retries visible messages
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M13 = makeMsgId(13);
      useChatStore.setState({
        messages: [
          { _id: M13, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      socket.connected = false;
      controller.setConversation(USER_A);
      const el13 = { id: "el13" };
      controller.registerElement(M13, el13);

      // Visible while disconnected
      env.observers[0].trigger([{ target: el13, isIntersecting: true, intersectionRatio: 0.9 }]);
      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0 &&
          controller._state.inFlightIds.size === 0 &&
          controller._state.confirmedIds.size === 0,
        "C1. Disconnected socket does not emit or mark IDs in-flight/confirmed"
      );

      // Socket reconnects while conversation remains open
      socket.connected = true;
      socket.trigger("connect");

      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        seenEmits.length === 1 && seenEmits[0].payload.messageIds[0] === M13,
        "C2. Reconnect retries still-visible unconfirmed message"
      );
      controller.destroy();
    }

    // 15. In-flight prevents duplicate emissions; deliveredAt-only does NOT confirm; seenAt confirms; reconnect does NOT retry confirmed
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M14 = makeMsgId(14);
      useChatStore.setState({
        messages: [
          { _id: M14, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      useChatStore.getState().subscribeToMessages();
      controller.setConversation(USER_A);
      const el14 = { id: "el14" };
      controller.registerElement(M14, el14);

      // Emitted -> in-flight
      env.observers[0].trigger([{ target: el14, isIntersecting: true, intersectionRatio: 0.8 }]);
      // Repeated observer callback before server confirmation
      env.observers[0].trigger([{ target: el14, isIntersecting: false, intersectionRatio: 0 }]);
      env.observers[0].trigger([{ target: el14, isIntersecting: true, intersectionRatio: 0.8 }]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 1 &&
          controller._state.inFlightIds.has(M14) &&
          !controller._state.confirmedIds.has(M14),
        "C3. In-flight IDs prevent duplicate emissions before server confirmation"
      );

      // deliveredAt-only update must NOT confirm seen
      socket.trigger("message:status_update", {
        updates: [{ messageId: M14, deliveredAt: "2026-11-27T10:00:00.000Z", seenAt: null }],
      });
      assert(
        controller._state.inFlightIds.has(M14) && !controller._state.confirmedIds.has(M14),
        "C5. deliveredAt-only update does not confirm seen"
      );

      // seenAt update confirms ID and clears in-flight
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M14,
            deliveredAt: "2026-11-27T10:00:00.000Z",
            seenAt: "2026-11-27T10:01:00.000Z",
          },
        ],
      });
      assert(
        !controller._state.inFlightIds.has(M14) && controller._state.confirmedIds.has(M14),
        "C4. seenAt server update confirms ID and removes it from in-flight"
      );

      // Reconnect must NOT re-emit already-confirmed ID
      socket.trigger("connect");
      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 1,
        "C4/C7. Reconnect does not re-emit server-confirmed ID"
      );

      useChatStore.getState().unsubscribeFromMessages();
      controller.destroy();
    }

    // 16. Failed/unavailable markMessagesSeen does not mark IDs in-flight or confirmed
    {
      const { env, controller } = setup(USER_B, { _id: USER_A });
      const M15 = makeMsgId(15);
      useChatStore.setState({
        messages: [
          { _id: M15, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      const customCtrl = createStoreController(env, {
        onMarkSeen: () => [], // simulates early return / failed emit
      });
      customCtrl.setConversation(USER_A);
      const el15 = { id: "el15" };
      customCtrl.registerElement(M15, el15);
      env.observers[0].trigger([{ target: el15, isIntersecting: true, intersectionRatio: 1 }]);

      assert(
        customCtrl._state.inFlightIds.size === 0 && customCtrl._state.confirmedIds.size === 0,
        "C6. Unavailable/empty markMessagesSeen return does not record IDs as in-flight or confirmed"
      );
      customCtrl.destroy();
      controller.destroy();
    }

    // 17. Reconnect listener registered once and cleaned up
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      controller.setConversation(USER_A);
      assert(
        (socket.listeners.get("connect") || []).length === 1,
        "C8. Reconnect listener registered once for active conversation"
      );

      // Switching to AI cleans up reconnect listener
      controller.setConversation("tuesday-ai-companion", null, { isAi: true });
      assert(
        (socket.listeners.get("connect") || []).length === 0,
        "C8. Reconnect listener cleaned up when leaving conversation"
      );

      controller.setConversation(USER_A);
      assert(
        (socket.listeners.get("connect") || []).length === 1,
        "C8. Reconnect listener re-attached for new conversation"
      );
      controller.destroy();
      assert(
        (socket.listeners.get("connect") || []).length === 0,
        "C8. Reconnect listener cleaned up on destroy()"
      );
    }

    // 18. Stable registration does not churn & unmount unregisters element
    {
      const { env, controller } = setup(USER_B, { _id: USER_A });
      const M16 = makeMsgId(16);
      controller.setConversation(USER_A);
      const obs = env.observers[0];
      const el16 = { id: "el16" };

      controller.registerElement(M16, el16);
      controller.registerElement(M16, el16); // same element on re-render
      controller.registerElement(M16, el16);

      assert(
        obs.observeCalls === 1 && obs.unobserveCalls === 0,
        "C9. Re-registering same element does not churn observe/unobserve"
      );

      controller.registerElement(M16, null); // unmount cleanup
      assert(
        obs.unobserveCalls === 1 && !controller._state.observedElements.has(M16),
        "C10. Unregistering with null unobserved and removed element"
      );
      controller.destroy();
    }

    // 19. Tall messages: area coverage >= 50% qualifies; < 50% area (even with >50% height) or horizontally clipped does not; missing/zero rootBounds guarded
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_TALL_OK = makeMsgId(17);
      const M_TALL_LOW_AREA = makeMsgId(18);
      const M_TALL_CLIPPED = makeMsgId(19);
      const M_ZERO_ROOT = makeMsgId(20);

      useChatStore.setState({
        messages: [
          { _id: M_TALL_OK, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M_TALL_LOW_AREA, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M_TALL_CLIPPED, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M_ZERO_ROOT, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A);
      const elOk = { id: "elOk" };
      const elLowArea = { id: "elLowArea" };
      const elClipped = { id: "elClipped" };
      const elZeroRoot = { id: "elZeroRoot" };

      controller.registerElement(M_TALL_OK, elOk);
      controller.registerElement(M_TALL_LOW_AREA, elLowArea);
      controller.registerElement(M_TALL_CLIPPED, elClipped);
      controller.registerElement(M_ZERO_ROOT, elZeroRoot);

      // Root = 500x400 (area = 200,000; 50% = 100,000)
      env.observers[0].trigger([
        {
          target: elOk,
          isIntersecting: true,
          intersectionRatio: 0.25,
          boundingClientRect: { width: 400, height: 1000 },
          rootBounds: { width: 500, height: 400 },
          intersectionRect: { width: 400, height: 250 }, // 100,000 / 200,000 = 0.50 -> qualifies
        },
        {
          target: elLowArea,
          isIntersecting: true,
          intersectionRatio: 0.25,
          boundingClientRect: { width: 300, height: 1000 },
          rootBounds: { width: 500, height: 400 },
          intersectionRect: { width: 300, height: 250 }, // height 250/400 (62.5% > 50%), but area 75,000/200,000 = 0.375 < 0.5 -> ineligible
        },
        {
          target: elClipped,
          isIntersecting: true,
          intersectionRatio: 0.15,
          boundingClientRect: { width: 400, height: 1000 },
          rootBounds: { width: 500, height: 400 },
          intersectionRect: { width: 200, height: 300 }, // horizontally clipped: 60,000 / 200,000 = 0.30 < 0.5 -> ineligible
        },
        {
          target: elZeroRoot,
          isIntersecting: true,
          intersectionRatio: 0.25,
          boundingClientRect: { width: 400, height: 1000 },
          rootBounds: { width: 0, height: 400 },
          intersectionRect: { width: 400, height: 300 }, // zero rootBounds -> ineligible
        },
      ]);

      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        seenEmits.length === 1 &&
          seenEmits[0].payload.messageIds.length === 1 &&
          seenEmits[0].payload.messageIds[0] === M_TALL_OK,
        "C11/C12. Tall message >=50% viewport area qualifies; <50% area, horizontally clipped, and zero-rootBounds do not"
      );
      controller.destroy();
    }

    // 20. Legacy untracked messages (receiptsTracked absent/false) are never marked seen via IntersectionObserver
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_LEG = makeMsgId(21);
      useChatStore.setState({
        messages: [
          { _id: M_LEG, senderId: USER_A, receiverId: USER_B, deliveredAt: null, seenAt: null },
        ],
      });

      controller.setConversation(USER_A);
      const elLeg = { id: "elLeg" };
      controller.registerElement(M_LEG, elLeg);
      env.observers[0].trigger([{ target: elLeg, isIntersecting: true, intersectionRatio: 1 }]);

      assert(
        socket.emitted.filter((e) => e.event === "message:seen_bulk").length === 0,
        "20. Legacy untracked message at 100% visibility is never acknowledged as seen"
      );
      controller.destroy();
    }

    // 21. Initial positioning runs before IntersectionObserver is enabled; off-screen older messages stay unseen until scrolled into view
    {
      const { socket, env, controller } = setup(USER_B, { _id: USER_A });
      const M_OLDER_TOP = makeMsgId(22);
      const M_LATEST_BOTTOM = makeMsgId(23);
      useChatStore.setState({
        messages: [
          { _id: M_OLDER_TOP, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M_LATEST_BOTTOM, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      const container = { scrollTop: 0, scrollHeight: 2000 };
      const elTop = { id: "elTop" };
      const elBottom = { id: "elBottom" };
      controller.registerElement(M_OLDER_TOP, elTop);
      controller.registerElement(M_LATEST_BOTTOM, elBottom);

      let queuedFrame = null;
      let positionedConv = null;
      const timeline = [];
      const cleanup = coordinateInitialPositionAndVisibility({
        container,
        conversationId: USER_A,
        isAi: false,
        controller,
        onPositioned: (cid) => {
          positionedConv = cid;
          timeline.push(`positioned:${container.scrollTop}`);
        },
        raf: (cb) => {
          queuedFrame = cb;
          return 1;
        },
        cancelRaf: () => {
          queuedFrame = null;
        },
      });

      assert(
        container.scrollTop === 2000 && env.observers.length === 0,
        "21. Container jumps immediately to bottom (scrollTop=scrollHeight) BEFORE observer is created"
      );

      // Run rAF frame -> enables observer at bottom
      queuedFrame();
      assert(
        positionedConv === USER_A &&
          timeline[0] === "positioned:2000" &&
          env.observers.length === 1,
        "21. Observer is enabled only after initial bottom positioning completes"
      );

      // At bottom: only M_LATEST_BOTTOM is in viewport, M_OLDER_TOP is off-screen
      env.observers[0].trigger([
        { target: elTop, isIntersecting: false, intersectionRatio: 0 },
        { target: elBottom, isIntersecting: true, intersectionRatio: 1 },
      ]);

      const afterOpenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        afterOpenEmits.length === 1 &&
          afterOpenEmits[0].payload.messageIds.length === 1 &&
          afterOpenEmits[0].payload.messageIds[0] === M_LATEST_BOTTOM,
        "21. Merely opening conversation marks only bottom visible message seen, leaving off-screen older message unseen"
      );

      // User scrolls up -> M_OLDER_TOP enters viewport
      env.observers[0].trigger([
        { target: elTop, isIntersecting: true, intersectionRatio: 0.75 },
      ]);
      const afterScrollEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(
        afterScrollEmits.length === 2 &&
          afterScrollEmits[1].payload.messageIds[0] === M_OLDER_TOP,
        "21. Scrolling older message into view subsequently marks it seen"
      );

      cleanup();
      controller.destroy();
    }
  } finally {
    axiosInstance.get = origAxiosGet;
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test suite crashed:", err);
  process.exit(1);
});
