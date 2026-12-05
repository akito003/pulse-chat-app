/**
 * Automated Verification Suite for Multi-Tab Unread Badge Synchronization
 * Tests useChatStore unread tracking, Socket.IO message:status_update sync,
 * BroadcastChannel cross-tab clearing, race conditions, and auth cleanup.
 */

import { useChatStore } from "../src/store/useChatStore.js";
import { useAuthStore } from "../src/store/useAuthStore.js";
import { axiosInstance } from "../src/lib/axios.js";

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";
const TUESDAY_AI_ID = "tuesday-ai-companion";

function makeMsgId(n) {
  return `6800000000000000000000${n.toString(16).padStart(2, "0")}`;
}

function createMockSocket() {
  const listeners = new Map();
  const emitted = [];

  return {
    id: "mock-socket-unread",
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
      listeners.set(
        event,
        fns.filter((registered) => registered !== fn)
      );
    },
    emit(event, payload) {
      emitted.push({ event, payload });
    },
    disconnect() {
      this.connected = false;
    },
    trigger(event, payload) {
      const fns = listeners.get(event) || [];
      for (const fn of fns) fn(payload);
    },
  };
}

function createMockBroadcastChannelBus() {
  const channelsByName = new Map();
  const postedLog = [];

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.closed = false;
      this._listeners = new Set();
      this.onmessage = null;
      if (!channelsByName.has(name)) {
        channelsByName.set(name, new Set());
      }
      channelsByName.get(name).add(this);
    }

    addEventListener(type, fn) {
      if (type === "message" && typeof fn === "function") {
        this._listeners.add(fn);
      }
    }

    removeEventListener(type, fn) {
      if (type === "message") {
        this._listeners.delete(fn);
      }
    }

    postMessage(data) {
      if (this.closed) {
        throw new Error("Channel is closed");
      }
      postedLog.push({ channel: this.name, sender: this, data });
      const peers = channelsByName.get(this.name);
      if (!peers) return;
      for (const peer of peers) {
        if (peer === this || peer.closed) continue;
        const event = { data };
        for (const fn of peer._listeners) fn(event);
        if (typeof peer.onmessage === "function") peer.onmessage(event);
      }
    }

    close() {
      this.closed = true;
      const peers = channelsByName.get(this.name);
      if (peers) peers.delete(this);
    }
  }

  return {
    MockBroadcastChannel,
    channelsByName,
    postedLog,
    clearLog() {
      postedLog.length = 0;
    },
    getOpenCount(name = "pulse-unread-sync") {
      return channelsByName.get(name)?.size || 0;
    },
  };
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: MULTI-TAB UNREAD SYNC STORE SUITE");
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
  const origBroadcastChannel = globalThis.BroadcastChannel;

  function resetStores(authUserId = USER_B, mockSocket = createMockSocket()) {
    useChatStore.getState().unsubscribeFromMessages();
    useAuthStore.setState({
      authUser: null,
      socket: null,
      onlineUsers: [],
    });
    useChatStore.setState({
      messages: [],
      users: [],
      selectedUser: null,
      unreadCounts: {},
      processedMessageIds: new Set(),
      typingUsers: {},
    });
    if (authUserId) {
      useAuthStore.setState({
        authUser: { _id: authUserId, fullName: `User ${authUserId.slice(-1)}` },
        socket: mockSocket,
      });
    }
    return mockSocket;
  }

  try {
    // 1 & 2 & 3 & 4 & 5: Incoming increment, outgoing exclusion, duplicate protection, delivery-only no-op, partial/full seen updates, duplicate seen idempotency
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const M1 = makeMsgId(1);
      const M2 = makeMsgId(2);
      const M_OUT = makeMsgId(3);

      // Outgoing message does not increment unread count
      socket.trigger("newMessage", {
        _id: M_OUT,
        senderId: USER_B,
        receiverId: USER_A,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        (useChatStore.getState().unreadCounts[USER_A] || 0) === 0,
        "1. Outgoing message does not increment unread count"
      );

      // Two incoming messages increment unread count to 2; duplicate newMessage ignored
      socket.trigger("newMessage", {
        _id: M1,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      socket.trigger("newMessage", {
        _id: M1,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      socket.trigger("newMessage", {
        _id: M2,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 2,
        "1. Two incoming messages increment unread count to 2 (duplicate newMessage ignored)"
      );

      // Delivery-only status_update never decrements unread count
      socket.trigger("message:status_update", {
        updates: [
          { messageId: M1, deliveredAt: "2026-12-05T10:00:00.000Z", seenAt: null },
          { messageId: M2, deliveredAt: "2026-12-05T10:00:01.000Z", seenAt: null },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 2,
        "2. Delivery-only updates do not decrement unread count"
      );

      // Seen confirmation listener also fires when recipient receives seenAt update
      const confirmedIds = [];
      const unsubSeen = useChatStore
        .getState()
        .subscribeToSeenConfirmations((ids) => confirmedIds.push(...ids));

      // One Seen update changes 2 -> 1
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M1,
            deliveredAt: "2026-12-05T10:00:00.000Z",
            seenAt: "2026-12-05T10:01:00.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1 &&
          confirmedIds.includes(M1),
        "3/13. First Seen update decrements unread count 2 -> 1 and notifies seenConfirmationListeners"
      );

      // Duplicate Seen update for M1 is idempotent (stays 1)
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M1,
            deliveredAt: "2026-12-05T10:00:00.000Z",
            seenAt: "2026-12-05T10:01:00.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1,
        "5. Duplicate Seen update never double-decrements"
      );

      // Second Seen update changes 1 -> 0
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M2,
            deliveredAt: "2026-12-05T10:00:01.000Z",
            seenAt: "2026-12-05T10:02:00.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0,
        "4. Second Seen update decrements unread count 1 -> 0"
      );

      // Re-sending Seen update when already 0 never goes negative
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M2,
            deliveredAt: "2026-12-05T10:00:01.000Z",
            seenAt: "2026-12-05T10:02:00.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0,
        "5. Extra duplicate Seen update leaves unread count at 0"
      );
      unsubSeen();
    }

    // 6. Seen update arriving before newMessage does not create false unread count
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const M_EARLY = makeMsgId(10);
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M_EARLY,
            deliveredAt: "2026-12-05T10:05:00.000Z",
            seenAt: "2026-12-05T10:05:05.000Z",
          },
        ],
      });
      socket.trigger("newMessage", {
        _id: M_EARLY,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });

      assert(
        (useChatStore.getState().unreadCounts[USER_A] || 0) === 0,
        "6. Seen update arriving before newMessage hydrates seenAt and prevents false unread increment"
      );
    }

    // 7 & 8 & 9: Opening conversation clears + broadcasts minimal payload; other tab clears; Seen after BroadcastChannel stays 0; wrong-user & self-echo ignored
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const otherTabChannel = new bus.MockBroadcastChannel("pulse-unread-sync");
      const receivedByOtherTab = [];
      otherTabChannel.addEventListener("message", (e) => receivedByOtherTab.push(e.data));

      const M1 = makeMsgId(20);
      const M2 = makeMsgId(21);
      socket.trigger("newMessage", {
        _id: M1,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      socket.trigger("newMessage", {
        _id: M2,
        senderId: USER_C,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1 &&
          useChatStore.getState().unreadCounts[USER_C] === 1,
        "7. Setup: unread counts accumulated for USER_A and USER_C"
      );

      // Open USER_A locally -> clears USER_A locally and broadcasts conversation:cleared
      useChatStore.getState().setSelectedUser({ _id: USER_A, fullName: "User A" });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0 &&
          receivedByOtherTab.length === 1 &&
          receivedByOtherTab[0].type === "conversation:cleared" &&
          receivedByOtherTab[0].authUserId === USER_B &&
          receivedByOtherTab[0].peerId === USER_A &&
          !("text" in receivedByOtherTab[0]) &&
          !("messageId" in receivedByOtherTab[0]) &&
          !("messageIds" in receivedByOtherTab[0]) &&
          !("token" in receivedByOtherTab[0]),
        "7. setSelectedUser clears local unread state and broadcasts minimal conversation:cleared event"
      );

      // Same tabId self-echo is ignored even if a channel loops messages back
      const selfEchoTabId = receivedByOtherTab[0].tabId;
      useChatStore.setState({ unreadCounts: { ...useChatStore.getState().unreadCounts, [USER_A]: 3 } });
      otherTabChannel.postMessage({
        type: "conversation:cleared",
        authUserId: USER_B,
        peerId: USER_A,
        tabId: selfEchoTabId,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 3,
        "7. BroadcastChannel ignores self-originated tabId echoes"
      );

      // getMessages also clears active unread count and broadcasts conversation:cleared
      axiosInstance.get = async () => ({ data: [] });
      await useChatStore.getState().getMessages(USER_A);
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0 &&
          receivedByOtherTab.length === 2 &&
          receivedByOtherTab[1].type === "conversation:cleared" &&
          receivedByOtherTab[1].peerId === USER_A,
        "7. getMessages clears active unread state and broadcasts conversation:cleared"
      );

      // Incoming message for currently open USER_A keeps unread 0
      socket.trigger("newMessage", {
        _id: makeMsgId(22),
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0,
        "7. Incoming message for currently open conversation keeps unread count at 0"
      );

      // Simulated Tab 1 opens USER_C -> BroadcastChannel clears USER_C in Tab 2 (this store)
      otherTabChannel.postMessage({
        type: "conversation:cleared",
        authUserId: USER_B,
        peerId: USER_C,
        tabId: "remote-tab-1",
      });
      assert(
        useChatStore.getState().unreadCounts[USER_C] === 0,
        "8. BroadcastChannel conversation:cleared event clears unread count in receiving tab"
      );

      // Seen update arriving AFTER BroadcastChannel clear leaves unread at 0
      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M2,
            deliveredAt: "2026-12-05T10:10:00.000Z",
            seenAt: "2026-12-05T10:10:05.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_C] === 0,
        "8. Seen update arriving after BroadcastChannel clear keeps unread count at 0"
      );

      // BroadcastChannel event for another authenticated user is ignored
      const M3 = makeMsgId(23);
      useChatStore.getState().setSelectedUser(null);
      socket.trigger("newMessage", {
        _id: M3,
        senderId: USER_C,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      otherTabChannel.postMessage({
        type: "conversation:cleared",
        authUserId: USER_A, // different auth user!
        peerId: USER_C,
        tabId: "remote-tab-2",
      });
      assert(
        useChatStore.getState().unreadCounts[USER_C] === 1,
        "9. BroadcastChannel event for another authenticated user is ignored"
      );

      otherTabChannel.close();
    }

    // Race: Conversation switch while getMessages is pending & stale response & socket reconnect
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const M_C1 = makeMsgId(30);
      socket.trigger("newMessage", {
        _id: M_C1,
        senderId: USER_C,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });

      let resolveFirst;
      const firstPromise = new Promise((res) => {
        resolveFirst = res;
      });
      axiosInstance.get = async (url) => {
        if (url === `/messages/${USER_C}`) return firstPromise;
        return { data: [] };
      };

      const pendingGetC = useChatStore.getState().getMessages(USER_C);
      // Switch to USER_A while USER_C fetch is still pending
      useChatStore.getState().setSelectedUser({ _id: USER_A, fullName: "User A" });
      await useChatStore.getState().getMessages(USER_A);

      // Another message from USER_C arrives after switching away from USER_C
      const M_C2 = makeMsgId(31);
      socket.trigger("newMessage", {
        _id: M_C2,
        senderId: USER_C,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });

      // Stale USER_C REST response resolves now; must NOT clear USER_C's new unread count
      resolveFirst({ data: [{ _id: M_C1, senderId: USER_C, receiverId: USER_B, text: "old" }] });
      await pendingGetC;

      assert(
        useChatStore.getState().unreadCounts[USER_C] === 2 &&
          useChatStore.getState().selectedUser?._id === USER_A,
        "Race: Stale getMessages response after conversation switch does not corrupt unreadCounts"
      );

      // Socket reconnect event resets delivery ack tracking without losing unread counts
      socket.trigger("connect");
      assert(
        useChatStore.getState().unreadCounts[USER_C] === 2,
        "Race: Socket reconnect without reload preserves pending unread counts"
      );
    }

    // 10. Tuesday AI never receives unread counts or BroadcastChannel clears
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const observerChannel = new bus.MockBroadcastChannel("pulse-unread-sync");
      const emittedEvents = [];
      observerChannel.addEventListener("message", (e) => emittedEvents.push(e.data));

      socket.trigger("newMessage", {
        _id: makeMsgId(40),
        senderId: TUESDAY_AI_ID,
        receiverId: USER_B,
        isAi: true,
        text: "Hello from Tuesday",
      });
      useChatStore.getState().setSelectedUser({
        _id: TUESDAY_AI_ID,
        fullName: "Tuesday",
        isAi: true,
      });

      assert(
        useChatStore.getState().unreadCounts[TUESDAY_AI_ID] === undefined &&
          emittedEvents.length === 0,
        "10. Tuesday AI never receives unread counts and never broadcasts conversation:cleared"
      );
      observerChannel.close();
    }

    // 11. Logout, account switching, channel listener deduplication, and cleanup on unsubscribe
    {
      const bus = createMockBroadcastChannelBus();
      globalThis.BroadcastChannel = bus.MockBroadcastChannel;
      const socket = resetStores(USER_B);

      useChatStore.getState().subscribeToMessages();
      useChatStore.getState().subscribeToMessages(); // repeated subscribe must not open duplicate channel
      assert(
        bus.getOpenCount() === 1,
        "11. Repeated subscribeToMessages opens exactly one BroadcastChannel instance"
      );

      const M_LOGOUT = makeMsgId(50);
      socket.trigger("newMessage", {
        _id: M_LOGOUT,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1,
        "11. Setup: unread tracked before logout/account switch"
      );

      // Account switch while channel event is in flight
      const senderChan = new bus.MockBroadcastChannel("pulse-unread-sync");
      useAuthStore.setState({ authUser: { _id: USER_C, fullName: "User C" } });
      // Stale channel clear targeting USER_B must not affect USER_C
      useChatStore.setState({ unreadCounts: { [USER_A]: 1 } });
      senderChan.postMessage({
        type: "conversation:cleared",
        authUserId: USER_B,
        peerId: USER_A,
        tabId: "remote-switch-tab",
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1,
        "11. Account switch ignores in-flight BroadcastChannel event from previous user"
      );

      // Logout clears unread tracking & closes BroadcastChannel
      useAuthStore.getState().clearAuth();
      assert(
        bus.getOpenCount() === 1 && // only senderChan remains open
          Object.keys(useChatStore.getState().unreadCounts).length === 0,
        "11. clearAuth clears unreadCounts and closes store BroadcastChannel"
      );
      senderChan.close();

      // Re-login as USER_B and re-send M_LOGOUT status update -> unread state from prior session must be gone
      const socket2 = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();
      useChatStore.getState().setSelectedUser(null);
      useChatStore.setState({ unreadCounts: { [USER_A]: 2 } });
      // Old M_LOGOUT was cleared from unreadMessageIdsByPeer on logout, so Seen update for M_LOGOUT must not touch unrelated unreadCounts
      socket2.trigger("message:status_update", {
        updates: [
          {
            messageId: M_LOGOUT,
            deliveredAt: "2026-12-05T11:00:00.000Z",
            seenAt: "2026-12-05T11:00:01.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 2,
        "11. Logout cleared prior unreadMessageIdsByPeer tracking set"
      );

      useChatStore.getState().unsubscribeFromMessages();
      assert(
        bus.getOpenCount() === 0,
        "11. unsubscribeFromMessages closes BroadcastChannel cleanly"
      );
    }

    // 12. BroadcastChannel unavailable or throwing does not break store or Socket.IO Seen sync
    {
      globalThis.BroadcastChannel = undefined;
      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();

      const M_NO_BC = makeMsgId(60);
      socket.trigger("newMessage", {
        _id: M_NO_BC,
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 1,
        "12. Unread tracking works when BroadcastChannel is undefined"
      );

      socket.trigger("message:status_update", {
        updates: [
          {
            messageId: M_NO_BC,
            deliveredAt: "2026-12-05T12:00:00.000Z",
            seenAt: "2026-12-05T12:00:05.000Z",
          },
        ],
      });
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0,
        "12. Socket.IO Seen synchronization clears unread count when BroadcastChannel is unavailable"
      );

      // Throwing BroadcastChannel constructor also fails safely
      globalThis.BroadcastChannel = class ThrowingBroadcastChannel {
        constructor() {
          throw new Error("BroadcastChannel disabled by policy");
        }
      };
      resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();
      useChatStore.getState().setSelectedUser({ _id: USER_A, fullName: "User A" });
      useChatStore.getState().unsubscribeFromMessages();
      assert(
        useChatStore.getState().unreadCounts[USER_A] === 0,
        "12. Throwing BroadcastChannel constructor does not crash store actions"
      );
    }
  } finally {
    useChatStore.getState().unsubscribeFromMessages();
    axiosInstance.get = origAxiosGet;
    globalThis.BroadcastChannel = origBroadcastChannel;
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
