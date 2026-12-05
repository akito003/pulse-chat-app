/**
 * Comprehensive Automated Verification Suite for Pulse Friends & Friend Requests System (Backend)
 *
 * Covers:
 * 1-13: Friendship model, lifecycle, validation, races, and E11000 duplicate-key handling
 * 14-16: Message send/read authorization & historical conversation preservation
 * 17: Socket.IO typing authorization & unfriend cleanup
 * 18, 20: Media upload signature/attachment friendship authorization & Cloudinary retry integrity
 * 19: Friend-scoped online presence & multi-tab disconnect/accept/unfriend sync
 */

import http from "http";
import express from "express";
import { Server } from "socket.io";
import { clerkMiddleware } from "@clerk/express";
import cloudinary from "../src/lib/cloudinary.js";
import { io as Client } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import Friendship, { buildPairKey, isValidObjectId } from "../src/models/friendship.model.js";
import {
  areUsersFriends,
  canUsersReadConversation,
  getAcceptedFriendIds,
} from "../src/lib/friendship.js";
import {
  cancelFriendRequest,
  discoverUsers,
  getFriendRequests,
  getFriends,
  removeFriend,
  respondToFriendRequest,
  sendFriendRequest,
} from "../src/controllers/friend.controller.js";
import friendRoutes from "../src/routes/friend.route.js";
import {
  getMessages,
  getUsersForSidebar,
  searchUsers,
  sendMessage,
} from "../src/controllers/message.controller.js";
import {
  createUploadSignature,
  verifyAndClaimMessageUpload,
} from "../src/controllers/media.controller.js";
import { createPresenceManager, createTypingManager } from "../src/lib/socket.js";

process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "test_cloud";
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || "test_key";
process.env.CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || "test_secret_12345";
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";
const USER_D = "65000000000000000000000d";

function createInMemoryBackend(initialUsers = []) {
  const users = initialUsers.map((u) => ({ ...u }));
  const friendships = [];
  const messages = [];
  const uploads = [];
  let seq = 1;
  let forceRaceInsertForPairKey = null;

  function makeUserObj(u) {
    const copy = { ...u };
    return {
      ...copy,
      toObject: () => ({ ...copy }),
    };
  }

  function matchCondition(doc, cond = {}) {
    for (const [k, v] of Object.entries(cond)) {
      if (k === "$or") {
        if (!v.some((branch) => matchCondition(doc, branch))) return false;
        continue;
      }
      if (v && typeof v === "object" && !Array.isArray(v)) {
        if (v.$ne !== undefined && doc[k]?.toString() === v.$ne?.toString()) return false;
        if (v.$in !== undefined) {
          const allowed = v.$in.map((x) => x?.toString());
          if (!allowed.includes(doc[k]?.toString())) return false;
        }
        if (v.$regex !== undefined) {
          const rx = new RegExp(v.$regex, v.$options || "");
          if (!rx.test(doc[k] || "")) return false;
        }
        if (v.$gt !== undefined && !(new Date(doc[k]) > v.$gt)) return false;
        continue;
      }
      if (doc[k]?.toString() !== v?.toString()) return false;
    }
    return true;
  }

  function applySelect(doc, selectStr = "") {
    if (!selectStr) return { ...doc };
    const fields = selectStr.split(/\s+/).filter(Boolean);
    const includeMode = fields.some((f) => !f.startsWith("-"));
    const copy = {};
    if (includeMode) {
      for (const f of fields) {
        if (doc[f] !== undefined) copy[f] = doc[f];
      }
      if (!fields.includes("-_id") && doc._id !== undefined) copy._id = doc._id;
    } else {
      Object.assign(copy, doc);
      for (const f of fields) {
        if (f.startsWith("-")) delete copy[f.slice(1)];
      }
    }
    return copy;
  }

  const UserModel = {
    find: (query = {}) => {
      let selectStr = "";
      let limitNum = null;
      const exec = async () => {
        const matched = users
          .filter((u) => matchCondition(u, query))
          .map((u) => {
            const selected = applySelect(u, selectStr);
            selected.toObject = () => ({ ...selected });
            return selected;
          });
        return limitNum ? matched.slice(0, limitNum) : matched;
      };
      const chain = {
        select: (s) => { selectStr = s; return chain; },
        limit: (n) => { limitNum = n; return chain; },
        then: (res, rej) => exec().then(res, rej),
      };
      return chain;
    },
    findById: (id) => {
      let selectStr = "";
      const exec = async () => {
        const found = users.find((u) => u._id.toString() === id?.toString());
        if (!found) return null;
        return makeUserObj(applySelect(found, selectStr));
      };
      const chain = {
        select: (s) => { selectStr = s; return chain; },
        then: (res, rej) => exec().then(res, rej),
      };
      return chain;
    },
  };

  const FriendshipModel = {
    _docs: friendships,
    setForceDuplicateRaceOnce: (pairKey) => {
      forceRaceInsertForPairKey = pairKey;
    },
    find: async (query = {}) => friendships.filter((f) => matchCondition(f, query)),
    findOne: async (query = {}) => friendships.find((f) => matchCondition(f, query)) || null,
    findById: async (id) => friendships.find((f) => f._id.toString() === id?.toString()) || null,
    exists: async (query = {}) => friendships.some((f) => matchCondition(f, query)),
    create: async (doc) => {
      const pairKey = buildPairKey(doc.requester, doc.recipient);
      if (!pairKey) throw new Error("Invalid self or ID");
      if (forceRaceInsertForPairKey && forceRaceInsertForPairKey === pairKey) {
        forceRaceInsertForPairKey = null;
        // Inject a concurrent reverse pending doc right before throwing E11000
        friendships.push({
          _id: `66000000000000000000${String(seq++).padStart(4, "0")}`,
          requester: doc.recipient,
          recipient: doc.requester,
          pairKey,
          status: "pending",
          respondedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const err = new Error("E11000 duplicate key error collection: friendships index: pairKey_1");
        err.code = 11000;
        throw err;
      }
      if (friendships.some((f) => f.pairKey === pairKey)) {
        const err = new Error("E11000 duplicate key error collection: friendships index: pairKey_1");
        err.code = 11000;
        throw err;
      }
      const created = {
        _id: `66000000000000000000${String(seq++).padStart(4, "0")}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        respondedAt: null,
        ...doc,
        pairKey,
      };
      friendships.push(created);
      return created;
    },
    findOneAndUpdate: async (filter, update, opts = {}) => {
      const found = friendships.find((f) => matchCondition(f, filter));
      if (!found) return null;
      if (update.$set) Object.assign(found, update.$set);
      found.updatedAt = new Date();
      return found;
    },
  };

  const MessageModel = {
    _docs: messages,
    aggregate: async (pipeline) => {
      // Simulate getUsersForSidebar aggregation pipeline
      const matchOr = pipeline[0]?.$match?.$or || [];
      const myId = matchOr[0]?.senderId?.toString();
      const myMsgs = messages
        .filter(
          (m) => m.senderId.toString() === myId || m.receiverId.toString() === myId
        )
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      const grouped = new Map();
      for (const m of myMsgs) {
        const peer = m.senderId.toString() === myId ? m.receiverId : m.senderId;
        const peerKey = peer.toString();
        if (!grouped.has(peerKey)) {
          grouped.set(peerKey, { _id: peer, lastMessage: m });
        }
      }
      return Array.from(grouped.values());
    },
    find: (query) => {
      let sortOrder = 1;
      const exec = async () => {
        const list = messages.filter((m) => matchCondition(m, query));
        return list.sort((a, b) => sortOrder * (new Date(a.createdAt) - new Date(b.createdAt)));
      };
      const chain = {
        sort: (s) => { sortOrder = s.createdAt || 1; return chain; },
        then: (res, rej) => exec().then(res, rej),
      };
      return chain;
    },
    findOne: async (query) => messages.find((m) => matchCondition(m, query)) || null,
    exists: async (query) => messages.some((m) => matchCondition(m, query)),
  };

  const MediaUploadModel = {
    _docs: uploads,
    create: async (doc) => {
      const created = { _id: `mu_${seq++}`, ...doc };
      uploads.push(created);
      return created;
    },
    findOne: async (query) => uploads.find((u) => matchCondition(u, query)) || null,
    findOneAndUpdate: async (filter, update) => {
      const found = uploads.find((u) => matchCondition(u, filter));
      if (!found) return null;
      if (update.$set) Object.assign(found, update.$set);
      return found;
    },
    updateOne: async (filter, update) => {
      const found = uploads.find((u) => matchCondition(u, filter));
      if (found && update.$set) Object.assign(found, update.$set);
      return { modifiedCount: found ? 1 : 0 };
    },
  };

  function createMessageDoc(data) {
    const doc = {
      _id: `67000000000000000000${String(seq++).padStart(4, "0")}`,
      createdAt: new Date(),
      ...data,
    };
    return {
      ...doc,
      save: async () => {
        messages.push(doc);
        return doc;
      },
    };
  }

  return { users, friendships, messages, uploads, UserModel, FriendshipModel, MessageModel, MediaUploadModel, createMessageDoc };
}

function createMockIoAndSockets() {
  const emitted = [];
  const socketMap = new Map();
  const ioServer = {
    to: (target) => ({
      emit: (event, payload) => emitted.push({ target, event, payload }),
    }),
  };
  const registerSocket = (userId, socketId) => {
    if (!socketMap.has(userId)) socketMap.set(userId, new Set());
    socketMap.get(userId).add(socketId);
  };
  const getSocketIdsFn = (userId) => Array.from(socketMap.get(userId?.toString()) || []);
  const isUserOnlineFn = (userId) => (socketMap.get(userId?.toString())?.size || 0) > 0;
  return { emitted, socketMap, ioServer, registerSocket, getSocketIdsFn, isUserOnlineFn };
}

function invokeCtrl(fn, req, deps) {
  let statusCode = 200;
  let body = null;
  const res = {
    status: (code) => { statusCode = code; return res; },
    json: (payload) => { body = payload; return res; },
  };
  return fn(req, res, deps).then(() => ({ status: statusCode, body }));
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: BACKEND FRIENDS SYSTEM TEST SUITE");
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

  const baseUsers = [
    { _id: USER_A, fullName: "Alice", email: "alice@pulse.chat", password: "secret", clerkId: "clk_a", profilePic: "a.png" },
    { _id: USER_B, fullName: "Bob", email: "bob@pulse.chat", password: "secret", clerkId: "clk_b", profilePic: "b.png" },
    { _id: USER_C, fullName: "Charlie", email: "charlie@pulse.chat", password: "secret", clerkId: "clk_c", profilePic: "c.png" },
    { _id: USER_D, fullName: "Diana", email: "diana@pulse.chat", password: "secret", clerkId: "clk_d", profilePic: "d.png" },
  ];

  // ----------------------------------------------------
  // TEST 1-5: Model pairKey, self-request, invalid ID, send, duplicate, reverse
  // ----------------------------------------------------
  console.log("TEST 1-5: Schema pairKey, validation, send, duplicate, reverse prevention");
  {
    assert(buildPairKey(USER_A, USER_B) === buildPairKey(USER_B, USER_A), "pairKey is canonical regardless of order");
    assert(buildPairKey(USER_A, USER_A) === null, "pairKey rejects same user");
    assert(!isValidObjectId("bad-id"), "isValidObjectId rejects malformed ID");

    let selfErr = null;
    try {
      await new Friendship({ requester: USER_A, recipient: USER_A }).validate();
    } catch (e) {
      selfErr = e;
    }
    assert(Boolean(selfErr), "Mongoose Friendship model rejects self-friendship");

    const db = createInMemoryBackend(baseUsers);
    const sock = createMockIoAndSockets();
    sock.registerSocket(USER_A, "sock_a1");
    sock.registerSocket(USER_A, "sock_a2");
    sock.registerSocket(USER_B, "sock_b1");
    sock.registerSocket(USER_C, "sock_c1");

    const deps = {
      ...db,
      ...sock,
      syncPresenceFn: async () => {},
      clearTypingPairFn: () => {},
    };

    // Self request rejected 400
    const selfRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: USER_A },
      headers: {},
    }, deps);
    assert(selfRes.status === 400, "Self-request rejected with 400");

    // Invalid ObjectId rejected 400
    const invalidRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: "invalid-id" },
      headers: {},
    }, deps);
    assert(invalidRes.status === 400, "Invalid target userId rejected with 400");

    // Nonexistent user 404
    const missingRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: "650000000000000000000099" },
      headers: {},
    }, deps);
    assert(missingRes.status === 404, "Nonexistent userId rejected with 404");

    // Send A -> B (from sock_a1)
    const sendRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: USER_B },
      headers: { "x-socket-id": "sock_a1" },
    }, deps);
    assert(sendRes.status === 201 && sendRes.body.status === "pending", "A sends friend request to B (201)");
    assert(db.friendships.length === 1, "Created 1 Friendship record");
    assert(sock.emitted.some((e) => e.target === "sock_b1" && e.event === "friend:request_received"), "B received friend:request_received");
    assert(sock.emitted.some((e) => e.target === "sock_a2" && e.event === "friend:request_received"), "A tab 2 received multi-tab sync");
    assert(!sock.emitted.some((e) => e.target === "sock_a1"), "Initiating tab was not redundantly emitted to");
    assert(!sock.emitted.some((e) => e.target === "sock_c1"), "Unrelated user C received no event");

    // Duplicate outgoing request A -> B returns 409
    const dupRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: USER_B },
      headers: {},
    }, deps);
    assert(dupRes.status === 409 && dupRes.body.code === "REQUEST_ALREADY_SENT", "Duplicate outgoing request returns 409");
    assert(db.friendships.length === 1, "No duplicate record created");

    // Reverse request B -> A while A -> B is pending returns 409 INCOMING_REQUEST_EXISTS
    const revRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[1],
      params: { userId: USER_A },
      headers: {},
    }, deps);
    assert(revRes.status === 409 && revRes.body.code === "INCOMING_REQUEST_EXISTS", "Reverse request returns 409 identifying incoming request");
    assert(db.friendships.length === 1, "No reverse duplicate record created");
  }

  // ----------------------------------------------------
  // TEST 6-12: Auth, Accept, Reject, Cancel, Unfriend, Re-request after reject & remove
  // ----------------------------------------------------
  console.log("\nTEST 6-12: Respond authorization, Accept, Reject, Cancel, Unfriend & Re-request");
  {
    const db = createInMemoryBackend(baseUsers);
    const sock = createMockIoAndSockets();
    sock.registerSocket(USER_A, "sock_a");
    sock.registerSocket(USER_B, "sock_b");
    let clearedTyping = null;
    let syncedUsers = null;
    const deps = {
      ...db,
      ...sock,
      syncPresenceFn: async (ids) => { syncedUsers = ids; },
      clearTypingPairFn: (a, b) => { clearedTyping = [a, b]; },
    };

    // A -> B
    const req1 = await invokeCtrl(sendFriendRequest, { user: baseUsers[0], params: { userId: USER_B }, headers: {} }, deps);
    const req1Id = req1.body.requestId;

    // Requester A cannot accept their own sent request (403)
    const unauthA = await invokeCtrl(respondToFriendRequest, {
      user: baseUsers[0],
      params: { requestId: req1Id },
      body: { action: "accept" },
      headers: {},
    }, deps);
    assert(unauthA.status === 403, "Original requester cannot respond to outgoing request (403)");

    // Stranger C cannot reject A->B request (403)
    const unauthC = await invokeCtrl(respondToFriendRequest, {
      user: baseUsers[2],
      params: { requestId: req1Id },
      body: { action: "reject" },
      headers: {},
    }, deps);
    assert(unauthC.status === 403, "Unrelated user C cannot respond to request (403)");

    // Recipient B cannot cancel outgoing request as requester (403)
    const unauthCancel = await invokeCtrl(cancelFriendRequest, {
      user: baseUsers[1],
      params: { userId: USER_A },
      headers: {},
    }, deps);
    assert(unauthCancel.status === 403, "Recipient cannot cancel sender's request (403)");

    // Original requester A cancels outgoing request
    const cancelRes = await invokeCtrl(cancelFriendRequest, {
      user: baseUsers[0],
      params: { userId: USER_B },
      headers: {},
    }, deps);
    assert(cancelRes.status === 200 && db.friendships[0].status === "removed", "Requester cancels pending request (200)");
    assert(sock.emitted.some((e) => e.target === "sock_b" && e.event === "friend:request_cancelled"), "B received friend:request_cancelled");

    // Re-request after cancel/removal (in reverse: B -> A!)
    const req2 = await invokeCtrl(sendFriendRequest, { user: baseUsers[1], params: { userId: USER_A }, headers: {} }, deps);
    assert(req2.status === 201 && req2.body.status === "pending", "B can send new request after previous cancellation/removal");

    // A rejects B's request
    const rejectRes = await invokeCtrl(respondToFriendRequest, {
      user: baseUsers[0],
      params: { requestId: req2.body.requestId },
      body: { action: "reject" },
      headers: {},
    }, deps);
    assert(rejectRes.status === 200 && db.friendships[0].status === "rejected", "Recipient A rejects B's request (200)");
    assert(sock.emitted.some((e) => e.target === "sock_b" && e.event === "friend:request_rejected"), "B received friend:request_rejected");

    // Re-request after rejection
    const req3 = await invokeCtrl(sendFriendRequest, { user: baseUsers[1], params: { userId: USER_A }, headers: {} }, deps);
    assert(req3.status === 201, "Allowed to re-request after previous rejection");

    // Check incoming/outgoing lists before accept
    const aReqs = await invokeCtrl(getFriendRequests, { user: baseUsers[0] }, deps);
    assert(aReqs.body.incoming.length === 1 && aReqs.body.outgoing.length === 0, "A sees 1 incoming and 0 outgoing");

    // A accepts B
    const acceptRes = await invokeCtrl(respondToFriendRequest, {
      user: baseUsers[0],
      params: { requestId: req3.body.requestId },
      body: { action: "accept" },
      headers: {},
    }, deps);
    assert(acceptRes.status === 200 && db.friendships[0].status === "accepted", "Recipient A accepts B (200)");
    assert(Boolean(db.friendships[0].respondedAt), "respondedAt set on acceptance");
    assert(syncedUsers?.includes(USER_A) && syncedUsers?.includes(USER_B), "Synced online presence on accept");

    // Friends list for B includes A without sensitive fields
    const bFriends = await invokeCtrl(getFriends, { user: baseUsers[1] }, deps);
    assert(bFriends.body.length === 1 && bFriends.body[0]._id === USER_A, "getFriends returns accepted friend A");
    assert(bFriends.body[0].password === undefined && bFriends.body[0].email === undefined && bFriends.body[0].clerkId === undefined, "No sensitive fields exposed in getFriends");

    // Add a persisted message between A and B before unfriending
    await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "Keep this history!" },
      headers: {},
    }, { ...deps, verifyUpload: undefined });
    assert(db.messages.length === 1, "Message sent while friends");

    // Unfriend
    const unfriendRes = await invokeCtrl(removeFriend, {
      user: baseUsers[1],
      params: { userId: USER_A },
      headers: {},
    }, deps);
    assert(unfriendRes.status === 200 && db.friendships[0].status === "removed", "Unfriend sets status to removed (200)");
    assert(db.messages.length === 1, "Message history preserved after unfriending");
    assert(Array.isArray(clearedTyping) && clearedTyping.includes(USER_A) && clearedTyping.includes(USER_B), "Cleared typing pair on unfriend");
    assert(sock.emitted.some((e) => e.target === "sock_a" && e.event === "friend:removed"), "A received friend:removed");

    // Re-request after unfriend
    const req4 = await invokeCtrl(sendFriendRequest, { user: baseUsers[0], params: { userId: USER_B }, headers: {} }, deps);
    assert(req4.status === 201, "Allowed to re-request after unfriend removal");
  }

  // ----------------------------------------------------
  // TEST 13: Concurrent request E11000 race & concurrent accept/reject race
  // ----------------------------------------------------
  console.log("\nTEST 13: Concurrent request E11000 duplicate-key race & accept/reject race");
  {
    const db = createInMemoryBackend(baseUsers);
    const sock = createMockIoAndSockets();
    const deps = { ...db, ...sock, syncPresenceFn: async () => {}, clearTypingPairFn: () => {} };

    // Simulate E11000 race: A->B tries to insert right as B->A wins the unique pairKey index
    db.FriendshipModel.setForceDuplicateRaceOnce(buildPairKey(USER_A, USER_B));
    const racedRes = await invokeCtrl(sendFriendRequest, {
      user: baseUsers[0],
      params: { userId: USER_B },
      headers: {},
    }, deps);
    assert(racedRes.status === 409 && racedRes.body.code === "INCOMING_REQUEST_EXISTS", "E11000 duplicate-key race resolves safely with 409 INCOMING_REQUEST_EXISTS");
    assert(db.friendships.length === 1, "Only one friendship doc exists after E11000 race");

    // Concurrent accept + reject on the pending request -> strictly one 200, one 409
    const reqId = db.friendships[0]._id;
    const [r1, r2] = await Promise.all([
      invokeCtrl(respondToFriendRequest, { user: baseUsers[0], params: { requestId: reqId }, body: { action: "accept" }, headers: {} }, deps),
      invokeCtrl(respondToFriendRequest, { user: baseUsers[0], params: { requestId: reqId }, body: { action: "reject" }, headers: {} }, deps),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert(statuses[0] === 200 && statuses[1] === 409, `Concurrent accept/reject yields [200, 409], got ${JSON.stringify(statuses)}`);
  }

  // ----------------------------------------------------
  // TEST 14-16 & Discover Privacy: Messaging auth, History preservation, Unrelated 403, Sidebar history-only
  // ----------------------------------------------------
  console.log("\nTEST 14-16: Send 403 non-friends, historical read after unfriend, unrelated 403, discover privacy, sidebar");
  {
    const db = createInMemoryBackend(baseUsers);
    const sock = createMockIoAndSockets();
    sock.registerSocket(USER_B, "sock_b");
    sock.registerSocket(USER_C, "sock_c");
    const deps = { ...db, ...sock, syncPresenceFn: async () => {}, clearTypingPairFn: () => {} };

    // Pre-existing historical messages between A and B WITHOUT any friendship record (legacy conversation compatibility)
    db.messages.push({
      _id: "670000000000000000000101",
      senderId: USER_A,
      receiverId: USER_B,
      text: "Legacy message from before friendship feature",
      createdAt: new Date(Date.now() - 10000),
    });

    // Discover users hides C's online status (non-friend) and includes relationshipState
    const discBefore = await invokeCtrl(discoverUsers, { user: baseUsers[0], query: { q: "" } }, deps);
    const bobDisc = discBefore.body.find((u) => u._id === USER_B);
    const charlieDisc = discBefore.body.find((u) => u._id === USER_C);
    assert(bobDisc && !bobDisc.isOnline && bobDisc.relationshipState === "none", "Non-friend Bob shows isOnline:false and relationshipState:'none'");
    assert(charlieDisc && !charlieDisc.isOnline && charlieDisc.password === undefined && charlieDisc.email === undefined, "Charlie online status and email hidden");

    // Sidebar returns ONLY users with message history (Bob), NOT Charlie/Diana
    const sidebarRes = await invokeCtrl(getUsersForSidebar, { user: baseUsers[0] }, deps);
    assert(sidebarRes.body.length === 1 && sidebarRes.body[0]._id === USER_B, "getUsersForSidebar returns only Bob (existing history), excluding non-messaged users C & D");

    // Historical conversation readable even though A and B aren't friends
    const histRead = await invokeCtrl(getMessages, { user: baseUsers[0], params: { id: USER_B } }, deps);
    assert(histRead.status === 200 && histRead.body.length === 1, "Original participants retain historical read access (200)");

    // Sending NEW message while not friends fails with 403
    const sendBlocked = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "Cannot send without friendship" },
      headers: {},
    }, deps);
    assert(sendBlocked.status === 403, "sendMessage blocked with 403 when not friends");

    // Unrelated user C reading A<->B or A's conversation gets 403
    const unrelatedRead = await invokeCtrl(getMessages, {
      user: baseUsers[2],
      params: { id: USER_A },
      headers: {},
    }, deps);
    assert(unrelatedRead.status === 403, "Unrelated non-friend Charlie gets 403 reading Alice's conversation");

    // Become friends -> now B appears online in discover AND A can send messages to B (and C gets empty search if searching non-friend)
    const rq = await invokeCtrl(sendFriendRequest, { user: baseUsers[0], params: { userId: USER_B }, headers: {} }, deps);
    await invokeCtrl(respondToFriendRequest, { user: baseUsers[1], params: { requestId: rq.body.requestId }, body: { action: "accept" }, headers: {} }, deps);

    const discAfter = await invokeCtrl(discoverUsers, { user: baseUsers[0], query: { q: "Bob" } }, deps);
    assert(discAfter.body[0].isOnline === true && discAfter.body[0].relationshipState === "accepted", "Accepted friend Bob exposes authorized isOnline:true");

    const sendOk = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "Now we are friends!" },
      headers: {},
    }, deps);
    assert(sendOk.status === 201 && db.messages.length === 2, "Accepted friends can send messages (201)");

    // searchUsers on /messages/search only returns accepted friends (Bob, not Charlie)
    const friendSearch = await invokeCtrl(searchUsers, { user: baseUsers[0], query: { query: "Char" } }, deps);
    assert(friendSearch.body.length === 0, "/api/messages/search excludes non-friend Charlie");

    // Unfriend B -> historical 2 messages remain readable, new message blocked 403, refriending restores messaging
    await invokeCtrl(removeFriend, { user: baseUsers[0], params: { userId: USER_B }, headers: {} }, deps);
    const postUnfriendRead = await invokeCtrl(getMessages, { user: baseUsers[0], params: { id: USER_B } }, deps);
    assert(postUnfriendRead.status === 200 && postUnfriendRead.body.length === 2, "Messages remain readable after unfriending");

    const postUnfriendSend = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "Should be blocked again" },
      headers: {},
    }, deps);
    assert(postUnfriendSend.status === 403, "New message blocked after unfriending (403)");

    // Refriend restores send permission in same conversation
    const rq2 = await invokeCtrl(sendFriendRequest, { user: baseUsers[1], params: { userId: USER_A }, headers: {} }, deps);
    await invokeCtrl(respondToFriendRequest, { user: baseUsers[0], params: { requestId: rq2.body.requestId }, body: { action: "accept" }, headers: {} }, deps);
    const refriendSend = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "Restored!" },
      headers: {},
    }, deps);
    assert(refriendSend.status === 201 && db.messages.length === 3, "Refriending restores messaging in existing conversation");
  }

  // ----------------------------------------------------
  // TEST 17: Socket.IO typing authorization & unfriend pair clearing
  // ----------------------------------------------------
  console.log("\nTEST 17: Non-friends cannot initiate typing & unfriend clears typing state");
  {
    const db = createInMemoryBackend(baseUsers);
    await db.FriendshipModel.create({ requester: USER_A, recipient: USER_B, status: "accepted" });

    const app = express();
    const server = http.createServer(app);
    const io = new Server(server, { cors: { origin: "*" } });
    const typingManager = createTypingManager(io, {
      expiryMs: 500,
      areFriends: (a, b) => areUsersFriends(a, b, { FriendshipModel: db.FriendshipModel }),
    });

    io.use((socket, next) => {
      socket.userId = socket.handshake.auth?.userId;
      next();
    });
    io.on("connection", (socket) => {
      socket.join(socket.userId);
      typingManager.attachSocketHandlers(socket);
      socket.on("disconnect", () => typingManager.cleanupSocket(socket.id, socket.userId));
    });

    await new Promise((r) => server.listen(0, r));
    const url = `http://localhost:${server.address().port}`;
    const connect = async (uid) => {
      const c = Client(url, { auth: { userId: uid }, transports: ["websocket"] });
      await new Promise((r) => c.on("connect", r));
      return c;
    };

    const aSock = await connect(USER_A);
    const bSock = await connect(USER_B);
    const cSock = await connect(USER_C);
    const bEvents = [];
    bSock.on("typing:start", (p) => bEvents.push({ type: "start", ...p }));
    bSock.on("typing:stop", (p) => bEvents.push({ type: "stop", ...p }));

    // Non-friend C tries typing:start & typing:stop -> blocked!
    cSock.emit("typing:start", { receiverId: USER_B });
    cSock.emit("typing:stop", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 60));
    assert(bEvents.length === 0, "Non-friend C typing:start and typing:stop blocked by server");

    // Friend A starts typing -> B receives
    aSock.emit("typing:start", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 60));
    assert(bEvents.length === 1 && bEvents[0].type === "start" && bEvents[0].senderId === USER_A, "Friend A typing:start forwarded to B");

    // Simulate unfriend -> clearTypingPair immediately clears & emits typing:stop
    db.friendships[0].status = "removed";
    typingManager.clearTypingPair(USER_A, USER_B);
    await new Promise((r) => setTimeout(r, 60));
    assert(bEvents.length === 2 && bEvents[1].type === "stop" && bEvents[1].senderId === USER_A, "Unfriending clears active typing pair and notifies recipient");
    assert(typingManager._state.typingPairSockets.size === 0, "Typing state maps clean after clearTypingPair");

    // After unfriend, A cannot type anymore
    aSock.emit("typing:start", { receiverId: USER_B });
    await new Promise((r) => setTimeout(r, 60));
    assert(bEvents.length === 2, "Former friend A cannot emit typing after unfriend");

    aSock.disconnect();
    bSock.disconnect();
    cSock.disconnect();
    server.close();
  }

  // ----------------------------------------------------
  // TEST 18 & 20: Media upload authorization, recipient binding & unfriend recheck
  // ----------------------------------------------------
  console.log("\nTEST 18 & 20: Non-friends cannot sign/attach media; recipient binding & retry intact");
  {
    const db = createInMemoryBackend(baseUsers);
    await db.FriendshipModel.create({ requester: USER_A, recipient: USER_B, status: "accepted" });
    await db.FriendshipModel.create({ requester: USER_A, recipient: USER_D, status: "accepted" });

    const cld = {
      utils: {
        api_sign_request: (p, s) => cloudinary.utils.api_sign_request(p, s),
        verify_api_response_signature: (id, ver, sig) =>
          cloudinary.utils.verify_api_response_signature(id, ver, sig),
      },
      api: {
        resource: async (publicId) => ({
          public_id: publicId,
          asset_folder: `pulse/messages/${USER_A}`,
          resource_type: "image",
          format: "png",
          bytes: 5000,
          secure_url: `https://res.cloudinary.com/test_cloud/image/upload/v1/${publicId}.png`,
        }),
      },
      uploader: { destroy: async () => ({ result: "ok" }) },
    };

    // Non-friend C rejected from signature (403)
    const noFriendSig = await invokeCtrl(createUploadSignature, {
      user: baseUsers[0],
      body: { purpose: "message", resourceType: "image", receiverId: USER_C },
    }, { ...db, cloudinaryClient: cld });
    assert(noFriendSig.status === 403, "Non-friend receiverId rejected with 403 on signature");

    // Missing receiverId rejected (400)
    const missingRecvSig = await invokeCtrl(createUploadSignature, {
      user: baseUsers[0],
      body: { purpose: "message", resourceType: "image" },
    }, { ...db, cloudinaryClient: cld });
    assert(missingRecvSig.status === 400, "Missing receiverId rejected with 400 on signature");

    // Friend B signature succeeds and records receiverId
    const okSig = await invokeCtrl(createUploadSignature, {
      user: baseUsers[0],
      body: { purpose: "message", resourceType: "image", receiverId: USER_B },
    }, { ...db, cloudinaryClient: cld });
    assert(okSig.status === 200 && db.uploads[0].receiverId.toString() === USER_B, "Signature stores bound receiverId=B");

    const respSig = cloudinary.utils.api_sign_request(
      { public_id: okSig.body.publicId, version: 123 },
      process.env.CLOUDINARY_API_SECRET,
      null,
      1
    );
    const mediaPayload = {
      uploadId: okSig.body.uploadId,
      publicId: okSig.body.publicId,
      version: 123,
      signature: respSig,
      resourceType: "image",
    };

    // Trying to send B-bound upload to friend D fails 403 (recipient binding check)
    let mismatchErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: mediaPayload,
        userId: USER_A,
        receiverId: USER_D,
        text: "wrong friend",
        deps: { ...db, cloudinaryClient: cld },
      });
    } catch (e) {
      mismatchErr = e;
    }
    assert(mismatchErr?.statusCode === 403, "Cannot attach B-bound upload when sending to D (403)");

    // Unfriend B after upload signed -> sendMessage/attach rejects 403
    db.friendships[0].status = "removed";
    let unfriendAttachErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: mediaPayload,
        userId: USER_A,
        receiverId: USER_B,
        text: "unfriended mid-upload",
        deps: { ...db, cloudinaryClient: cld },
      });
    } catch (e) {
      unfriendAttachErr = e;
    }
    assert(unfriendAttachErr?.statusCode === 403, "Attaching upload fails with 403 if friendship was removed");

    // Restore friendship -> retry works seamlessly & sends message cleanly
    db.friendships[0].status = "accepted";
    const sendMediaRes = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "photo", media: mediaPayload },
      headers: {},
    }, { ...db, cloudinaryClient: cld, getSocketIdsFn: () => [] });
    assert(sendMediaRes.status === 201 && Boolean(sendMediaRes.body.image), "Friend media send persists cleanly");

    // Idempotent retry on same upload returns existing message 200
    const retryRes = await invokeCtrl(sendMessage, {
      user: baseUsers[0],
      params: { id: USER_B },
      body: { text: "photo", media: mediaPayload },
      headers: {},
    }, { ...db, cloudinaryClient: cld, getSocketIdsFn: () => [] });
    assert(retryRes.status === 200 && retryRes.body._id === sendMediaRes.body._id, "Idempotent retry preserves existing message");
  }

  // ----------------------------------------------------
  // TEST 19: Friend-scoped online presence & Express route ordering
  // ----------------------------------------------------
  console.log("\nTEST 19: Friend-scoped online presence & Express route ordering");
  {
    const db = createInMemoryBackend(baseUsers);
    await db.FriendshipModel.create({ requester: USER_A, recipient: USER_B, status: "accepted" });
    // C is NOT friends with A or B

    const socketMap = new Map();
    const receivedPresence = [];
    const mockIo = {
      to: (uid) => ({
        emit: (ev, data) => receivedPresence.push({ uid, ev, data }),
      }),
    };
    const presence = createPresenceManager(mockIo, socketMap, {
      getAcceptedFriendIdsFn: (uid) => getAcceptedFriendIds(uid, { FriendshipModel: db.FriendshipModel }),
    });

    // B connects first, then C connects, then A connects (2 tabs)
    socketMap.set(USER_B, new Set(["sb1"]));
    socketMap.set(USER_C, new Set(["sc1"]));
    socketMap.set(USER_A, new Set(["sa1"]));

    const aSelfEmissions = [];
    await presence.handleUserConnected(
      { userId: USER_A, connected: true, emit: (ev, data) => aSelfEmissions.push({ ev, data }) },
      true
    );

    assert(aSelfEmissions[0].data.length === 1 && aSelfEmissions[0].data[0] === USER_B, "A only sees accepted friend B online, never stranger C");
    const bNotified = receivedPresence.find((p) => p.uid === USER_B && p.ev === "getOnlineUsers");
    const cNotified = receivedPresence.find((p) => p.uid === USER_C && p.ev === "getOnlineUsers");
    assert(Boolean(bNotified) && bNotified.data.includes(USER_A) && !bNotified.data.includes(USER_C), "B sees friend A online, not stranger C");
    assert(!cNotified, "Stranger C was NOT notified of A coming online");

    // Multi-tab: A opens tab 2 then closes tab 1 (A still online)
    socketMap.get(USER_A).add("sa2");
    socketMap.get(USER_A).delete("sa1");
    assert(socketMap.get(USER_A).size === 1, "A remains online while Tab 2 is connected");

    // Last tab closes -> B gets updated list without A; C gets nothing
    receivedPresence.length = 0;
    socketMap.delete(USER_A);
    await presence.handleUserLastDisconnect(USER_A);
    const bAfterOff = receivedPresence.find((p) => p.uid === USER_B && p.ev === "getOnlineUsers");
    assert(Boolean(bAfterOff) && !bAfterOff.data.includes(USER_A), "B receives offline update when A's last tab closes");
    assert(!receivedPresence.some((p) => p.uid === USER_C), "Stranger C gets zero disconnect presence notifications");

    // Unauthenticated Express /api/friends route test & route order verification
    const testApp = express();
    testApp.use(express.json());
    testApp.use(
      clerkMiddleware({
        publishableKey: "pk_test_Y2xlcmsuZXhhbXBsZS5jb20k",
        secretKey: "sk_test_dummy",
      })
    );
    testApp.use("/api/friends", friendRoutes);
    const testSrv = http.createServer(testApp);
    await new Promise((r) => testSrv.listen(0, r));
    const port = testSrv.address().port;
    const unauthResp = await fetch(`http://localhost:${port}/api/friends`);
    testSrv.close();
    assert(unauthResp.status === 401, "GET /api/friends rejects unauthenticated requests with 401");

    const deletePaths = friendRoutes.stack
      .filter((layer) => layer.route && layer.route.methods?.delete)
      .map((layer) => layer.route.path);
    assert(
      deletePaths.indexOf("/request/:userId") !== -1 &&
        deletePaths.indexOf("/:userId") !== -1 &&
        deletePaths.indexOf("/request/:userId") < deletePaths.indexOf("/:userId"),
      "DELETE /request/:userId is registered before DELETE /:userId in friendRoutes"
    );
  }

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Friend system backend test suite error:", err);
  process.exit(1);
});
