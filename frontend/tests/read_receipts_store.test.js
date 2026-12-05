/**
 * Automated Verification Suite for Frontend Read Receipts Store (Phase 3)
 * Tests actual useChatStore behavior with mock socket and axiosInstance.get.
 */

import { execFileSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { useChatStore } from "../src/store/useChatStore.js";
import { useAuthStore } from "../src/store/useAuthStore.js";
import { axiosInstance } from "../src/lib/axios.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";

function makeMsgId(n) {
  return `6600000000000000000000${n.toString(16).padStart(2, "0")}`;
}

function makeLargeMsgId(n) {
  return `67000000000000000000${n.toString(16).padStart(4, "0")}`;
}

function createMockSocket() {
  const listeners = new Map();
  const emitted = [];

  return {
    id: "mock-socket-1",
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

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: FRONTEND READ RECEIPTS STORE SUITE");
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
  const origAxiosPost = axiosInstance.post;

  function resetStores(authUserId = USER_A, mockSocket = createMockSocket()) {
    useAuthStore.setState({
      authUser: authUserId ? { _id: authUserId, fullName: "Test User" } : null,
      socket: mockSocket,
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
    return mockSocket;
  }

  try {
    // 1. Receipt update merges deliveredAt
    {
      const socket = resetStores(USER_A);
      const M1 = makeMsgId(1);
      const M2 = makeMsgId(2);
      useChatStore.setState({
        messages: [
          { _id: M1, senderId: USER_A, receiverId: USER_B, text: "hi", deliveredAt: null, seenAt: null },
          { _id: M2, senderId: USER_A, receiverId: USER_B, text: "other", deliveredAt: null, seenAt: null },
        ],
      });

      useChatStore.getState().subscribeToMessages();
      const tDelivered = "2026-11-27T10:00:00.000Z";
      socket.trigger("message:status_update", {
        updates: [{ messageId: M1, deliveredAt: tDelivered, seenAt: null }],
      });

      const msgs = useChatStore.getState().messages;
      assert(msgs[0].deliveredAt === tDelivered && msgs[0].text === "hi", "1. Receipt update merges deliveredAt and preserves message fields");
      assert(msgs[1].deliveredAt === null && msgs[1].seenAt === null, "5. Unrelated message remains unchanged");
    }

    // 2. Receipt update merges seenAt & 3. Existing timestamps not overwritten by null or older values & 4. Duplicate events harmless
    {
      const socket = resetStores(USER_A);
      const M1 = makeMsgId(1);
      const tDelivered = "2026-11-27T10:00:00.000Z";
      const tSeen = "2026-11-27T10:05:00.000Z";
      const tOlder = "2026-11-27T09:50:00.000Z";

      useChatStore.setState({
        messages: [
          { _id: M1, senderId: USER_A, receiverId: USER_B, text: "hi", deliveredAt: tDelivered, seenAt: null },
        ],
      });
      useChatStore.getState().subscribeToMessages();

      socket.trigger("message:status_update", {
        updates: [{ messageId: M1, deliveredAt: null, seenAt: tSeen }],
      });
      let m = useChatStore.getState().messages[0];
      assert(m.deliveredAt === tDelivered && m.seenAt === tSeen, "2/3. Receipt merges seenAt without overwriting deliveredAt with null");

      // Older timestamp + duplicate event
      socket.trigger("message:status_update", {
        updates: [{ messageId: M1, deliveredAt: tOlder, seenAt: tOlder }],
      });
      socket.trigger("message:status_update", {
        updates: [{ messageId: M1, deliveredAt: tDelivered, seenAt: tSeen }],
      });
      // Unloaded message ID should not throw
      socket.trigger("message:status_update", {
        updates: [{ messageId: makeMsgId(99), deliveredAt: tDelivered, seenAt: tSeen }],
      });
      m = useChatStore.getState().messages[0];
      assert(m.deliveredAt === tDelivered && m.seenAt === tSeen, "3/4. Older/duplicate/unloaded receipt updates are harmless");
    }

    // 6. Incoming Socket.IO message triggers delivery ack & 7. Outgoing does not
    {
      const socket = resetStores(USER_B);
      useChatStore.setState({ selectedUser: { _id: USER_A, fullName: "User A" } });
      useChatStore.getState().subscribeToMessages();

      const M_IN = makeMsgId(10);
      const M_OUT = makeMsgId(11);

      socket.trigger("newMessage", {
        _id: M_IN,
        senderId: USER_A,
        receiverId: USER_B,
        text: "incoming",
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });

      socket.trigger("newMessage", {
        _id: M_OUT,
        senderId: USER_B,
        receiverId: USER_A,
        text: "outgoing from another tab",
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: null,
      });

      const deliveredEmits = socket.emitted.filter((e) => e.event === "message:delivered");
      assert(
        deliveredEmits.length === 1 && deliveredEmits[0].payload.messageId === M_IN,
        "6/7. Incoming Socket.IO message triggers message:delivered; outgoing does not"
      );
    }

    // 8. REST history triggers delivery ack for undelivered incoming & 9. Already-delivered not acked & repeated load deduped
    {
      const socket = resetStores(USER_B);
      useChatStore.setState({ selectedUser: { _id: USER_A, fullName: "User A" } });

      const M_UNDELIVERED = makeMsgId(20);
      const M_DELIVERED = makeMsgId(21);
      const M_OWN = makeMsgId(22);

      axiosInstance.get = async () => ({
        data: [
          { _id: M_UNDELIVERED, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null },
          { _id: M_DELIVERED, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: "2026-11-27T10:00:00.000Z", seenAt: null },
          { _id: M_OWN, senderId: USER_B, receiverId: USER_A, receiptsTracked: true, deliveredAt: null, seenAt: null },
        ],
      });

      await useChatStore.getState().getMessages(USER_A);
      // Repeated history load on same socket
      await useChatStore.getState().getMessages(USER_A);

      const deliveredEmits = socket.emitted.filter((e) => e.event === "message:delivered");
      assert(
        deliveredEmits.length === 1 && deliveredEmits[0].payload.messageId === M_UNDELIVERED,
        "8/9. REST history acks undelivered incoming once, skips already-delivered and outgoing"
      );
    }

    // 10. Invalid IDs ignored & 11. Tuesday AI excluded
    {
      const socket = resetStores(USER_B);
      useChatStore.setState({
        selectedUser: { _id: "tuesday-ai-companion", isAi: true },
        messages: [
          { _id: "tuesday-ai-companion", senderId: "tuesday-ai-companion", receiverId: USER_B, isAi: true },
        ],
      });

      useChatStore.getState().handleIncomingMessage({
        _id: "invalid-id",
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
      });
      useChatStore.getState().handleIncomingMessage({
        _id: makeMsgId(30),
        senderId: "tuesday-ai-companion",
        receiverId: USER_B,
        isAi: true,
        deliveredAt: null,
      });
      useChatStore.getState().markMessagesSeen(["invalid-id", "tuesday-ai-companion", makeMsgId(30)]);

      assert(socket.emitted.length === 0, "10/11. Invalid IDs and Tuesday AI messages emit zero receipt events");
    }

    // 12. Bulk seen helper deduplicates IDs & 13. Respects batch limit of 100
    {
      const socket = resetStores(USER_B);
      const batchMessages = Array.from({ length: 120 }, (_, i) => ({
        _id: makeLargeMsgId(i + 1),
        senderId: USER_A,
        receiverId: USER_B,
        receiptsTracked: true,
        deliveredAt: "2026-11-27T10:00:00.000Z",
        seenAt: null,
      }));
      // Also include 1 already-seen and 1 outgoing message
      const alreadySeenId = makeLargeMsgId(200);
      const outgoingId = makeLargeMsgId(201);
      batchMessages.push(
        { _id: alreadySeenId, senderId: USER_A, receiverId: USER_B, deliveredAt: "2026-11-27T10:00:00.000Z", seenAt: "2026-11-27T10:01:00.000Z" },
        { _id: outgoingId, senderId: USER_B, receiverId: USER_A, deliveredAt: null, seenAt: null }
      );

      useChatStore.setState({
        selectedUser: { _id: USER_A },
        messages: batchMessages,
      });

      // Pass duplicates + already seen + outgoing
      const inputIds = [
        batchMessages[0]._id,
        batchMessages[0]._id,
        ...batchMessages.slice(0, 120).map((m) => m._id),
        alreadySeenId,
        outgoingId,
      ];

      useChatStore.getState().markMessagesSeen(inputIds);

      const seenEmits = socket.emitted.filter((e) => e.event === "message:seen_bulk");
      assert(seenEmits.length === 2, "13. 120 unique eligible IDs split into 2 batches (100 + 20)");
      assert(
        seenEmits[0].payload.messageIds.length === 100 &&
          seenEmits[1].payload.messageIds.length === 20,
        "12/13. Batches deduplicated and capped at 100"
      );
      // Verify store did NOT optimistically mutate seenAt
      assert(
        useChatStore.getState().messages[0].seenAt === null,
        "12. markMessagesSeen does not optimistically set seenAt before server confirmation"
      );
    }

    // 14. Subscription cleanup removes receipt listeners & stale socket guard
    {
      const socket1 = resetStores(USER_A);
      useChatStore.getState().subscribeToMessages();
      assert(
        (socket1.listeners.get("message:status_update") || []).length === 1,
        "14. subscribeToMessages registers 1 message:status_update listener"
      );

      // Re-subscribing does not duplicate
      useChatStore.getState().subscribeToMessages();
      assert(
        (socket1.listeners.get("message:status_update") || []).length === 1,
        "14. Re-subscribing does not duplicate message:status_update listener"
      );

      useChatStore.getState().unsubscribeFromMessages();
      assert(
        !socket1.listeners.has("message:status_update"),
        "14. unsubscribeFromMessages removes message:status_update listener"
      );

      // Stale socket guard
      const M1 = makeMsgId(50);
      useChatStore.setState({
        messages: [{ _id: M1, senderId: USER_A, receiverId: USER_B, deliveredAt: null, seenAt: null }],
      });
      const socket2 = createMockSocket();
      useAuthStore.setState({ socket: socket2 });
      useChatStore.getState().handleReceiptUpdates(
        { updates: [{ messageId: M1, deliveredAt: "2026-11-27T10:00:00.000Z", seenAt: null }] },
        socket1
      );
      assert(
        useChatStore.getState().messages[0].deliveredAt === null,
        "14. Stale socket receipt update is ignored"
      );
    }

    // 15. Early receipt update arriving before newMessage (Tab 2 race)
    {
      const socket = resetStores(USER_A);
      useChatStore.setState({ selectedUser: { _id: USER_B, fullName: "User B" } });
      useChatStore.getState().subscribeToMessages();

      const M_RACE = makeMsgId(60);
      const tDel = "2026-11-27T11:00:00.000Z";
      const tSeen = "2026-11-27T11:01:00.000Z";

      // status_update arrives BEFORE newMessage
      socket.trigger("message:status_update", {
        updates: [{ messageId: M_RACE, deliveredAt: tDel, seenAt: tSeen }],
      });

      socket.trigger("newMessage", {
        _id: M_RACE,
        senderId: USER_A,
        receiverId: USER_B,
        text: "race msg",
        deliveredAt: null,
        seenAt: null,
      });

      const msg = useChatStore.getState().messages.find((m) => m._id === M_RACE);
      assert(
        msg?.deliveredAt === tDel && msg?.seenAt === tSeen,
        "15. Receipt update arriving before newMessage is preserved on message insertion"
      );
    }

    // 16. Early receipt update arriving before sendMessage HTTP 201 resolves (Tab 1 race)
    {
      const socket = resetStores(USER_A);
      useChatStore.setState({ selectedUser: { _id: USER_B, fullName: "User B" } });
      useChatStore.getState().subscribeToMessages();

      const M_SEND = makeMsgId(61);
      const tDel = "2026-11-27T11:02:00.000Z";
      const tSeen = "2026-11-27T11:03:00.000Z";

      let resolvePost;
      axiosInstance.post = () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        });

      const sendPromise = useChatStore.getState().sendMessage({ text: "hello" });

      // Receipt arrives while POST is still in flight
      socket.trigger("message:status_update", {
        updates: [{ messageId: M_SEND, deliveredAt: tDel, seenAt: null }],
      });
      socket.trigger("message:status_update", {
        updates: [{ messageId: M_SEND, deliveredAt: null, seenAt: tSeen }],
      });

      resolvePost({
        data: {
          _id: M_SEND,
          senderId: USER_A,
          receiverId: USER_B,
          text: "hello",
          deliveredAt: null,
          seenAt: null,
        },
      });
      await sendPromise;

      const msg = useChatStore.getState().messages.find((m) => m._id === M_SEND);
      assert(
        msg?.deliveredAt === tDel && msg?.seenAt === tSeen,
        "16. Receipt updates arriving before sendMessage HTTP response survive insertion"
      );
    }

    // 17. Multiple updates in different orders (seen before delivered, older ignored)
    {
      const socket = resetStores(USER_A);
      useChatStore.setState({ selectedUser: { _id: USER_B } });
      useChatStore.getState().subscribeToMessages();

      const M_ORDER = makeMsgId(62);
      const tDel = "2026-11-27T11:10:00.000Z";
      const tSeen = "2026-11-27T11:15:00.000Z";
      const tOlder = "2026-11-27T11:05:00.000Z";

      socket.trigger("message:status_update", {
        updates: [{ messageId: M_ORDER, deliveredAt: tDel, seenAt: tSeen }],
      });
      socket.trigger("message:status_update", {
        updates: [{ messageId: M_ORDER, deliveredAt: tOlder, seenAt: null }],
      });

      socket.trigger("newMessage", {
        _id: M_ORDER,
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
        seenAt: null,
      });

      const msg = useChatStore.getState().messages.find((m) => m._id === M_ORDER);
      assert(
        msg?.deliveredAt === tDel && msg?.seenAt === tSeen,
        "17. Out-of-order/older pending updates never overwrite newer timestamps"
      );
    }

    // 18. Pending map bounded eviction at 200 entries
    {
      const socket = resetStores(USER_A);
      useChatStore.setState({ selectedUser: { _id: USER_B } });
      useChatStore.getState().subscribeToMessages();

      const tDel = "2026-11-27T12:00:00.000Z";
      const updates = Array.from({ length: 201 }, (_, i) => ({
        messageId: makeLargeMsgId(i + 1),
        deliveredAt: tDel,
        seenAt: null,
      }));
      // Send first 150, then remaining 51
      socket.trigger("message:status_update", { updates: updates.slice(0, 150) });
      socket.trigger("message:status_update", { updates: updates.slice(150) });

      // Entry #1 should have been evicted; entry #201 should be retained
      socket.trigger("newMessage", {
        _id: updates[0].messageId,
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
        seenAt: null,
      });
      socket.trigger("newMessage", {
        _id: updates[200].messageId,
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
        seenAt: null,
      });

      const msgs = useChatStore.getState().messages;
      const first = msgs.find((m) => m._id === updates[0].messageId);
      const last = msgs.find((m) => m._id === updates[200].messageId);
      assert(
        first?.deliveredAt === null && last?.deliveredAt === tDel,
        "18. Pending receipt map evicts oldest entry beyond 200 cap"
      );
    }

    // 19. Account switching and logout clear pending receipts
    {
      const socket = resetStores(USER_A);
      useChatStore.getState().subscribeToMessages();

      const M_LEAK = makeMsgId(70);
      socket.trigger("message:status_update", {
        updates: [{ messageId: M_LEAK, deliveredAt: "2026-11-27T12:10:00.000Z", seenAt: null }],
      });

      // Logout (authUser -> null) then switch to USER_B
      useAuthStore.setState({ authUser: null });
      useAuthStore.setState({ authUser: { _id: USER_B, fullName: "User B" } });
      useChatStore.setState({ selectedUser: { _id: USER_A } });

      socket.trigger("newMessage", {
        _id: M_LEAK,
        senderId: USER_B,
        receiverId: USER_A,
        deliveredAt: null,
        seenAt: null,
      });

      const msg = useChatStore.getState().messages.find((m) => m._id === M_LEAK);
      assert(
        msg?.deliveredAt === null,
        "19. Logout and account switching clear pending receipts"
      );
    }

    // 20. In-place socket reconnect resets ack deduplication & no duplicate connect listeners
    {
      const socket = resetStores(USER_B);
      const externalConnectCalls = [];
      const externalConnectFn = () => externalConnectCalls.push(true);
      socket.on("connect", externalConnectFn);

      useChatStore.setState({ selectedUser: { _id: USER_A } });
      useChatStore.getState().subscribeToMessages();
      useChatStore.getState().subscribeToMessages(); // re-subscribe must not duplicate connect listener

      assert(
        (socket.listeners.get("connect") || []).length === 2,
        "20. Exactly 1 store connect listener registered alongside external listener"
      );

      const M_RECONN = makeMsgId(80);
      axiosInstance.get = async () => ({
        data: [{ _id: M_RECONN, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null }],
      });

      await useChatStore.getState().getMessages(USER_A);
      await useChatStore.getState().getMessages(USER_A);
      assert(
        socket.emitted.filter((e) => e.event === "message:delivered").length === 1,
        "20. Repeated REST loads on same connection emit once"
      );

      // Simulate in-place reconnect on same socket object
      socket.trigger("connect");
      assert(externalConnectCalls.length === 1, "20. External connect listener preserved");

      await useChatStore.getState().getMessages(USER_A);
      assert(
        socket.emitted.filter((e) => e.event === "message:delivered").length === 2,
        "20. In-place socket connect event resets delivery ack deduplication"
      );

      useChatStore.getState().unsubscribeFromMessages();
      assert(
        (socket.listeners.get("connect") || []).length === 1 &&
          socket.listeners.get("connect")[0] === externalConnectFn,
        "20. unsubscribeFromMessages removes only store connect listener"
      );
    }

    // 21. REST isolation: selectedUser cleared to null during in-flight request
    {
      resetStores(USER_B);
      useChatStore.getState().setSelectedUser({ _id: USER_A, fullName: "User A" });

      let resolveGet;
      axiosInstance.get = () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        });

      const req = useChatStore.getState().getMessages(USER_A);
      useChatStore.getState().setSelectedUser(null);

      resolveGet({
        data: [{ _id: makeMsgId(81), senderId: USER_A, receiverId: USER_B, deliveredAt: "2026-11-27T10:00:00.000Z" }],
      });
      await req;

      assert(
        useChatStore.getState().messages.length === 0,
        "21. Clearing selectedUser to null during REST request prevents stale messages from populating"
      );
    }

    // 22. REST isolation: older request resolving after newer request + loading state preserved
    {
      resetStores(USER_B);
      useChatStore.getState().setSelectedUser({ _id: USER_A, fullName: "User A" });

      let resolveOld;
      let resolveNew;
      let callCount = 0;
      axiosInstance.get = () =>
        new Promise((resolve) => {
          callCount++;
          if (callCount === 1) resolveOld = resolve;
          else resolveNew = resolve;
        });

      const oldReq = useChatStore.getState().getMessages(USER_A);
      useChatStore.getState().setSelectedUser({ _id: USER_C, fullName: "User C" });
      const newReq = useChatStore.getState().getMessages(USER_C);

      // Older request resolves while newer is still in flight
      resolveOld({
        data: [{ _id: makeMsgId(82), senderId: USER_A, receiverId: USER_B, text: "stale" }],
      });
      await oldReq;

      assert(
        useChatStore.getState().isMessagesLoading === true,
        "22. Older request finally does not clear isMessagesLoading belonging to newer request"
      );
      assert(
        useChatStore.getState().messages.length === 0,
        "22. Older request does not overwrite newer conversation messages"
      );

      resolveNew({
        data: [{ _id: makeMsgId(83), senderId: USER_C, receiverId: USER_B, text: "fresh" }],
      });
      await newReq;

      assert(
        useChatStore.getState().isMessagesLoading === false &&
          useChatStore.getState().messages[0]?.text === "fresh",
        "22. Newer request populates messages and clears isMessagesLoading"
      );
    }

    // 23. Logout / account switch while REST request is in flight
    {
      const socket = resetStores(USER_B);
      useChatStore.getState().setSelectedUser({ _id: USER_A });

      let resolveInFlight;
      axiosInstance.get = () =>
        new Promise((resolve) => {
          resolveInFlight = resolve;
        });

      const req = useChatStore.getState().getMessages(USER_A);

      // Account switches to USER_C while USER_B's request is in flight
      useAuthStore.setState({ authUser: { _id: USER_C, fullName: "User C" } });

      resolveInFlight({
        data: [{ _id: makeMsgId(84), senderId: USER_A, receiverId: USER_B, deliveredAt: null }],
      });
      await req;

      assert(
        socket.emitted.filter((e) => e.event === "message:delivered").length === 0 &&
          useChatStore.getState().messages.length === 0,
        "23. Account switch mid-flight prevents stale REST ack and stale message state update"
      );
    }

    // 24. Circular ESM import order safety (both useAuthStore-first and useChatStore-first)
    {
      const frontendRoot = path.resolve(__dirname, "..");
      const outAuthFirst = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "import { useAuthStore } from './src/store/useAuthStore.js'; import { useChatStore } from './src/store/useChatStore.js'; console.log(typeof useAuthStore.getState, typeof useChatStore.getState);",
        ],
        { cwd: frontendRoot, encoding: "utf8" }
      ).trim();

      const outChatFirst = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "import { useChatStore } from './src/store/useChatStore.js'; import { useAuthStore } from './src/store/useAuthStore.js'; console.log(typeof useAuthStore.getState, typeof useChatStore.getState);",
        ],
        { cwd: frontendRoot, encoding: "utf8" }
      ).trim();

      assert(
        outAuthFirst === "function function" && outChatFirst === "function function",
        "24. Both import orders (useAuthStore-first and useChatStore-first) initialize without TDZ crash"
      );
    }

    // 25. Subscription registered at most once & clearAuth clears pending receipts, acks, and typing
    {
      // Verify repeated actions never register duplicate auth subscriptions
      const origSubscribe = useAuthStore.subscribe;
      let subCalls = 0;
      useAuthStore.subscribe = (...args) => {
        subCalls++;
        return origSubscribe(...args);
      };

      const socket = resetStores(USER_B);
      useChatStore.getState().subscribeToMessages();
      useChatStore.getState().handleReceiptUpdates({
        updates: [{ messageId: makeMsgId(90), deliveredAt: "2026-11-27T12:20:00.000Z", seenAt: null }],
      });
      useChatStore.getState().setSelectedUser({ _id: USER_A });
      useChatStore.getState().markMessagesSeen([]);
      useAuthStore.subscribe = origSubscribe;

      assert(subCalls === 0, "25. Auth store subscription is registered at most once across repeated actions");

      // Populate ack dedup state + pending receipt + typing state, then logout via clearAuth()
      const M_ACK = makeMsgId(91);
      const M_PEND = makeMsgId(92);
      axiosInstance.get = async () => ({
        data: [{ _id: M_ACK, senderId: USER_A, receiverId: USER_B, receiptsTracked: true, deliveredAt: null, seenAt: null }],
      });
      await useChatStore.getState().getMessages(USER_A);

      socket.trigger("message:status_update", {
        updates: [{ messageId: M_PEND, deliveredAt: "2026-11-27T12:25:00.000Z", seenAt: null }],
      });
      useChatStore.getState().handleTypingStart(USER_A, socket);

      // Logout via actual clearAuth()
      useAuthStore.getState().clearAuth();
      assert(
        Object.keys(useChatStore.getState().typingUsers).length === 0 &&
          useChatStore.getState().messages.length === 0 &&
          useChatStore.getState().selectedUser === null,
        "25. clearAuth clears typingUsers, messages, and selectedUser"
      );

      // Re-login as same user with a new socket: M_ACK and M_PEND must not carry stale state
      const socket2 = resetStores(USER_B);
      useChatStore.setState({ selectedUser: { _id: USER_A } });
      useChatStore.getState().subscribeToMessages();

      await useChatStore.getState().getMessages(USER_A);
      socket2.trigger("newMessage", {
        _id: M_PEND,
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
        seenAt: null,
      });

      const pendMsg = useChatStore.getState().messages.find((m) => m._id === M_PEND);
      const ackEmits = socket2.emitted.filter(
        (e) => e.event === "message:delivered" && e.payload.messageId === M_ACK
      );
      assert(
        pendMsg?.deliveredAt === null && ackEmits.length === 1,
        "25. clearAuth cleared pending receipts and acknowledgment deduplication state"
      );

      // Direct account switch (USER_B -> USER_C without intermediate null) also clears receipt/ack state
      const M_DIRECT = makeMsgId(93);
      socket2.trigger("message:status_update", {
        updates: [{ messageId: M_DIRECT, deliveredAt: "2026-11-27T12:30:00.000Z", seenAt: null }],
      });
      useAuthStore.setState({ authUser: { _id: USER_C, fullName: "User C" } });
      useChatStore.setState({ selectedUser: { _id: USER_A } });
      socket2.trigger("newMessage", {
        _id: M_DIRECT,
        senderId: USER_A,
        receiverId: USER_C,
        deliveredAt: null,
        seenAt: null,
      });
      const directMsg = useChatStore.getState().messages.find((m) => m._id === M_DIRECT);
      assert(
        directMsg?.deliveredAt === null,
        "25. Direct authenticated user switch clears pending receipts"
      );
    }

    // 26. Legacy untracked messages (receiptsTracked missing or false) are never acknowledged
    {
      const socket = resetStores(USER_B);
      useChatStore.setState({ selectedUser: { _id: USER_A } });
      useChatStore.getState().subscribeToMessages();

      const M_LEG_SOCK = makeMsgId(94);
      const M_LEG_REST = makeMsgId(95);

      socket.trigger("newMessage", {
        _id: M_LEG_SOCK,
        senderId: USER_A,
        receiverId: USER_B,
        deliveredAt: null,
        seenAt: null,
      });

      axiosInstance.get = async () => ({
        data: [
          { _id: M_LEG_SOCK, senderId: USER_A, receiverId: USER_B, deliveredAt: null, seenAt: null },
          { _id: M_LEG_REST, senderId: USER_A, receiverId: USER_B, receiptsTracked: false, deliveredAt: null, seenAt: null },
        ],
      });
      await useChatStore.getState().getMessages(USER_A);

      useChatStore.getState().markMessagesSeen([M_LEG_SOCK, M_LEG_REST]);
      assert(
        socket.emitted.length === 0,
        "26. Legacy untracked messages are excluded from both delivery acks and seen_bulk"
      );
    }
  } finally {
    axiosInstance.get = origAxiosGet;
    axiosInstance.post = origAxiosPost;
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
