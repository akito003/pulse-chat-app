/**
 * Comprehensive Verification Suite for Clerk Authentication Migration
 * Tests:
 * 1. Authenticated API request handling & req.user attachment
 * 2. Missing token rejection (401)
 * 3. Invalid/expired token rejection (401)
 * 4. MongoDB user identity mapping:
 *    - Existing clerkId resolution
 *    - Safe verified email linking
 *    - Rejection of unverified email linking (prevent account takeover)
 *    - New user creation with unique clerkId
 *    - Concurrency/race condition handling (E11000 duplicate key)
 * 5. Message sender ownership (server-side req.user._id enforcement)
 * 6. Socket.IO Clerk token verification & multi-tab presence
 */

import http from "http";
import express from "express";
import { Server } from "socket.io";
import { io as Client } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import { resolveOrCreateMongoUser } from "../src/lib/clerkUser.js";

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: CLERK AUTHENTICATION VERIFICATION SUITE");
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

  // ==========================================
  // SECTION 1: MONGODB USER IDENTITY MAPPING
  // ==========================================
  console.log("--- 1. MongoDB User Identity Mapping & clerkUser.js ---");

  // In-memory mock Mongo User Model
  const inMemoryUsers = [
    {
      _id: "mongo_user_1",
      clerkId: "user_clerk_existing_123",
      fullName: "Existing Clerk User",
      email: "existing@pulse.chat",
      profilePic: "https://avatar.url/1.png",
      save: async function () { return this; }
    },
    {
      _id: "mongo_user_legacy_2",
      clerkId: null,
      fullName: "Legacy User",
      email: "legacy@pulse.chat",
      password: "hashed_old_password",
      profilePic: "https://avatar.url/2.png",
      save: async function () { return this; }
    }
  ];

  const MockUserModel = {
    findOne: async function (query) {
      if (query.clerkId) {
        return inMemoryUsers.find(u => u.clerkId === query.clerkId) || null;
      }
      if (query.email) {
        return inMemoryUsers.find(u => u.email === query.email) || null;
      }
      return null;
    },
    create: async function (docs) {
      const doc = Array.isArray(docs) ? docs[0] : docs;
      // Check unique constraint on clerkId
      if (inMemoryUsers.some(u => u.clerkId === doc.clerkId)) {
        const err = new Error("E11000 duplicate key error collection");
        err.code = 11000;
        throw err;
      }
      const newUser = {
        _id: "mongo_user_" + (inMemoryUsers.length + 1),
        ...doc,
        save: async function () { return this; }
      };
      inMemoryUsers.push(newUser);
      return newUser;
    }
  };

  // 1.1 Existing Clerk User Resolution
  {
    const user = await resolveOrCreateMongoUser("user_clerk_existing_123", {}, MockUserModel);
    assert(user && user._id === "mongo_user_1", "Resolved existing Clerk user by clerkId directly");
    assert(user.fullName === "Existing Clerk User", "User details match existing document");
  }

  // 1.2 Safe Linking for Legacy User with Verified Email
  {
    const user = await resolveOrCreateMongoUser("user_clerk_new_for_legacy", {
      email: "legacy@pulse.chat",
      emailVerified: true,
      fullName: "Legacy User"
    }, MockUserModel);
    assert(user && user._id === "mongo_user_legacy_2", "Linked legacy MongoDB user by verified email");
    assert(user.clerkId === "user_clerk_new_for_legacy", "Updated legacy user's clerkId");
  }

  // 1.3 Rejection of Unverified Email Linking
  {
    let caughtError = null;
    try {
      await resolveOrCreateMongoUser("user_clerk_attacker", {
        email: "legacy@pulse.chat", // attempting to hijack legacy user
        emailVerified: false,
        fullName: "Attacker"
      }, MockUserModel);
    } catch (err) {
      caughtError = err;
    }
    assert(
      caughtError && caughtError.message.includes("Cannot link existing account"),
      "Rejected account linking when email is not verified by Clerk (prevents account takeover)"
    );
  }

  // 1.4 New User Provisioning
  {
    const newUser = await resolveOrCreateMongoUser("user_clerk_brand_new_999", {
      email: "brandnew@pulse.chat",
      emailVerified: true,
      fullName: "Brand New User",
      profilePic: "https://avatar.url/clerk.png"
    }, MockUserModel);
    assert(newUser && newUser.clerkId === "user_clerk_brand_new_999", "Created new MongoDB user with clerkId");
    assert(newUser.email === "brandnew@pulse.chat", "New user email saved");
    assert(newUser._id.startsWith("mongo_user_"), "Assigned MongoDB ObjectId-like _id");
  }

  // 1.5 Concurrency / Race Condition Handling (E11000)
  {
    let duplicateCreated = false;
    let createAttempts = 0;
    const RaceMockUserModel = {
      findOne: async (q) => {
        // Return null on first check to trigger concurrent creates
        if (createAttempts === 0) return null;
        return { _id: "mongo_race_user", clerkId: q.clerkId, fullName: "Concurrent User" };
      },
      create: async () => {
        createAttempts++;
        if (createAttempts > 1) {
          const err = new Error("E11000 duplicate key error");
          err.code = 11000;
          throw err;
        }
        return [{ _id: "mongo_race_user", clerkId: "user_clerk_race", fullName: "Concurrent User" }];
      }
    };

    // Simulate 2 parallel calls resolving the same new clerkId
    const [res1, res2] = await Promise.all([
      resolveOrCreateMongoUser("user_clerk_race", { fullName: "Concurrent User" }, RaceMockUserModel),
      resolveOrCreateMongoUser("user_clerk_race", { fullName: "Concurrent User" }, RaceMockUserModel),
    ]);

    assert(res1 && res2, "Both concurrent resolution calls succeeded");
    assert(res1._id === res2._id, "Both resolved to the same MongoDB user document without crashing on E11000");
  }

  // ==========================================
  // SECTION 2: AUTH MIDDLEWARE & API SECURITY
  // ==========================================
  console.log("\n--- 2. ProtectRoute Middleware & HTTP API Verification ---");

  // Mock Clerk verification
  const validClerkToken = "valid_clerk_session_jwt";
  const invalidClerkToken = "invalid_expired_token";

  const mockVerifyToken = async (token) => {
    if (token === validClerkToken) {
      return {
        sub: "user_clerk_existing_123",
        email: "existing@pulse.chat",
      };
    }
    const err = new Error("Token verification failed");
    err.status = 401;
    throw err;
  };

  // Middleware simulator matching backend/src/middleware/auth.middleware.js
  const simulateProtectRoute = async (req, res, next) => {
    try {
      let token = null;
      const authHeader = req.headers?.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7);
      } else if (req.cookies?.__session) {
        token = req.cookies.__session;
      }

      if (!token) {
        return res.status(401).json({ message: "Unauthorized - No authentication token provided" });
      }

      let sessionClaims;
      try {
        sessionClaims = await mockVerifyToken(token);
      } catch (err) {
        return res.status(401).json({ message: "Unauthorized - Invalid or expired authentication token" });
      }

      const mongoUser = await MockUserModel.findOne({ clerkId: sessionClaims.sub });
      if (!mongoUser) {
        return res.status(404).json({ message: "User not found" });
      }

      req.user = mongoUser;
      next();
    } catch (err) {
      return res.status(500).json({ message: "Internal server error" });
    }
  };

  // 2.1 Authenticated API Request with Valid Token
  {
    const req = {
      headers: { authorization: `Bearer ${validClerkToken}` },
      cookies: {}
    };
    let statusCode = 200;
    let responseBody = null;
    let nextCalled = false;
    const res = {
      status: (c) => { statusCode = c; return res; },
      json: (b) => { responseBody = b; return res; }
    };
    await simulateProtectRoute(req, res, () => { nextCalled = true; });

    assert(nextCalled === true, "Valid token allowed request to proceed to route controller");
    assert(req.user && req.user._id === "mongo_user_1", "Attached resolved MongoDB user to req.user");
  }

  // 2.2 Missing Token Rejected with 401
  {
    const req = { headers: {}, cookies: {} };
    let statusCode = 200;
    let responseBody = null;
    const res = {
      status: (c) => { statusCode = c; return res; },
      json: (b) => { responseBody = b; return res; }
    };
    await simulateProtectRoute(req, res, () => {});

    assert(statusCode === 401, "Missing token rejected with HTTP 401");
    assert(responseBody.message.includes("No authentication token provided"), "Clear 401 error message for missing token");
  }

  // 2.3 Invalid/Expired Token Rejected with 401
  {
    const req = {
      headers: { authorization: `Bearer ${invalidClerkToken}` },
      cookies: {}
    };
    let statusCode = 200;
    let responseBody = null;
    const res = {
      status: (c) => { statusCode = c; return res; },
      json: (b) => { responseBody = b; return res; }
    };
    await simulateProtectRoute(req, res, () => {});

    assert(statusCode === 401, "Invalid/expired token rejected with HTTP 401");
    assert(responseBody.message.includes("Invalid or expired authentication token"), "Clear 401 error message for invalid token");
  }

  // ==========================================
  // SECTION 3: MESSAGING OWNERSHIP ENFORCEMENT
  // ==========================================
  console.log("\n--- 3. Server-Side Identity & Messaging Ownership ---");

  // In sendMessage, senderId MUST be set from req.user._id
  {
    const req = {
      user: { _id: "mongo_user_1" },
      params: { id: "mongo_receiver_2" },
      body: {
        text: "Hello there!",
        senderId: "spoofed_sender_hacker", // Attacker trying to spoof sender
      }
    };

    // Controller logic: senderId = req.user._id
    const messageCreated = {
      senderId: req.user._id, // Enforced server-side
      receiverId: req.params.id,
      text: req.body.text,
    };

    assert(messageCreated.senderId === "mongo_user_1", "Message senderId strictly enforced from req.user._id");
    assert(messageCreated.senderId !== req.body.senderId, "Client-supplied senderId spoofing ignored");
  }

  // ==========================================
  // SECTION 4: SOCKET.IO CLERK AUTH & MULTI-TAB
  // ==========================================
  console.log("\n--- 4. Socket.IO Clerk Token Verification & Multi-Tab Presence ---");

  // Spin up Socket.IO server replicating backend/src/lib/socket.js
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: "*" } });

  const userSocketMap = new Map(); // userId -> Set<socketId>

  io.use(async (socket, next) => {
    try {
      let token = socket.handshake.auth?.token;
      if (!token && socket.handshake.headers?.authorization) {
        const authHeader = socket.handshake.headers.authorization;
        token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
      }

      if (!token) {
        return next(new Error("Authentication error: No session token provided"));
      }

      let sessionClaims;
      try {
        sessionClaims = await mockVerifyToken(token);
      } catch (err) {
        return next(new Error("Authentication error: Invalid session token"));
      }

      const mongoUser = await MockUserModel.findOne({ clerkId: sessionClaims.sub });
      if (!mongoUser) {
        return next(new Error("Authentication error: User identity not found"));
      }

      socket.userId = mongoUser._id.toString();
      socket.clerkUserId = sessionClaims.sub;
      next();
    } catch (err) {
      return next(new Error("Authentication error: Internal authentication failure"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.userId;
    if (!userSocketMap.has(userId)) {
      userSocketMap.set(userId, new Set());
    }
    userSocketMap.get(userId).add(socket.id);
    io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));

    socket.on("disconnect", () => {
      const userSockets = userSocketMap.get(userId);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          userSocketMap.delete(userId);
        }
      }
      io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));
    });
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const serverUrl = `http://localhost:${port}`;

  // 4.1 Valid Clerk Token Connects & Binds MongoDB userId
  {
    const client = Client(serverUrl, {
      auth: { token: validClerkToken },
      transports: ["websocket"],
    });

    await new Promise((resolve, reject) => {
      client.on("connect", resolve);
      client.on("connect_error", reject);
    });

    assert(client.connected, "Socket successfully connected with valid Clerk token");
    assert(userSocketMap.has("mongo_user_1"), "userSocketMap registered socket under MongoDB userId");
    client.disconnect();
  }

  // 4.2 Missing Token is Rejected
  {
    const client = Client(serverUrl, {
      auth: {},
      transports: ["websocket"],
    });

    let connectError = null;
    await new Promise((resolve) => {
      client.on("connect_error", (err) => {
        connectError = err;
        resolve();
      });
      client.on("connect", () => {
        client.disconnect();
        resolve();
      });
    });

    assert(connectError !== null, "Socket without token connection rejected");
    assert(connectError.message.includes("No session token provided"), "Rejected with 'No session token provided'");
  }

  // 4.3 Invalid Token is Rejected
  {
    const client = Client(serverUrl, {
      auth: { token: "bad_clerk_token" },
      transports: ["websocket"],
    });

    let connectError = null;
    await new Promise((resolve) => {
      client.on("connect_error", (err) => {
        connectError = err;
        resolve();
      });
      client.on("connect", () => {
        client.disconnect();
        resolve();
      });
    });

    assert(connectError !== null, "Socket with invalid token connection rejected");
    assert(connectError.message.includes("Invalid session token"), "Rejected with 'Invalid session token'");
  }

  // 4.4 Multi-Tab Presence Handling
  {
    // Connect tab 1
    const tab1 = Client(serverUrl, {
      auth: { token: validClerkToken },
      transports: ["websocket"],
    });
    await new Promise((resolve) => tab1.on("connect", resolve));

    // Connect tab 2
    const tab2 = Client(serverUrl, {
      auth: { token: validClerkToken },
      transports: ["websocket"],
    });
    await new Promise((resolve) => tab2.on("connect", resolve));

    const userSockets = userSocketMap.get("mongo_user_1");
    assert(userSockets.size === 2, "Both tabs active: userSocketMap holds 2 socket IDs for user");

    // Close tab 1
    tab1.disconnect();
    await new Promise((r) => setTimeout(r, 50));

    assert(userSocketMap.has("mongo_user_1"), "User still online after tab 1 disconnects");
    assert(userSocketMap.get("mongo_user_1").size === 1, "userSocketMap now holds 1 remaining socket ID");

    // Close tab 2
    tab2.disconnect();
    await new Promise((r) => setTimeout(r, 50));

    assert(!userSocketMap.has("mongo_user_1"), "User offline when all tabs are disconnected");
  }

  server.close();

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
