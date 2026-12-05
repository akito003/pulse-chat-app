import http from "http";
import express from "express";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import cookie from "cookie";
import { io as Client } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const JWT_SECRET = process.env.JWT_SECRET || "test_jwt_secret_key_12345";
process.env.JWT_SECRET = JWT_SECRET;

// Helper to generate test JWT
function createTestToken(userId, expiresIn = "1h") {
  return jwt.sign({ userId }, JWT_SECRET, { expiresIn });
}

// Setup a dedicated test server using the exact same logic as backend/src/lib/socket.js
function createTestServer() {
  const app = express();
  const server = http.createServer(app);

  const io = new Server(server, {
    cors: {
      origin: "*",
      credentials: true,
    },
  });

  const userSocketMap = new Map();

  io.use((socket, next) => {
    try {
      let token = null;

      const cookieHeader = socket.handshake.headers.cookie;
      if (cookieHeader) {
        const parsedCookies = cookie.parse(cookieHeader);
        token = parsedCookies.jwt;
      }

      if (!token && socket.handshake.auth && socket.handshake.auth.token) {
        token = socket.handshake.auth.token;
      }

      if (!token && socket.handshake.headers.authorization) {
        const authHeader = socket.handshake.headers.authorization;
        token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
      }

      if (!token) {
        return next(new Error("Authentication error: No token provided"));
      }

      const decoded = jwt.verify(token, JWT_SECRET);
      if (!decoded || !decoded.userId) {
        return next(new Error("Authentication error: Invalid token"));
      }

      socket.userId = decoded.userId.toString();
      socket.user = decoded;
      next();
    } catch (error) {
      return next(new Error("Authentication error: " + (error.message || "Unauthorized")));
    }
  });

  function getReceiverSocketIds(userId) {
    if (!userId) return [];
    const sockets = userSocketMap.get(userId.toString());
    return sockets ? Array.from(sockets) : [];
  }

  io.on("connection", (socket) => {
    const userId = socket.userId;
    socket.join(userId);

    const isFirstConnection = !userSocketMap.has(userId);
    if (isFirstConnection) {
      userSocketMap.set(userId, new Set());
    }
    userSocketMap.get(userId).add(socket.id);

    if (isFirstConnection) {
      io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));
    } else {
      socket.emit("getOnlineUsers", Array.from(userSocketMap.keys()));
    }

    // Echo/message relay endpoint for testing
    socket.on("testSendMessage", ({ receiverId, message }) => {
      const socketIds = getReceiverSocketIds(receiverId);
      socketIds.forEach((sid) => {
        io.to(sid).emit("newMessage", { senderId: socket.userId, message });
      });
    });

    socket.on("disconnect", () => {
      const sockets = userSocketMap.get(userId);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          userSocketMap.delete(userId);
          io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));
        }
      }
    });
  });

  return { server, io, userSocketMap, getReceiverSocketIds };
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE ITERATION 1: SOCKET.IO VERIFICATION");
  console.log("=================================================\n");

  const { server, io, userSocketMap, getReceiverSocketIds } = createTestServer();
  const PORT = 5088;
  const SERVER_URL = `http://localhost:${PORT}`;

  await new Promise((resolve) => server.listen(PORT, resolve));
  console.log(`Test Server running on ${SERVER_URL}\n`);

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

  try {
    // ----------------------------------------------------
    // TEST A: Unauthenticated connection rejected
    // ----------------------------------------------------
    console.log("TEST A: Unauthenticated connection");
    await new Promise((resolve) => {
      const client = Client(SERVER_URL, {
        transports: ["websocket"],
        autoConnect: true,
      });

      client.on("connect", () => {
        assert(false, "Unauthenticated client should NOT connect");
        client.disconnect();
        resolve();
      });

      client.on("connect_error", (err) => {
        assert(
          err.message.includes("Authentication error"),
          `Connection rejected with: "${err.message}"`
        );
        client.disconnect();
        resolve();
      });
    });

    // ----------------------------------------------------
    // TEST B: Invalid JWT connection rejected
    // ----------------------------------------------------
    console.log("\nTEST B: Invalid JWT");
    await new Promise((resolve) => {
      const client = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: {
          Cookie: "jwt=fake_tampered_token_xyz_123",
        },
      });

      client.on("connect", () => {
        assert(false, "Invalid JWT client should NOT connect");
        client.disconnect();
        resolve();
      });

      client.on("connect_error", (err) => {
        assert(
          err.message.includes("Authentication error"),
          `Connection rejected with: "${err.message}"`
        );
        client.disconnect();
        resolve();
      });
    });

    // ----------------------------------------------------
    // TEST C: Identity spoofing attempt
    // ----------------------------------------------------
    console.log("\nTEST C: Identity spoofing");
    const userAToken = createTestToken("user_A_id");
    await new Promise((resolve) => {
      // Connect as User A via cookie, but claim to be "victim_user_B" in query params
      const client = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: {
          Cookie: `jwt=${userAToken}`,
        },
        query: {
          userId: "victim_user_B",
        },
      });

      client.on("connect", () => {
        const hasVictimInMap = userSocketMap.has("victim_user_B");
        const hasUserAInMap = userSocketMap.has("user_A_id");

        assert(!hasVictimInMap, "Claimed query userId ('victim_user_B') was NOT added to userSocketMap");
        assert(hasUserAInMap, "Verified JWT userId ('user_A_id') was correctly registered");

        client.disconnect();
        resolve();
      });
    });

    // Wait a tick for disconnect cleanup
    await new Promise((r) => setTimeout(r, 100));

    // ----------------------------------------------------
    // TEST D: Two authenticated users messaging
    // ----------------------------------------------------
    console.log("\nTEST D: Two users messaging (User A <-> User B)");
    const userBToken = createTestToken("user_B_id");

    await new Promise((resolve) => {
      const clientA = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: { Cookie: `jwt=${userAToken}` },
      });

      const clientB = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: { Cookie: `jwt=${userBToken}` },
      });

      let aReceived = false;
      let bReceived = false;

      clientB.on("newMessage", (data) => {
        if (data.senderId === "user_A_id" && data.message === "Hello from A!") {
          bReceived = true;
          // Reply back to A
          clientB.emit("testSendMessage", { receiverId: "user_A_id", message: "Hello back from B!" });
        }
      });

      clientA.on("newMessage", (data) => {
        if (data.senderId === "user_B_id" && data.message === "Hello back from B!") {
          aReceived = true;
        }

        if (aReceived && bReceived) {
          assert(true, "User A and User B successfully exchanged messages");
          clientA.disconnect();
          clientB.disconnect();
          resolve();
        }
      });

      const aConnected = new Promise((r) => {
        if (clientA.connected) r();
        else clientA.on("connect", r);
      });
      const bConnected = new Promise((r) => {
        if (clientB.connected) r();
        else clientB.on("connect", r);
      });

      Promise.all([aConnected, bConnected]).then(() => {
        clientA.emit("testSendMessage", { receiverId: "user_B_id", message: "Hello from A!" });
      });
    });

    await new Promise((r) => setTimeout(r, 100));

    // ----------------------------------------------------
    // TEST E: Multiple tabs for User A
    // ----------------------------------------------------
    console.log("\nTEST E: Multiple active tabs/sockets for User A");
    let tab1 = null;
    let tab2 = null;

    await new Promise((resolve) => {
      tab1 = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: { Cookie: `jwt=${userAToken}` },
      });

      tab1.on("connect", () => {
        tab2 = Client(SERVER_URL, {
          transports: ["websocket"],
          extraHeaders: { Cookie: `jwt=${userAToken}` },
        });

        tab2.on("connect", () => {
          const userASockets = userSocketMap.get("user_A_id");
          assert(userASockets && userASockets.size === 2, `User A has exactly 2 tracked sockets (size = ${userASockets?.size})`);
          assert(userASockets.has(tab1.id), "Tab 1 socket is tracked");
          assert(userASockets.has(tab2.id), "Tab 2 socket is tracked");

          // Test that both tabs receive an incoming message for User A
          let tab1GotMessage = false;
          let tab2GotMessage = false;

          tab1.on("newMessage", () => { tab1GotMessage = true; check(); });
          tab2.on("newMessage", () => { tab2GotMessage = true; check(); });

          function check() {
            if (tab1GotMessage && tab2GotMessage) {
              assert(true, "Both Tab 1 and Tab 2 received the message delivered to User A");
              resolve();
            }
          }

          // Simulate incoming message to User A
          const recipientIds = getReceiverSocketIds("user_A_id");
          recipientIds.forEach((sid) => {
            io.to(sid).emit("newMessage", { senderId: "user_B_id", message: "Multi-tab broadcast test" });
          });
        });
      });
    });

    // ----------------------------------------------------
    // TEST F: Disconnect one tab (Tab 1)
    // ----------------------------------------------------
    console.log("\nTEST F: Disconnect one tab while other remains open");
    await new Promise((resolve) => {
      tab1.disconnect();

      setTimeout(() => {
        const userASockets = userSocketMap.get("user_A_id");
        assert(userSocketMap.has("user_A_id"), "User A is still present in userSocketMap");
        assert(userASockets && userASockets.size === 1, `User A still has 1 active socket (size = ${userASockets?.size})`);
        assert(!userASockets.has(tab1.id), "Tab 1 socket reference was cleanly removed");
        assert(userASockets.has(tab2.id), "Tab 2 socket remains active");

        // Verify Tab 2 still receives messages
        let tab2StillReceives = false;
        tab2.on("newMessage", (msg) => {
          if (msg.message === "Testing Tab 2 while Tab 1 closed") {
            tab2StillReceives = true;
            assert(true, "Remaining Tab 2 still receives messages");
            resolve();
          }
        });

        const recipientIds = getReceiverSocketIds("user_A_id");
        recipientIds.forEach((sid) => {
          io.to(sid).emit("newMessage", { senderId: "user_B_id", message: "Testing Tab 2 while Tab 1 closed" });
        });
      }, 100);
    });

    // ----------------------------------------------------
    // TEST G: Disconnect all tabs
    // ----------------------------------------------------
    console.log("\nTEST G: Disconnect all tabs (Tab 2 closed)");
    await new Promise((resolve) => {
      tab2.disconnect();

      setTimeout(() => {
        const hasUserA = userSocketMap.has("user_A_id");
        assert(!hasUserA, "User A was removed from userSocketMap after closing all tabs");
        assert(getReceiverSocketIds("user_A_id").length === 0, "Receiver socket IDs for User A is empty []");
        resolve();
      }, 100);
    });

    // ----------------------------------------------------
    // TEST H: Reconnect User A
    // ----------------------------------------------------
    console.log("\nTEST H: Reconnect User A");
    await new Promise((resolve) => {
      const reconnectedTab = Client(SERVER_URL, {
        transports: ["websocket"],
        extraHeaders: { Cookie: `jwt=${userAToken}` },
      });

      reconnectedTab.on("connect", () => {
        const userASockets = userSocketMap.get("user_A_id");
        assert(userASockets && userASockets.size === 1, "User A reconnected with exactly 1 clean socket reference");
        assert(userASockets.has(reconnectedTab.id), "Socket ID matches the new active connection");

        reconnectedTab.disconnect();
        resolve();
      });
    });

    await new Promise((r) => setTimeout(r, 100));

    // Summary
    console.log("\n=================================================");
    console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
    console.log("=================================================");

    io.close();
    server.close();

    if (failed > 0) {
      process.exit(1);
    } else {
      process.exit(0);
    }
  } catch (err) {
    console.error("Test execution error:", err);
    io.close();
    server.close();
    process.exit(1);
  }
}

runTests();
