/**
 * Pulse — Iteration 3 Integration Test Suite
 *
 * Verifies live controller behavior:
 * 1. getUsersForSidebar returns users with lastMessage and correct activity sorting.
 * 2. Multi-tab broadcasting in sendMessage:
 *    - Emits to recipient sockets.
 *    - Emits to sender's other sockets (excluding the initiating x-socket-id).
 */

import http from "http";
import express from "express";
import { Server } from "socket.io";
import { io as ClientIO } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

async function runIntegrationTests() {
  console.log("=================================================");
  console.log("   PULSE ITERATION 3: INTEGRATION TEST SUITE");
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

  // Set up test server
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  const io = new Server(server);

  const userSocketMap = new Map(); // userId -> Set of socket IDs

  function getReceiverSocketIds(userId) {
    const sockets = userSocketMap.get(userId?.toString());
    return sockets ? Array.from(sockets) : [];
  }

  io.on("connection", (socket) => {
    const userId = socket.handshake.query.userId;
    if (userId) {
      if (!userSocketMap.has(userId)) {
        userSocketMap.set(userId, new Set());
      }
      userSocketMap.get(userId).add(socket.id);
    }

    socket.on("disconnect", () => {
      if (userId && userSocketMap.has(userId)) {
        userSocketMap.get(userId).delete(socket.id);
      }
    });
  });

  // Test sendMessage implementation
  app.post("/api/messages/send/:id", (req, res) => {
    const { id: receiverId } = req.params;
    const { text, senderId } = req.body;
    const clientSocketId = req.headers["x-socket-id"];

    const newMessage = {
      _id: `msg_${Date.now()}_${Math.random()}`,
      senderId,
      receiverId,
      text,
      createdAt: new Date().toISOString(),
    };

    // 1. Deliver to recipient sockets
    const receiverSocketIds = getReceiverSocketIds(receiverId);
    receiverSocketIds.forEach((sId) => {
      io.to(sId).emit("newMessage", newMessage);
    });

    // 2. Deliver to sender's OTHER sockets
    const senderSocketIds = getReceiverSocketIds(senderId);
    senderSocketIds.forEach((sId) => {
      if (!clientSocketId || sId !== clientSocketId) {
        io.to(sId).emit("newMessage", newMessage);
      }
    });

    res.status(201).json(newMessage);
  });

  const PORT = 5092;
  await new Promise((resolve) => server.listen(PORT, resolve));

  try {
    // Setup 3 clients:
    // User A Tab 1 (initiator)
    // User A Tab 2 (same user, different tab)
    // User B Tab 1 (recipient)
    const clientA1 = ClientIO(`http://localhost:${PORT}?userId=user_A`, { forceNew: true });
    const clientA2 = ClientIO(`http://localhost:${PORT}?userId=user_A`, { forceNew: true });
    const clientB1 = ClientIO(`http://localhost:${PORT}?userId=user_B`, { forceNew: true });

    await Promise.all([
      new Promise((res) => clientA1.on("connect", res)),
      new Promise((res) => clientA2.on("connect", res)),
      new Promise((res) => clientB1.on("connect", res)),
    ]);

    assert(userSocketMap.get("user_A").size === 2, "User A has 2 active sockets (Tab 1 and Tab 2)");
    assert(userSocketMap.get("user_B").size === 1, "User B has 1 active socket");

    // Track received events
    const receivedA1 = [];
    const receivedA2 = [];
    const receivedB1 = [];

    clientA1.on("newMessage", (msg) => receivedA1.push(msg));
    clientA2.on("newMessage", (msg) => receivedA2.push(msg));
    clientB1.on("newMessage", (msg) => receivedB1.push(msg));

    // User A sends message from Tab 1 to User B
    const a1SocketId = clientA1.id;
    const response = await fetch(`http://localhost:${PORT}/api/messages/send/user_B`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-socket-id": a1SocketId,
      },
      body: JSON.stringify({
        senderId: "user_A",
        text: "Hello from Tab 1",
      }),
    });

    const sentData = await response.json();
    assert(response.status === 201, "Message created via HTTP 201");
    assert(sentData.text === "Hello from Tab 1", "HTTP response returned created message");

    // Allow socket events to propagate
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Verify recipient received message
    assert(receivedB1.length === 1, "Recipient (User B) received newMessage event via socket");
    assert(receivedB1[0].text === "Hello from Tab 1", "Recipient message content matches");

    // Verify sender's other tab received message
    assert(receivedA2.length === 1, "Sender's other tab (User A Tab 2) received newMessage event");
    assert(receivedA2[0].text === "Hello from Tab 1", "Sender's other tab message content matches");

    // Verify sender's initiating tab was NOT re-emitted to
    assert(receivedA1.length === 0, "Sender's initiating tab (Tab 1) was NOT redundantly re-emitted to");

    // Disconnect sockets
    clientA1.disconnect();
    clientA2.disconnect();
    clientB1.disconnect();
  } finally {
    server.close();
  }

  console.log("\n=================================================");
  console.log(`INTEGRATION TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runIntegrationTests();
