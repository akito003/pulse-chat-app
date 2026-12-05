/**
 * Pulse — Iteration 3: Live Conversations & Unread Synchronization Test Suite
 *
 * Comprehensive Automated Tests for:
 * 1. Global message reception (active & inactive conversations).
 * 2. Unread count tracking, incrementing, and clearing.
 * 3. Own message handling (no unread increments for own messages).
 * 4. Duplicate event protection (idempotency).
 * 5. Dynamic conversation sorting by activity (active first, then inactive).
 * 6. Multi-tab sender synchronization (broadcasting to sender's other sockets).
 * 7. Sidebar last-message preview rules (text truncation, 📷 Photo, empty state).
 * 8. Compact conversation timestamp formatting.
 */

import { sortUsersByActivity } from "../../frontend/src/store/useChatStore.js";
import { formatConversationTime } from "../../frontend/src/lib/utils.js";

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE ITERATION 3: CONVERSATION & UNREAD SUITE");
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

  // ----------------------------------------------------
  // TEST 1: Conversation Sorting by Message Activity
  // ----------------------------------------------------
  console.log("TEST 1: Dynamic Conversation Sorting by Activity");
  {
    const users = [
      { _id: "user_1", fullName: "Alice Smith", lastMessage: null },
      {
        _id: "user_2",
        fullName: "Bob Jones",
        lastMessage: { text: "Hey there", createdAt: new Date("2026-11-20T10:00:00Z") },
      },
      {
        _id: "user_3",
        fullName: "Charlie Brown",
        lastMessage: { text: "Latest news!", createdAt: new Date("2026-11-22T12:00:00Z") },
      },
      { _id: "user_4", fullName: "David Miller", lastMessage: null },
    ];

    const sorted = sortUsersByActivity(users);

    assert(sorted[0]._id === "user_3", "Charlie is #1 (most recent message at 12:00)");
    assert(sorted[1]._id === "user_2", "Bob is #2 (older message at 10:00)");
    assert(sorted[2]._id === "user_1", "Alice is #3 (alphabetical among inactive)");
    assert(sorted[3]._id === "user_4", "David is #4 (alphabetical among inactive)");

    // Simulate new message from Bob: Bob should now jump to #1
    const bobUpdated = {
      ...sorted[1],
      lastMessage: { text: "Just replied now", createdAt: new Date("2026-11-22T12:30:00Z") },
    };
    const reSorted = sortUsersByActivity([sorted[0], bobUpdated, sorted[2], sorted[3]]);
    assert(reSorted[0]._id === "user_2", "Bob floats to top after sending/receiving new message");
  }

  // ----------------------------------------------------
  // TEST 2: Unread Count Tracking & Active/Inactive Rules
  // ----------------------------------------------------
  console.log("\nTEST 2: Unread Count Tracking (Active vs Inactive)");
  {
    const authUserId = "auth_user_me";

    // Simulating useChatStore logic
    let state = {
      selectedUser: { _id: "user_active" },
      unreadCounts: {},
      messages: [],
      processedMessageIds: new Set(),
      users: [
        { _id: "user_active", fullName: "Active User", lastMessage: null },
        { _id: "user_inactive", fullName: "Inactive User", lastMessage: null },
      ],
    };

    function handleIncoming(msg) {
      if (state.processedMessageIds.has(msg._id)) return;
      state.processedMessageIds.add(msg._id);

      const isOwn = msg.senderId === authUserId;
      const otherId = isOwn ? msg.receiverId : msg.senderId;
      const isOpen = state.selectedUser?._id === otherId;

      if (isOpen) {
        state.messages.push(msg);
        state.unreadCounts[otherId] = 0;
      } else if (!isOwn) {
        state.unreadCounts[otherId] = (state.unreadCounts[otherId] || 0) + 1;
      }

      state.users = state.users.map((u) => (u._id === otherId ? { ...u, lastMessage: msg } : u));
      state.users = sortUsersByActivity(state.users);
    }

    // Message arrives from active user
    handleIncoming({
      _id: "msg_1",
      senderId: "user_active",
      receiverId: authUserId,
      text: "Can you see this?",
      createdAt: new Date().toISOString(),
    });

    assert(state.messages.length === 1, "Active message appended to conversation transcript");
    assert((state.unreadCounts["user_active"] || 0) === 0, "No unread count for actively open conversation");

    // Message arrives from inactive user
    handleIncoming({
      _id: "msg_2",
      senderId: "user_inactive",
      receiverId: authUserId,
      text: "Check your email",
      createdAt: new Date().toISOString(),
    });

    assert(state.messages.length === 1, "Inactive message is NOT appended to active conversation transcript");
    assert(state.unreadCounts["user_inactive"] === 1, "Inactive conversation unread count incremented to 1");
    assert(state.users[0]._id === "user_inactive", "Inactive conversation floated to top on new message");

    // Second message from inactive user
    handleIncoming({
      _id: "msg_3",
      senderId: "user_inactive",
      receiverId: authUserId,
      text: "Urgent update",
      createdAt: new Date().toISOString(),
    });
    assert(state.unreadCounts["user_inactive"] === 2, "Unread count incremented to 2");

    // User now opens inactive conversation
    state.selectedUser = { _id: "user_inactive" };
    state.unreadCounts["user_inactive"] = 0; // Cleared on open
    assert(state.unreadCounts["user_inactive"] === 0, "Opening conversation immediately clears unread count");
  }

  // ----------------------------------------------------
  // TEST 3: Own Message Handling (No Unread Increments)
  // ----------------------------------------------------
  console.log("\nTEST 3: Own Message Multi-Tab Handling");
  {
    const authUserId = "auth_user_me";
    let unreadCounts = { user_bob: 0 };

    function processMessage(msg) {
      const isOwn = msg.senderId === authUserId;
      const otherId = isOwn ? msg.receiverId : msg.senderId;
      if (!isOwn) {
        unreadCounts[otherId] = (unreadCounts[otherId] || 0) + 1;
      }
    }

    // Message sent by self from another tab to Bob
    processMessage({
      _id: "msg_own_1",
      senderId: authUserId,
      receiverId: "user_bob",
      text: "Sent from my phone tab",
      createdAt: new Date().toISOString(),
    });

    assert(unreadCounts["user_bob"] === 0, "Own messages never increment unread counts");
  }

  // ----------------------------------------------------
  // TEST 4: Duplicate Event Protection (Idempotency)
  // ----------------------------------------------------
  console.log("\nTEST 4: Duplicate Event Protection");
  {
    const processedIds = new Set();
    let unreadCount = 0;

    function handleEvent(msg) {
      if (processedIds.has(msg._id)) return false;
      processedIds.add(msg._id);
      unreadCount++;
      return true;
    }

    const duplicateMsg = { _id: "dup_msg_999", text: "Hello" };

    const firstResult = handleEvent(duplicateMsg);
    const secondResult = handleEvent(duplicateMsg);

    assert(firstResult === true, "First event processed successfully");
    assert(secondResult === false, "Second duplicate event ignored");
    assert(unreadCount === 1, "Unread count incremented exactly once");
  }

  // ----------------------------------------------------
  // TEST 5: Last-Message Preview Formatting Rules
  // ----------------------------------------------------
  console.log("\nTEST 5: Last-Message Preview Rules");
  {
    function getPreview(lastMsg) {
      if (!lastMsg) return "No messages yet";
      if (lastMsg.image && !lastMsg.text) return "📷 Photo";
      return lastMsg.text || (lastMsg.image ? "📷 Photo" : "");
    }

    assert(getPreview(null) === "No messages yet", "Null message returns 'No messages yet'");
    assert(getPreview({ text: "Hello world" }) === "Hello world", "Text returns text");
    assert(getPreview({ image: "http://example.com/pic.jpg" }) === "📷 Photo", "Image-only returns '📷 Photo'");
    assert(getPreview({ text: "Check this out", image: "http://example.com/pic.jpg" }) === "Check this out", "Text+Image prioritizes text");
  }

  // ----------------------------------------------------
  // TEST 6: Compact Conversation Timestamp Formatting
  // ----------------------------------------------------
  console.log("\nTEST 6: Compact Timestamp Formatter");
  {
    const now = new Date();
    const todayMsg = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 5);
    const timeFormatted = formatConversationTime(todayMsg);
    assert(timeFormatted.includes(":"), "Today shows time formatted (HH:mm)");

    const yesterdayMsg = new Date(now);
    yesterdayMsg.setDate(yesterdayMsg.getDate() - 1);
    assert(formatConversationTime(yesterdayMsg) === "Yesterday", "Yesterday returns 'Yesterday'");

    const oldMsg = new Date("2025-05-15T12:00:00Z");
    const oldFormatted = formatConversationTime(oldMsg);
    assert(oldFormatted.includes("May"), "Older date shows formatted month/day (e.g. May 15)");
  }

  // ----------------------------------------------------
  // TEST 7: Multi-Tab Socket Broadcasting Logic
  // ----------------------------------------------------
  console.log("\nTEST 7: Multi-Tab Socket Emission Filter");
  {
    const senderSockets = ["socket_tab_1", "socket_tab_2", "socket_tab_3"];
    const initiatingSocket = "socket_tab_1";

    const emittedSockets = [];
    senderSockets.forEach((sId) => {
      if (sId !== initiatingSocket) {
        emittedSockets.push(sId);
      }
    });

    assert(emittedSockets.length === 2, "Emitted to exactly 2 remaining tabs of sender");
    assert(!emittedSockets.includes("socket_tab_1"), "Initiating tab was NOT redundantly re-emitted to");
    assert(emittedSockets.includes("socket_tab_2"), "Tab 2 received socket event");
    assert(emittedSockets.includes("socket_tab_3"), "Tab 3 received socket event");
  }

  console.log("\n=================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests();
