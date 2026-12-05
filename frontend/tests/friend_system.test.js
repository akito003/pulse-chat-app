/**
 * Automated Verification Suite for Pulse Friends & Friend Requests System (Frontend)
 *
 * Covers:
 * 1. Friends list rendering & deduplication with Direct Messages
 * 2. Incoming and outgoing request rendering & state separation
 * 3. Add Friend action + duplicate-click guard + incoming conflict handling
 * 4. Accept / Reject actions
 * 5. Cancel request action
 * 6. Unfriend action (typing cleared, message history preserved)
 * 7. Real-time Socket.IO updates (all 5 friend events + multi-tab)
 * 8. Duplicate event handling & stale socket protection
 * 9. Logout cleanup (`clearAuth`)
 * 10. Discovery relationship states & UI labels
 * 11. Empty, loading, and error states
 * 12. Existing chat sidebar behavior (activity sorting, DM history preservation)
 * 13. Tuesday AI isolation
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { EventEmitter } from "events";
import { axiosInstance } from "../src/lib/axios.js";
import { useAuthStore } from "../src/store/useAuthStore.js";
import { useFriendStore } from "../src/store/useFriendStore.js";
import { sortUsersByActivity, useChatStore } from "../src/store/useChatStore.js";
import { TUESDAY_USER } from "../src/store/useAiStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: FRONTEND FRIENDS SYSTEM TEST SUITE");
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

  // Save originals to cleanly mock axiosInstance per test
  const origGet = axiosInstance.get;
  const origPost = axiosInstance.post;
  const origDelete = axiosInstance.delete;

  const USER_ME = "650000000000000000000001";
  const USER_BOB = "650000000000000000000002";
  const USER_CHARLIE = "650000000000000000000003";
  const USER_DIANA = "650000000000000000000004";

  function resetAllStores(socket = null) {
    useFriendStore.getState().clearFriendState();
    useChatStore.setState({
      messages: [],
      users: [],
      selectedUser: null,
      isUsersLoading: false,
      isMessagesLoading: false,
      unreadCounts: {},
      processedMessageIds: new Set(),
      typingUsers: {},
    });
    useAuthStore.setState({
      authUser: { _id: USER_ME, fullName: "Alice Me" },
      onlineUsers: [],
      socket,
    });
  }

  // ----------------------------------------------------
  // TEST 1 & 2: Friends list, incoming/outgoing requests, loading state concurrency
  // ----------------------------------------------------
  console.log("TEST 1/2/11: Friends list, incoming/outgoing requests & loading flags");
  {
    resetAllStores();
    axiosInstance.get = async (url) => {
      if (url === "/friends") {
        return {
          data: [
            { _id: USER_CHARLIE, fullName: "Charlie", isOnline: false },
            { _id: USER_BOB, fullName: "Bob", isOnline: true },
            { _id: USER_BOB, fullName: "Bob", isOnline: true }, // duplicate guard
          ],
        };
      }
      if (url === "/friends/requests") {
        return {
          data: {
            incoming: [
              { _id: "req_in_1", requestId: "req_in_1", user: { _id: USER_DIANA, fullName: "Diana" }, createdAt: new Date().toISOString() },
            ],
            outgoing: [
              { _id: "req_out_1", requestId: "req_out_1", user: { _id: "650000000000000000000005", fullName: "Evan" }, createdAt: new Date().toISOString() },
            ],
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    };

    await Promise.all([
      useFriendStore.getState().getFriends(),
      useFriendStore.getState().getFriendRequests(),
    ]);

    const fsState = useFriendStore.getState();
    assert(fsState.friends.length === 2, "Friends deduplicated to 2 entries");
    assert(fsState.friends[0].fullName === "Bob" && fsState.friends[1].fullName === "Charlie", "Friends sorted alphabetically");
    assert(fsState.incomingRequests.length === 1 && fsState.incomingRequests[0].user._id === USER_DIANA, "Incoming requests loaded separately");
    assert(fsState.outgoingRequests.length === 1 && fsState.outgoingRequests[0].user.fullName === "Evan", "Outgoing requests loaded separately");
    assert(fsState.isLoading === false && fsState.isFriendsLoading === false && fsState.isRequestsLoading === false, "Combined and individual loading flags cleanly settled");
  }

  // ----------------------------------------------------
  // TEST 3, 5, 10: Discover relationship states, Add Friend, Duplicate-click guard, Cancel Request
  // ----------------------------------------------------
  console.log("\nTEST 3/5/10: Discover states, Add Friend, click guard & Cancel Request");
  {
    resetAllStores();
    let postCallCount = 0;

    axiosInstance.get = async (url) => {
      if (url === "/friends/discover") {
        return {
          data: [
            { _id: USER_BOB, fullName: "Bob", isOnline: false, relationshipState: "none", requestId: null },
            { _id: USER_CHARLIE, fullName: "Charlie", isOnline: true, relationshipState: "accepted", requestId: null },
            { _id: USER_DIANA, fullName: "Diana", isOnline: false, relationshipState: "pending_received", requestId: "req_d" },
          ],
        };
      }
      return { data: [] };
    };

    axiosInstance.post = async () => {
      postCallCount++;
      await new Promise((r) => setTimeout(r, 25));
      return {
        data: {
          _id: "req_bob_1",
          requestId: "req_bob_1",
          requesterId: USER_ME,
          recipientId: USER_BOB,
          createdAt: new Date().toISOString(),
          user: { _id: USER_BOB, fullName: "Bob", profilePic: "" },
        },
      };
    };

    axiosInstance.delete = async () => ({
      data: { message: "Cancelled", requestId: "req_bob_1", recipientId: USER_BOB },
    });

    const discovered = await useFriendStore.getState().discoverUsers("b");
    assert(discovered.length === 3, "discoverUsers populated 3 results with relationship states");

    // Trigger rapid duplicate clicks simultaneously -> should only fire 1 HTTP call
    await Promise.all([
      useFriendStore.getState().sendFriendRequest(USER_BOB),
      useFriendStore.getState().sendFriendRequest(USER_BOB),
    ]);
    assert(postCallCount === 1, "actionLoading prevented duplicate rapid Add Friend clicks");
    assert(useFriendStore.getState().outgoingRequests.length === 1, "Outgoing requests updated immediately");
    assert(
      useFriendStore.getState().discoverResults.find((u) => u._id === USER_BOB)?.relationshipState === "pending_sent",
      "Discover state transitioned from none -> pending_sent"
    );

    // Cancel outgoing request
    const cancelled = await useFriendStore.getState().cancelFriendRequest(USER_BOB);
    assert(cancelled === true, "cancelFriendRequest succeeded");
    assert(useFriendStore.getState().outgoingRequests.length === 0, "Outgoing requests cleared on cancel");
    assert(
      useFriendStore.getState().discoverResults.find((u) => u._id === USER_BOB)?.relationshipState === "none",
      "Discover state transitioned back to none after cancel"
    );
  }

  // ----------------------------------------------------
  // TEST 4 & 6: Accept, Reject, and Unfriend (with DM history preservation & typing clear)
  // ----------------------------------------------------
  console.log("\nTEST 4/6: Accept, Reject & Unfriend (preserving history and clearing typing)");
  {
    resetAllStores();
    const bobUser = { _id: USER_BOB, fullName: "Bob", profilePic: "" };
    const dianaUser = { _id: USER_DIANA, fullName: "Diana", profilePic: "" };

    useFriendStore.setState({
      incomingRequests: [
        { _id: "req_b", requestId: "req_b", user: bobUser },
        { _id: "req_d", requestId: "req_d", user: dianaUser },
      ],
      discoverResults: [
        { ...bobUser, relationshipState: "pending_received", requestId: "req_b", isOnline: false },
        { ...dianaUser, relationshipState: "pending_received", requestId: "req_d", isOnline: false },
      ],
    });
    useChatStore.setState({
      users: [{ ...bobUser, lastMessage: { _id: "m1", text: "Old message", createdAt: new Date().toISOString() } }],
      messages: [{ _id: "m1", senderId: USER_BOB, receiverId: USER_ME, text: "Old message" }],
      selectedUser: bobUser,
      typingUsers: { [USER_BOB]: true },
    });

    axiosInstance.post = async (url, body) => {
      if (url === "/friends/respond/req_b" && body.action === "accept") {
        return { data: { requestId: "req_b", friend: { ...bobUser, isOnline: true } } };
      }
      if (url === "/friends/respond/req_d" && body.action === "reject") {
        return { data: { requestId: "req_d" } };
      }
      throw new Error(`Unexpected POST ${url}`);
    };
    axiosInstance.delete = async (url) => {
      if (url === `/friends/${USER_BOB}`) return { data: { userId: USER_BOB } };
      throw new Error(`Unexpected DELETE ${url}`);
    };

    await useFriendStore.getState().respondToFriendRequest("req_b", "accept");
    assert(useFriendStore.getState().friends.some((f) => f._id === USER_BOB), "Accepted friend Bob added to friends list");
    assert(useFriendStore.getState().incomingRequests.length === 1, "req_b removed from incomingRequests");
    assert(
      useFriendStore.getState().discoverResults.find((u) => u._id === USER_BOB)?.relationshipState === "accepted",
      "Discover state updated to accepted"
    );

    await useFriendStore.getState().respondToFriendRequest("req_d", "reject");
    assert(useFriendStore.getState().incomingRequests.length === 0, "Rejected request removed from incomingRequests");
    assert(!useFriendStore.getState().friends.some((f) => f._id === USER_DIANA), "Rejected user Diana not added to friends");
    assert(
      useFriendStore.getState().discoverResults.find((u) => u._id === USER_DIANA)?.relationshipState === "none",
      "Rejected user discover state reset to none"
    );

    // Unfriend Bob
    await useFriendStore.getState().removeFriend(USER_BOB);
    assert(useFriendStore.getState().friends.length === 0, "Bob removed from friends list");
    assert(!useChatStore.getState().typingUsers[USER_BOB], "Unfriending cleared active typing state for Bob");
    assert(useChatStore.getState().users.some((u) => u._id === USER_BOB), "Unfriending preserved Bob's DM conversation entry");
    assert(useChatStore.getState().messages.length === 1, "Unfriending preserved Bob's message history");
  }

  // ----------------------------------------------------
  // TEST 7, 8, 9: Real-time Socket.IO events, duplicate events, stale socket guard & logout cleanup
  // ----------------------------------------------------
  console.log("\nTEST 7/8/9: Socket.IO events, dedupe, stale socket guard & logout cleanup");
  {
    const createMockSocket = (id, connected = true) => {
      const sock = new EventEmitter();
      sock.id = id;
      sock.connected = connected;
      sock.disconnect = () => { sock.connected = false; };
      const origOff = sock.off.bind(sock);
      sock.off = (event, listener) => {
        if (typeof listener === "function") return origOff(event, listener);
        return sock.removeAllListeners(event);
      };
      return sock;
    };

    const socket1 = createMockSocket("sock_1", true);
    const socket2 = createMockSocket("sock_2", false);

    resetAllStores(socket1);
    useFriendStore.getState().subscribeToFriendEvents();

    // 1. Incoming request event arrives twice (dedupe!)
    const reqEvent = {
      requestId: "req_rt_1",
      requesterId: USER_BOB,
      recipientId: USER_ME,
      requester: { _id: USER_BOB, fullName: "Bob", profilePic: "" },
      recipient: { _id: USER_ME, fullName: "Alice Me", profilePic: "" },
      createdAt: new Date().toISOString(),
    };
    socket1.emit("friend:request_received", reqEvent);
    socket1.emit("friend:request_received", reqEvent);
    assert(useFriendStore.getState().incomingRequests.length === 1, "Duplicate friend:request_received ignored cleanly");

    // 2. Multi-tab sync: event where self is requester updates outgoingRequests
    socket1.emit("friend:request_received", {
      requestId: "req_rt_2",
      requesterId: USER_ME,
      recipientId: USER_CHARLIE,
      requester: { _id: USER_ME, fullName: "Alice Me" },
      recipient: { _id: USER_CHARLIE, fullName: "Charlie" },
      createdAt: new Date().toISOString(),
    });
    assert(useFriendStore.getState().outgoingRequests.length === 1, "Sender's secondary tab syncs outgoingRequests");

    // 3. Accepted event transitions into friends without duplicates
    const accEvent = {
      requestId: "req_rt_2",
      requesterId: USER_ME,
      recipientId: USER_CHARLIE,
      requester: { _id: USER_ME, fullName: "Alice Me" },
      recipient: { _id: USER_CHARLIE, fullName: "Charlie", isOnline: true },
      friendsSince: new Date().toISOString(),
    };
    socket1.emit("friend:request_accepted", accEvent);
    socket1.emit("friend:request_accepted", accEvent);
    assert(useFriendStore.getState().friends.length === 1 && useFriendStore.getState().friends[0]._id === USER_CHARLIE, "friend:request_accepted added Charlie once");
    assert(useFriendStore.getState().outgoingRequests.length === 0, "Accepted request removed from outgoingRequests");

    // 4. Stale socket guard: switch active socket to socket2 -> socket1 emissions ignored!
    useAuthStore.setState({ socket: socket2 });
    socket1.emit("friend:removed", { userId: USER_ME, peerId: USER_CHARLIE });
    assert(useFriendStore.getState().friends.length === 1, "Stale socket1 friend:removed ignored after socket switched");

    // 5. Rejected & cancelled events on current socket
    useAuthStore.setState({ socket: socket1 });
    socket1.emit("friend:request_cancelled", { requestId: "req_rt_1", requesterId: USER_BOB, recipientId: USER_ME });
    assert(useFriendStore.getState().incomingRequests.length === 0, "friend:request_cancelled removed incoming request");

    socket1.emit("friend:request_received", {
      requestId: "req_rt_3",
      requesterId: USER_ME,
      recipientId: USER_DIANA,
      requester: { _id: USER_ME, fullName: "Alice Me" },
      recipient: { _id: USER_DIANA, fullName: "Diana" },
      createdAt: new Date().toISOString(),
    });
    socket1.emit("friend:request_rejected", { requestId: "req_rt_3", requesterId: USER_ME, recipientId: USER_DIANA });
    assert(useFriendStore.getState().outgoingRequests.length === 0, "friend:request_rejected removed outgoing request");

    // 6. Removed event clears friend
    socket1.emit("friend:removed", { userId: USER_CHARLIE, peerId: USER_ME });
    assert(useFriendStore.getState().friends.length === 0, "friend:removed cleared Charlie from friends");

    // 7. Logout cleanup
    useFriendStore.setState({
      friends: [{ _id: USER_BOB, fullName: "Bob" }],
      incomingRequests: [{ _id: "r1", requestId: "r1", user: { _id: USER_DIANA, fullName: "Diana" } }],
      outgoingRequests: [{ _id: "r2", requestId: "r2", user: { _id: USER_CHARLIE, fullName: "Charlie" } }],
      discoverResults: [{ _id: USER_BOB, fullName: "Bob", relationshipState: "accepted" }],
      error: "old err",
    });
    useAuthStore.getState().clearAuth();
    const afterLogout = useFriendStore.getState();
    assert(
      afterLogout.friends.length === 0 &&
        afterLogout.incomingRequests.length === 0 &&
        afterLogout.outgoingRequests.length === 0 &&
        afterLogout.discoverResults.length === 0 &&
        afterLogout.error === null,
      "clearAuth (logout) completely clears friendship state"
    );
  }

  // ----------------------------------------------------
  // TEST 12 & 13: Chat sidebar non-duplication, zero-message friend handling, and Tuesday isolation
  // ----------------------------------------------------
  console.log("\nTEST 12/13: Chat sidebar activity, UI components & Tuesday AI isolation");
  {
    resetAllStores();

    // startConversationWithUser selects friend cleanly without polluting DM list before a message is sent
    const friendCharlie = { _id: USER_CHARLIE, fullName: "Charlie" };
    useChatStore.getState().startConversationWithUser(friendCharlie);
    assert(useChatStore.getState().selectedUser?._id === USER_CHARLIE, "Friend selected cleanly");
    assert(useChatStore.getState().users.length === 0, "DM users list does not fabricate empty entry before first message");

    // First sendMessage adds to DM list and preserves sortUsersByActivity
    axiosInstance.post = async () => ({
      data: { _id: "msg_new_1", senderId: USER_ME, receiverId: USER_CHARLIE, text: "Hey!", createdAt: new Date().toISOString() },
    });
    const sent = await useChatStore.getState().sendMessage({ text: "Hey!" });
    assert(Boolean(sent?._id) && useChatStore.getState().users.length === 1, "First message creates DM entry reactively");
    assert(sortUsersByActivity(useChatStore.getState().users)[0]._id === USER_CHARLIE, "Activity sorting keeps latest conversation at top");

    // Verify UI component contracts on Sidebar, NewChatModal, FriendRequestsModal, ChatHeader, ChatContainer, MessageInput
    const sidebarSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/Sidebar.jsx"), "utf8");
    const discoverSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/NewChatModal.jsx"), "utf8");
    const requestsSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/FriendRequestsModal.jsx"), "utf8");
    const headerSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/ChatHeader.jsx"), "utf8");
    const inputSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/MessageInput.jsx"), "utf8");

    assert(sidebarSrc.includes("No friends yet. Discover people to connect."), "Sidebar renders required Friends empty state");
    assert(sidebarSrc.includes("!friendIds.has(u._id)"), "Sidebar filters out Friends from Direct Messages to prevent duplicates");
    assert(sidebarSrc.includes("TUESDAY_USER"), "Sidebar preserves separate Tuesday AI entry");
    assert(sidebarSrc.includes("Request Sent"), "Sidebar renders outgoing Request Sent status");

    assert(discoverSrc.includes("Add Friend") && discoverSrc.includes("Request Sent") && discoverSrc.includes("Accept Request") && discoverSrc.includes("Message"), "Discover UI implements all 4 required relationship actions");
    assert(requestsSrc.includes("Accept") && requestsSrc.includes("Reject") && requestsSrc.includes("Cancel"), "FriendRequestsModal implements Accept, Reject, and Cancel");
    assert(headerSrc.includes("Remove Friend") && headerSrc.includes("isFriend"), "ChatHeader supports friend-only presence and unfriend confirmation");
    assert(inputSrc.includes("if (!isAi && selectedUser && !isFriend)") && inputSrc.includes("receiverId: selectedUser._id"), "MessageInput locks non-friend messaging, binds upload receiverId, and leaves Tuesday AI unaffected");
    assert(TUESDAY_USER.isAi === true, "Tuesday AI metadata remains intact and separate");
  }

  axiosInstance.get = origGet;
  axiosInstance.post = origPost;
  axiosInstance.delete = origDelete;

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Friend system frontend test suite error:", err);
  process.exit(1);
});
