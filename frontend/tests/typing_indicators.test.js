/**
 * Automated Verification Suite for Frontend Typing Indicators
 * Covers throttling, 2s inactivity stop, immediate stop on send/clear/switch/unmount,
 * Tuesday AI exclusion, incoming message clearing, disconnect/logout cleanup, and stale socket guards.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createTypingController } from "../src/lib/typingController.js";
import { useChatStore } from "../src/store/useChatStore.js";
import { useAuthStore } from "../src/store/useAuthStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: FRONTEND TYPING INDICATORS TEST SUITE");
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

  // TEST 1: Start event throttling (1500ms)
  console.log("TEST 1: Start event throttling");
  {
    let t = 1000;
    const events = [];
    const ctrl = createTypingController({
      emitStart: (id) => events.push({ type: "start", id, t }),
      emitStop: (id) => events.push({ type: "stop", id, t }),
      throttleMs: 1500,
      inactivityMs: 2000,
      now: () => t,
    });
    ctrl.setConversation({ receiverId: "user_b", isAi: false });

    ctrl.onTextChange("h");
    t += 200;
    ctrl.onTextChange("he");
    t += 200;
    ctrl.onTextChange("hel");
    assert(events.filter((e) => e.type === "start").length === 1, "Throttled rapid keystrokes to 1 typing:start");

    t += 1500;
    ctrl.onTextChange("hell");
    assert(events.filter((e) => e.type === "start").length === 2, "Allowed next typing:start after 1500ms throttle window");
    ctrl.destroy();
  }

  // TEST 2: Two-second inactivity stop
  console.log("\nTEST 2: Two-second inactivity stop");
  {
    const events = [];
    const ctrl = createTypingController({
      emitStart: (id) => events.push({ type: "start", id }),
      emitStop: (id) => events.push({ type: "stop", id }),
      throttleMs: 1500,
      inactivityMs: 80, // shortened in test for speed while verifying inactivity timer behavior
    });
    // Also verify default inactivityMs in MessageInput/typingController source is 2000ms
    const ctrlSrc = fs.readFileSync(path.resolve(__dirname, "../src/lib/typingController.js"), "utf8");
    assert(ctrlSrc.includes("inactivityMs = 2000"), "Default inactivityMs is 2000ms");
    assert(ctrlSrc.includes("throttleMs = 1500"), "Default throttleMs is 1500ms");

    ctrl.setConversation({ receiverId: "user_b", isAi: false });
    ctrl.onTextChange("hello");
    await new Promise((r) => setTimeout(r, 120));
    assert(events.length === 2 && events[1].type === "stop", "Emitted typing:stop after inactivity timeout");
    ctrl.destroy();
  }

  // TEST 3 & 4 & 5: Immediate stop on send, clear, switch, unmount, and Tuesday AI exclusion
  console.log("\nTEST 3/4/5: Stop on send/clear/switch/unmount & Tuesday AI exclusion");
  {
    const events = [];
    const ctrl = createTypingController({
      emitStart: (id) => events.push({ type: "start", id }),
      emitStop: (id) => events.push({ type: "stop", id }),
    });

    // Tuesday AI exclusion
    ctrl.setConversation({ receiverId: "tuesday-ai", isAi: true });
    ctrl.onTextChange("hi tuesday");
    assert(events.length === 0, "Tuesday AI conversations emit zero typing events");

    // Clear input immediately stops
    ctrl.setConversation({ receiverId: "user_b", isAi: false });
    ctrl.onTextChange("hello");
    ctrl.onTextChange("");
    assert(events.length === 2 && events[1].type === "stop" && events[1].id === "user_b", "Clearing input immediately emits typing:stop");

    // Send immediately stops
    ctrl.onTextChange("hello again");
    ctrl.stop();
    assert(events.length === 4 && events[3].type === "stop" && events[3].id === "user_b", "Sending immediately emits typing:stop");

    // Conversation switch immediately stops previous conversation
    ctrl.onTextChange("typing to b");
    ctrl.setConversation({ receiverId: "user_c", isAi: false });
    assert(events.length === 6 && events[5].type === "stop" && events[5].id === "user_b", "Switching conversation emits typing:stop for user_b");

    // Unmount immediately stops active conversation
    ctrl.onTextChange("typing to c");
    ctrl.destroy();
    assert(events.length === 8 && events[7].type === "stop" && events[7].id === "user_c", "Unmount/destroy emits typing:stop for user_c");
  }

  // TEST 6, 7, 8: Incoming message clears typing, disconnect & logout clear timers/state, old socket ignored
  console.log("\nTEST 6/7/8: Store typing state, incoming message clear, disconnect/logout cleanup & stale socket guard");
  {
    const fakeSocket1 = { id: "sock_1", connected: false, disconnect: () => {}, off: () => {}, on: () => {} };
    const fakeSocket2 = { id: "sock_2", connected: false, disconnect: () => {}, off: () => {}, on: () => {} };

    useAuthStore.setState({ authUser: { _id: "me" }, socket: fakeSocket1 });
    useChatStore.setState({
      messages: [],
      users: [{ _id: "user_b", fullName: "Bob", lastMessage: null }],
      selectedUser: { _id: "user_b", fullName: "Bob" },
      unreadCounts: {},
      processedMessageIds: new Set(),
      typingUsers: {},
    });

    // Current socket typing:start sets typingUsers
    useChatStore.getState().handleTypingStart("user_b", fakeSocket1);
    assert(useChatStore.getState().typingUsers["user_b"] === true, "handleTypingStart sets typingUsers[user_b] = true");

    // Old socket event ignored when current socket is fakeSocket2
    useAuthStore.setState({ socket: fakeSocket2 });
    useChatStore.getState().handleTypingStart("user_c", fakeSocket1);
    useChatStore.getState().handleTypingStop("user_b", fakeSocket1);
    assert(!useChatStore.getState().typingUsers["user_c"], "Old socket typing:start cannot modify current state");
    assert(useChatStore.getState().typingUsers["user_b"] === true, "Old socket typing:stop cannot clear current state");

    // Incoming message clears typing state
    useChatStore.getState().handleIncomingMessage({
      _id: "msg_1",
      senderId: "user_b",
      receiverId: "me",
      text: "hi",
      createdAt: new Date().toISOString(),
    });
    assert(!useChatStore.getState().typingUsers["user_b"], "Incoming message clears sender typing state immediately");

    // Disconnect / unsubscribe clears typing state & timers
    useChatStore.getState().handleTypingStart("user_b", fakeSocket2);
    assert(useChatStore.getState().typingUsers["user_b"] === true, "Typing active before disconnect");
    useAuthStore.getState().disconnectSocket();
    assert(Object.keys(useChatStore.getState().typingUsers).length === 0, "Socket disconnect clears all typingUsers");

    // Logout (clearAuth) clears typing state
    useAuthStore.setState({ authUser: { _id: "me" }, socket: fakeSocket2 });
    useChatStore.getState().handleTypingStart("user_b", fakeSocket2);
    useAuthStore.getState().clearAuth();
    assert(Object.keys(useChatStore.getState().typingUsers).length === 0, "Logout (clearAuth) clears all typingUsers");
  }

  // Verify ChatContainer renders typing bubble only when !isAi && isFriend && typingUsers[selectedUser._id] === true
  console.log("\nTEST 9: ChatContainer UI condition check");
  {
    const chatSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/ChatContainer.jsx"), "utf8");
    assert(
      chatSrc.includes("!isAi && isFriend && Boolean(selectedUser?._id && typingUsers[selectedUser._id] === true)"),
      "ChatContainer checks !isAi && isFriend && typingUsers[selectedUser._id] === true"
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
  console.error("Frontend typing test error:", err);
  process.exit(1);
});
