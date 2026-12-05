/**
 * Automated Verification Suite for Backend Typing Indicators
 * Uses real Socket.IO Server + Client instances with createTypingManager.
 */

import http from "http";
import express from "express";
import { Server } from "socket.io";
import { io as Client } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import { createTypingManager, isValidReceiverId } from "../src/lib/socket.js";
import Message from "../src/models/message.model.js";

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: BACKEND TYPING INDICATORS TEST SUITE");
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

  // Spy on Message.create / save to guarantee zero MongoDB writes
  let messageWrites = 0;
  const origSave = Message.prototype.save;
  Message.prototype.save = async function () {
    messageWrites++;
    return origSave.apply(this, arguments);
  };

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: "*" } });

  // Use short expiryMs (150ms) and explicit test friendship predicate so server-side expiry runs cleanly offline
  const typingManager = createTypingManager(io, {
    expiryMs: 150,
    areFriends: async (a, b) =>
      (a === USER_A && b === USER_B) || (a === USER_B && b === USER_A),
  });

  io.use((socket, next) => {
    const uid = socket.handshake.auth?.userId;
    if (!uid) return next(new Error("Unauthorized"));
    socket.userId = uid;
    next();
  });

  io.on("connection", (socket) => {
    socket.join(socket.userId);
    typingManager.attachSocketHandlers(socket);
    socket.on("disconnect", () => {
      typingManager.cleanupSocket(socket.id, socket.userId);
    });
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const url = `http://localhost:${port}`;

  const connectUser = async (userId) => {
    const client = Client(url, { auth: { userId }, transports: ["websocket"] });
    await new Promise((resolve, reject) => {
      client.on("connect", resolve);
      client.on("connect_error", reject);
    });
    return client;
  };

  // TEST 1, 2, 3: Recipient receives, unrelated user does not, sender spoofing ignored
  console.log("TEST 1/2/3: Recipient routing, isolation & anti-spoofing");
  {
    const a1 = await connectUser(USER_A);
    const b1 = await connectUser(USER_B);
    const c1 = await connectUser(USER_C);

    const bEvents = [];
    const cEvents = [];
    b1.on("typing:start", (p) => bEvents.push({ type: "start", ...p }));
    b1.on("typing:stop", (p) => bEvents.push({ type: "stop", ...p }));
    c1.on("typing:start", (p) => cEvents.push({ type: "start", ...p }));

    // Client tries to spoof senderId = USER_C
    a1.emit("typing:start", { receiverId: USER_B, senderId: USER_C });
    await new Promise((r) => setTimeout(r, 40));

    assert(bEvents.length === 1 && bEvents[0].type === "start", "Recipient B received typing:start");
    assert(bEvents[0].senderId === USER_A, "Server ignored spoofed senderId and used authenticated USER_A");
    assert(cEvents.length === 0, "Unrelated User C never received typing event");

    a1.emit("typing:stop", { receiverId: USER_B, senderId: USER_C });
    await new Promise((r) => setTimeout(r, 40));
    assert(bEvents.length === 2 && bEvents[1].type === "stop" && bEvents[1].senderId === USER_A, "Recipient B received typing:stop");

    a1.disconnect();
    b1.disconnect();
    c1.disconnect();
  }

  // TEST 4: Invalid and self-targeted receiver IDs rejected
  console.log("\nTEST 4: Invalid & self-targeted receiver IDs");
  {
    assert(!isValidReceiverId("", USER_A), "Empty receiverId rejected");
    assert(!isValidReceiverId("not_an_object_id", USER_A), "Invalid ObjectId rejected");
    assert(!isValidReceiverId(USER_A, USER_A), "Self-targeted receiverId rejected");
    assert(isValidReceiverId(USER_B, USER_A), "Valid different ObjectId accepted");

    const a1 = await connectUser(USER_A);
    const aEvents = [];
    a1.on("typing:start", (p) => aEvents.push(p));
    a1.emit("typing:start", { receiverId: USER_A });
    a1.emit("typing:start", { receiverId: "invalid" });
    a1.emit("typing:start", null);
    await new Promise((r) => setTimeout(r, 40));
    assert(aEvents.length === 0, "Self-targeted and malformed payloads ignored");
    a1.disconnect();
  }

  // TEST 5 & 6: Multi-tab start/stop & abrupt disconnect cleanup
  console.log("\nTEST 5/6: Multi-tab start/stop & abrupt disconnect cleanup");
  {
    const aTab1 = await connectUser(USER_A);
    const aTab2 = await connectUser(USER_A);
    const b1 = await connectUser(USER_B);

    const bStops = [];
    b1.on("typing:stop", (p) => bStops.push(p));

    aTab1.emit("typing:start", { receiverId: USER_B });
    aTab2.emit("typing:start", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 40));

    // Tab 1 stops, Tab 2 still typing -> should NOT emit typing:stop yet
    aTab1.emit("typing:stop", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 40));
    assert(bStops.length === 0, "Stopping Tab 1 does not clear Tab 2's active typing state");

    // Tab 2 disconnects abruptly -> should emit typing:stop and leave 0 stale refs
    aTab2.disconnect();
    await new Promise((r) => setTimeout(r, 40));
    assert(bStops.length === 1 && bStops[0].senderId === USER_A, "Abrupt disconnect of last typing tab emits typing:stop");
    assert(
      typingManager._state.typingPairSockets.size === 0 &&
        typingManager._state.socketTypingPairs.size === 0 &&
        typingManager._state.typingTimers.size === 0,
      "No stale socket references or timers remain"
    );

    aTab1.disconnect();
    b1.disconnect();
  }

  // TEST 7 & 8: Server-side expiry cleanup & zero MongoDB writes
  console.log("\nTEST 7/8: Server-side inactivity expiry & zero MongoDB writes");
  {
    const a1 = await connectUser(USER_A);
    const b1 = await connectUser(USER_B);

    const bStops = [];
    b1.on("typing:stop", (p) => bStops.push(p));

    a1.emit("typing:start", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 40));
    assert(bStops.length === 0, "Active before server expiry");

    // Wait past 150ms server expiry without sending typing:stop
    await new Promise((r) => setTimeout(r, 170));
    assert(bStops.length === 1 && bStops[0].senderId === USER_A, "Server-side expiry automatically emits typing:stop");
    assert(typingManager._state.typingPairSockets.size === 0, "Server expiry cleaned up pair tracking");
    assert(messageWrites === 0, "Zero MongoDB Message writes occurred");

    a1.disconnect();
    b1.disconnect();
  }

  Message.prototype.save = origSave;
  server.close();

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Typing backend test error:", err);
  process.exit(1);
});
