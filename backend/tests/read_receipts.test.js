/**
 * Automated Verification Suite for Backend Read Receipts & Delivery Status (Phase 2)
 * Uses real Socket.IO Server + Client instances with createReadReceiptManager.
 */

import http from "http";
import express from "express";
import { Server } from "socket.io";
import { io as Client } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import { createReadReceiptManager, isValidMessageId } from "../src/lib/socket.js";

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";

function makeMsgId(n) {
  return `6600000000000000000000${n.toString(16).padStart(2, "0")}`;
}

function makeLargeMsgId(n) {
  return `67000000000000000000${n.toString(16).padStart(4, "0")}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * In-memory atomic MessageModel double that enforces MongoDB conditional filter semantics.
 */
function createInMemoryMessageModel(initialDocs = []) {
  const store = new Map();
  for (const doc of initialDocs) {
    store.set(doc._id.toString(), { ...doc });
  }

  let shouldThrow = false;

  function matchesFilter(doc, filter) {
    if (filter._id !== undefined && doc._id.toString() !== filter._id.toString()) {
      return false;
    }
    if (
      filter.receiverId !== undefined &&
      doc.receiverId.toString() !== filter.receiverId.toString()
    ) {
      return false;
    }
    if ("receiptsTracked" in filter && doc.receiptsTracked !== filter.receiptsTracked) {
      return false;
    }
    if ("deliveredAt" in filter) {
      if (filter.deliveredAt === null && doc.deliveredAt !== null) {
        return false;
      }
      if (
        filter.deliveredAt &&
        typeof filter.deliveredAt === "object" &&
        "$ne" in filter.deliveredAt &&
        doc.deliveredAt === filter.deliveredAt.$ne
      ) {
        return false;
      }
    }
    if ("seenAt" in filter) {
      if (filter.seenAt === null && doc.seenAt !== null) {
        return false;
      }
    }
    return true;
  }

  return {
    store,
    setThrow(val) {
      shouldThrow = val;
    },
    async findOneAndUpdate(filter, update, _options) {
      if (shouldThrow) {
        throw new Error("Simulated MongoDB connection error");
      }
      const doc = store.get(filter._id?.toString?.());
      if (!doc || !matchesFilter(doc, filter)) {
        return null;
      }
      if (update?.$set) {
        Object.assign(doc, update.$set);
      }
      return { ...doc };
    },
  };
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: BACKEND READ RECEIPTS TEST SUITE");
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

  // Seed messages
  const M1 = makeMsgId(1); // A -> B
  const M2 = makeMsgId(2); // A -> B
  const M3 = makeMsgId(3); // A -> B
  const M4 = makeMsgId(4); // A -> B (already delivered)
  const M5 = makeMsgId(5); // A -> B (already delivered & seen)
  const M6 = makeMsgId(6); // A -> C (unauthorized for B)
  const M7 = makeMsgId(7); // C -> B
  const M8 = makeMsgId(8); // A -> B (concurrent test)
  const M9 = makeMsgId(9); // A -> B (post-DB-error recovery)
  const M_LEGACY_UNSET = makeMsgId(10); // A -> B (legacy doc without receiptsTracked)
  const M_LEGACY_FALSE = makeMsgId(11); // A -> B (doc with receiptsTracked: false)

  const initialDelivered = new Date("2026-11-27T10:00:00.000Z");
  const initialSeen = new Date("2026-11-27T10:05:00.000Z");

  const messageModel = createInMemoryMessageModel([
    { _id: M1, senderId: USER_A, receiverId: USER_B, text: "Secret text 1", image: "https://cdn/1.png", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M2, senderId: USER_A, receiverId: USER_B, text: "Secret text 2", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M3, senderId: USER_A, receiverId: USER_B, text: "Secret text 3", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M4, senderId: USER_A, receiverId: USER_B, text: "Secret text 4", receiptsTracked: true, deliveredAt: initialDelivered, seenAt: null },
    { _id: M5, senderId: USER_A, receiverId: USER_B, text: "Secret text 5", receiptsTracked: true, deliveredAt: initialDelivered, seenAt: initialSeen },
    { _id: M6, senderId: USER_A, receiverId: USER_C, text: "Secret text 6", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M7, senderId: USER_C, receiverId: USER_B, text: "Secret text 7", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M8, senderId: USER_A, receiverId: USER_B, text: "Secret text 8", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M9, senderId: USER_A, receiverId: USER_B, text: "Secret text 9", receiptsTracked: true, deliveredAt: null, seenAt: null },
    { _id: M_LEGACY_UNSET, senderId: USER_A, receiverId: USER_B, text: "Legacy unset", deliveredAt: null, seenAt: null },
    { _id: M_LEGACY_FALSE, senderId: USER_A, receiverId: USER_B, text: "Legacy false", receiptsTracked: false, deliveredAt: null, seenAt: null },
  ]);

  let tick = 1795860000000;
  const monotonicNow = () => new Date(++tick);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: "*" } });

  const receiptManager = createReadReceiptManager(io, {
    MessageModel: messageModel,
    maxBatchSize: 100,
    now: monotonicNow,
  });

  io.use((socket, next) => {
    const uid = socket.handshake.auth?.userId;
    if (!uid) return next(new Error("Unauthorized"));
    socket.userId = uid;
    next();
  });

  io.on("connection", (socket) => {
    socket.join(socket.userId);
    receiptManager.attachSocketHandlers(socket);
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const url = `http://localhost:${port}`;

  const connectClient = (userId) =>
    new Promise((resolve, reject) => {
      const c = Client(url, { auth: { userId }, transports: ["websocket"] });
      c.on("connect", () => resolve(c));
      c.on("connect_error", reject);
    });

  const clientA1 = await connectClient(USER_A);
  const clientA2 = await connectClient(USER_A);
  const clientB = await connectClient(USER_B);
  const clientB2 = await connectClient(USER_B);
  const clientC = await connectClient(USER_C);

  const eventsA1 = [];
  const eventsA2 = [];
  const eventsB = [];
  const eventsB2 = [];
  const eventsC = [];

  clientA1.on("message:status_update", (d) => eventsA1.push(d));
  clientA2.on("message:status_update", (d) => eventsA2.push(d));
  clientB.on("message:status_update", (d) => eventsB.push(d));
  clientB2.on("message:status_update", (d) => eventsB2.push(d));
  clientC.on("message:status_update", (d) => eventsC.push(d));

  const clearEvents = () => {
    eventsA1.length = 0;
    eventsA2.length = 0;
    eventsB.length = 0;
    eventsB2.length = 0;
    eventsC.length = 0;
  };

  try {
    // 1. Valid delivery acknowledgment & 13. Correct sender-room notification (multi-tab)
    clearEvents();
    clientB.emit("message:delivered", {
      messageId: M1,
      senderId: USER_C, // untrusted client-supplied field must be ignored
      receiverId: USER_A,
    });
    await sleep(60);

    const m1Doc = messageModel.store.get(M1);
    assert(m1Doc.deliveredAt instanceof Date, "1. Valid delivery sets deliveredAt");
    assert(m1Doc.seenAt === null, "1. Valid delivery leaves seenAt as null");
    assert(eventsA1.length === 1 && eventsA2.length === 1, "13. Both sender tabs receive message:status_update");
    assert(
      eventsB.length === 0 && eventsB2.length === 0 && eventsC.length === 0,
      "13. Delivery-only ack remains sender-only and unrelated users receive nothing"
    );

    const update1 = eventsA1[0]?.updates?.[0];
    assert(
      update1?.messageId === M1 &&
        Boolean(update1?.deliveredAt) &&
        update1?.seenAt === null &&
        !("text" in update1) &&
        !("image" in update1),
      "1. Status update payload is minimal and leaks no message content"
    );

    // 2. Duplicate delivery acknowledgment
    clearEvents();
    const firstDeliveredTime = m1Doc.deliveredAt.getTime();
    clientB.emit("message:delivered", { messageId: M1 });
    await sleep(60);

    assert(
      messageModel.store.get(M1).deliveredAt.getTime() === firstDeliveredTime,
      "2. Duplicate delivery preserves original deliveredAt"
    );
    assert(
      eventsA1.length === 0 && eventsA2.length === 0,
      "2/14. Duplicate delivery emits no status_update"
    );

    // 3. Valid seen acknowledgment when deliveredAt already exists
    clearEvents();
    clientB.emit("message:seen_bulk", { messageIds: [M4] });
    await sleep(60);

    const m4Doc = messageModel.store.get(M4);
    assert(
      m4Doc.deliveredAt.getTime() === initialDelivered.getTime(),
      "3. Seen preserves existing deliveredAt"
    );
    assert(m4Doc.seenAt instanceof Date, "3. Seen sets seenAt");
    assert(
      eventsA1.length === 1 && eventsA1[0].updates[0].messageId === M4,
      "3. Sender notified of seen update"
    );
    assert(
      eventsB.length === 1 &&
        eventsB2.length === 1 &&
        eventsB[0].updates[0].messageId === M4 &&
        eventsB2[0].updates[0].messageId === M4 &&
        Boolean(eventsB2[0].updates[0].deliveredAt) &&
        Boolean(eventsB2[0].updates[0].seenAt) &&
        eventsC.length === 0,
      "3/17. Both recipient tabs receive seen status_update while unrelated user C receives none"
    );

    // 4. Seen acknowledgment establishes deliveredAt when absent (deliveredAt <= seenAt)
    clearEvents();
    clientB.emit("message:seen_bulk", { messageIds: [M2] });
    await sleep(60);

    const m2Doc = messageModel.store.get(M2);
    assert(
      m2Doc.deliveredAt instanceof Date &&
        m2Doc.seenAt instanceof Date &&
        m2Doc.deliveredAt.getTime() <= m2Doc.seenAt.getTime(),
      "4. Seen establishes both deliveredAt and seenAt with deliveredAt <= seenAt"
    );
    assert(
      eventsA1.length === 1 &&
        eventsA1[0].updates[0].messageId === M2 &&
        Boolean(eventsA1[0].updates[0].deliveredAt) &&
        Boolean(eventsA1[0].updates[0].seenAt),
      "4. Sender notified with both deliveredAt and seenAt"
    );
    assert(
      eventsB.length === 1 &&
        eventsB2.length === 1 &&
        eventsB2[0].updates[0].messageId === M2 &&
        Boolean(eventsB2[0].updates[0].deliveredAt) &&
        Boolean(eventsB2[0].updates[0].seenAt),
      "4/17. Both recipient tabs notified with deliveredAt and seenAt"
    );

    // 5. Existing timestamps preserved & 14. No notification when nothing updated
    clearEvents();
    clientB.emit("message:seen_bulk", { messageIds: [M5] });
    await sleep(60);

    const m5Doc = messageModel.store.get(M5);
    assert(
      m5Doc.deliveredAt.getTime() === initialDelivered.getTime() &&
        m5Doc.seenAt.getTime() === initialSeen.getTime(),
      "5. Already-seen message timestamps are preserved"
    );
    assert(
      eventsA1.length === 0 && eventsB.length === 0 && eventsB2.length === 0,
      "14. No notification emitted to sender or recipient when nothing was updated"
    );

    // 6. Unauthorized recipient cannot acknowledge another user's message
    clearEvents();
    clientC.emit("message:delivered", { messageId: M3 });
    clientC.emit("message:seen_bulk", { messageIds: [M3] });
    await sleep(60);

    const m3Doc = messageModel.store.get(M3);
    assert(
      m3Doc.deliveredAt === null && m3Doc.seenAt === null,
      "6. Unauthorized recipient cannot modify another user's message receipts"
    );
    assert(
      eventsA1.length === 0 && eventsB.length === 0 && eventsB2.length === 0 && eventsC.length === 0,
      "6. No notification emitted for unauthorized attempt"
    );

    // 7. Invalid ObjectIds (including Tuesday AI ID)
    clearEvents();
    assert(!isValidMessageId("tuesday-ai-companion"), "7. Tuesday AI ID fails ObjectId validation");
    clientB.emit("message:delivered", { messageId: "not-an-object-id" });
    clientB.emit("message:delivered", { messageId: "tuesday-ai-companion" });
    clientB.emit("message:seen_bulk", { messageIds: ["bad-id", "tuesday-ai-companion", 123, null] });
    await sleep(60);
    assert(
      eventsA1.length === 0 && eventsB.length === 0 && eventsB2.length === 0 && eventsC.length === 0,
      "7. Invalid ObjectIds safely ignored"
    );

    // 8. Missing or malformed payloads
    clearEvents();
    clientB.emit("message:delivered", null);
    clientB.emit("message:delivered", "string-payload");
    clientB.emit("message:delivered", []);
    clientB.emit("message:delivered", {});
    clientB.emit("message:seen_bulk", null);
    clientB.emit("message:seen_bulk", []);
    clientB.emit("message:seen_bulk", { messageIds: "not-an-array" });
    await sleep(60);
    assert(
      eventsA1.length === 0 && eventsB.length === 0 && eventsB2.length === 0,
      "8. Missing and malformed payloads safely ignored"
    );

    // 9. Empty and oversized batches (> 100)
    clearEvents();
    clientB.emit("message:seen_bulk", { messageIds: [] });
    const oversized = Array.from({ length: 101 }, (_, i) => makeLargeMsgId(i + 1));
    oversized[0] = M3; // ensure even if valid ID is inside, >100 batch is rejected
    clientB.emit("message:seen_bulk", { messageIds: oversized });
    await sleep(60);
    assert(
      messageModel.store.get(M3).seenAt === null &&
        eventsA1.length === 0 &&
        eventsB.length === 0 &&
        eventsB2.length === 0,
      "9. Empty and oversized (>100) batches are rejected without updating"
    );

    // 10. Duplicate IDs within a batch & 11. Mixed authorized/unauthorized & 13. Grouped by sender + recipient fan-out
    clearEvents();
    clientB.emit("message:seen_bulk", { messageIds: [M3, M3, M6, M7, M7] });
    await sleep(60);

    assert(
      messageModel.store.get(M3).seenAt instanceof Date &&
        messageModel.store.get(M7).seenAt instanceof Date,
      "10/11. Authorized messages in mixed/deduped batch are updated"
    );
    assert(
      messageModel.store.get(M6).seenAt === null,
      "11. Unauthorized message M6 in mixed batch is NOT updated"
    );
    assert(
      eventsA1.length === 1 &&
        eventsA1[0].updates.length === 1 &&
        eventsA1[0].updates[0].messageId === M3,
      "10/13. User A receives exactly 1 grouped update for M3 (deduplicated)"
    );
    assert(
      eventsC.length === 1 &&
        eventsC[0].updates.length === 1 &&
        eventsC[0].updates[0].messageId === M7,
      "13. User C receives exactly 1 grouped update for M7"
    );
    assert(
      eventsB.length === 1 &&
        eventsB2.length === 1 &&
        eventsB[0].updates.length === 2 &&
        eventsB2[0].updates.length === 2 &&
        eventsB2[0].updates.some((u) => u.messageId === M3) &&
        eventsB2[0].updates.some((u) => u.messageId === M7) &&
        !eventsB2[0].updates.some((u) => u.messageId === M6),
      "10/11/17. Both recipient tabs receive deduplicated batch of only authorized updated messages (M3, M7)"
    );

    // 12. Concurrent delivery and seen acknowledgments
    clearEvents();
    await Promise.all([
      receiptManager.handleDelivered({ userId: USER_B }, { messageId: M8 }),
      receiptManager.handleSeenBulk({ userId: USER_B }, { messageIds: [M8] }),
    ]);
    await sleep(60);
    const m8Doc = messageModel.store.get(M8);
    assert(
      m8Doc.deliveredAt instanceof Date &&
        m8Doc.seenAt instanceof Date &&
        m8Doc.deliveredAt.getTime() <= m8Doc.seenAt.getTime(),
      "12. Concurrent delivery + seen yields valid timestamps with deliveredAt <= seenAt"
    );
    assert(
      eventsA1.length >= 1 && eventsA1.length <= 2,
      "12. Concurrent delivery + seen emits only for actual persisted updates without crashing"
    );

    // 15. Database errors do not crash the socket server
    clearEvents();
    messageModel.setThrow(true);
    clientB.emit("message:delivered", { messageId: M9 });
    clientB.emit("message:seen_bulk", { messageIds: [M9] });
    await sleep(60);

    assert(
      eventsA1.length === 0 && eventsB.length === 0 && eventsB2.length === 0,
      "15. DB error emits no false status updates"
    );
    assert(clientB.connected, "15. Socket server remains alive and connected after DB error");

    messageModel.setThrow(false);
    clientB.emit("message:delivered", { messageId: M9 });
    await sleep(60);
    assert(
      messageModel.store.get(M9).deliveredAt instanceof Date && eventsA1.length === 1,
      "15. Socket server processes subsequent valid events normally after DB recovery"
    );

    // 16. Legacy untracked messages cannot be acknowledged via direct Socket.IO events
    clearEvents();
    clientB.emit("message:delivered", { messageId: M_LEGACY_UNSET });
    clientB.emit("message:delivered", { messageId: M_LEGACY_FALSE });
    clientB.emit("message:seen_bulk", { messageIds: [M_LEGACY_UNSET, M_LEGACY_FALSE] });
    await sleep(60);

    const legacyUnset = messageModel.store.get(M_LEGACY_UNSET);
    const legacyFalse = messageModel.store.get(M_LEGACY_FALSE);
    assert(
      legacyUnset.deliveredAt === null &&
        legacyUnset.seenAt === null &&
        legacyFalse.deliveredAt === null &&
        legacyFalse.seenAt === null &&
        eventsA1.length === 0 &&
        eventsB.length === 0 &&
        eventsB2.length === 0,
      "16. Crafted direct delivery and seen acks cannot modify untracked legacy messages"
    );
  } finally {
    clientA1.disconnect();
    clientA2.disconnect();
    clientB.disconnect();
    clientB2.disconnect();
    clientC.disconnect();
    io.close();
    server.close();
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
