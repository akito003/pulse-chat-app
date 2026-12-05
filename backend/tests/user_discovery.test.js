/**
 * Automated Verification Suite for Iteration 2:
 * User Discovery & Privacy Filtering
 */

import { sanitizePublicUser } from "../src/lib/friendship.js";

// Simulated in-memory database of registered users
const mockDatabase = [
  { _id: "650000000000000000000001", fullName: "Alice Smith", email: "alice@pulse.chat", password: "hashed_secret_alice", profilePic: "https://avatar.url/alice.png" },
  { _id: "650000000000000000000002", fullName: "Bob Jones", email: "bob@pulse.chat", password: "hashed_secret_bob", profilePic: "" },
  { _id: "650000000000000000000003", fullName: "Charlie Brown", email: "charlie@pulse.chat", password: "hashed_secret_charlie", profilePic: "" },
  { _id: "650000000000000000000004", fullName: "Alicia Keys", email: "alicia@pulse.chat", password: "hashed_secret_alicia", profilePic: "https://avatar.url/alicia.png" },
];

// Discover users helper matching backend/src/controllers/friend.controller.js privacy rules
function simulateDiscoverUsers(loggedInUserId, query, acceptedFriendIds = new Set()) {
  const sanitizedQuery =
    typeof query === "string" && query.trim()
      ? query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : "";
  const regex = sanitizedQuery ? new RegExp(sanitizedQuery, "i") : null;

  return mockDatabase
    .filter((u) => u._id !== loggedInUserId && (!regex || regex.test(u.fullName)))
    .slice(0, 20)
    .map((u) => {
      const isFriend = acceptedFriendIds.has(u._id);
      return sanitizePublicUser(u, {
        isOnline: isFriend,
        relationshipState: isFriend ? "accepted" : "none",
      });
    });
}

// Frontend useChatStore conversation selection simulation
function createSimulatedChatStore() {
  let state = {
    users: [
      { _id: "650000000000000000000002", fullName: "Bob Jones", profilePic: "", lastMessage: { text: "Hi" } },
    ],
    selectedUser: null,
    messages: [],
  };

  const store = {
    getState: () => state,
    startConversationWithUser: (user) => {
      if (!user || !user._id) return;
      state.selectedUser = user;
      state.messages = [];
    },
    sendMessage: (newMessage) => {
      state.messages.push(newMessage);
      const exists = state.users.some((u) => u._id === newMessage.receiverId);
      if (!exists && state.selectedUser?._id === newMessage.receiverId) {
        state.users = [{ ...state.selectedUser, lastMessage: newMessage }, ...state.users];
      }
    },
  };

  return store;
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE ITERATION 2: USER DISCOVERY TESTS");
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

  // TEST 1: Searching returns registered users matching query
  console.log("TEST 1: Search returns registered users matching query");
  {
    const results = simulateDiscoverUsers("650000000000000000000001", "Ali");
    assert(results.length === 1, "Found 1 user ('Alicia Keys') matching 'Ali'");
    assert(results[0]._id === "650000000000000000000004", "Returned user matches query");
    assert(results[0].fullName === "Alicia Keys", "Full name matches");
    assert(results[0].relationshipState === "none", "Relationship state defaults to none");
  }

  // TEST 2: Current authenticated user is strictly excluded from results
  console.log("\nTEST 2: Current user is excluded from search results");
  {
    const results = simulateDiscoverUsers("650000000000000000000001", "Alice");
    assert(results.length === 0, "Alice is excluded from her own search results");

    const resultsAll = simulateDiscoverUsers("650000000000000000000001", "Smith");
    assert(resultsAll.length === 0, "Current user ('Alice Smith') not returned");
  }

  // TEST 3: Nonexistent user returns empty array
  console.log("\nTEST 3: Nonexistent user returns empty array");
  {
    const results = simulateDiscoverUsers("650000000000000000000001", "Zaphod Beeblebrox");
    assert(Array.isArray(results) && results.length === 0, "Empty array returned for nonexistent user");
  }

  // TEST 4: Sensitive fields (passwords, email, Clerk fields) are strictly excluded
  console.log("\nTEST 4: Password, email, and private fields are strictly excluded");
  {
    const results = simulateDiscoverUsers("650000000000000000000001", "Bob");
    assert(results.length === 1, "Found Bob");
    assert(results[0].password === undefined, "Password is not exposed in discovery results");
    assert(results[0].email === undefined, "Email is not exposed in discovery results");
    assert(results[0].isOnline === false, "Non-friend online status is not exposed");
    assert(Boolean(results[0]._id && results[0].fullName), "Only safe public discovery fields returned");
  }

  // TEST 5: Regex injection characters are sanitized
  console.log("\nTEST 5: Regex injection / ReDoS characters are safely handled");
  {
    const maliciousQuery = ".*+?^${}()|[]\\";
    const results = simulateDiscoverUsers("650000000000000000000001", maliciousQuery);
    assert(Array.isArray(results), "Special regex characters do not crash discovery");
  }

  // TEST 6: Opening an accepted friend without messages does not duplicate DM list
  console.log("\nTEST 6: Opening friend chat avoids duplicates in DM list");
  {
    const store = createSimulatedChatStore();
    const bob = { _id: "650000000000000000000002", fullName: "Bob Jones" };
    store.startConversationWithUser(bob);
    assert(store.getState().selectedUser._id === bob._id, "Bob selected as active conversation");
    assert(store.getState().users.length === 1, "DM list count unchanged");
  }

  // TEST 7: Opening an accepted friend only adds to DM list once a message is sent
  console.log("\nTEST 7: Friend without messages stays out of DM list until first message is sent");
  {
    const store = createSimulatedChatStore();
    const charlie = { _id: "650000000000000000000003", fullName: "Charlie Brown" };

    store.startConversationWithUser(charlie);
    assert(store.getState().selectedUser._id === charlie._id, "Charlie selected as active conversation");
    assert(store.getState().users.length === 1, "Charlie not added to DM list before first message");

    store.sendMessage({
      _id: "msg_first_1",
      senderId: "650000000000000000000001",
      receiverId: charlie._id,
      text: "Hello Charlie, nice to be friends!",
    });

    assert(store.getState().messages.length === 1, "First message appended to conversation");
    assert(store.getState().users.length === 2, "DM list updated after first message is persisted");
  }

  console.log("\n=================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests();
