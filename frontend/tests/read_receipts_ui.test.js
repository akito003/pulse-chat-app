/**
 * Automated Verification Suite for Read Receipt Status Indicators (Phase 5)
 * Renders actual <MessageBubble /> components via react-dom/server and verifies
 * real-time Zustand receipt updates driving UI state.
 */

import React from "react";
import path from "path";
import { fileURLToPath } from "url";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer as createViteServer } from "../node_modules/vite/dist/node/index.js";
import Message from "../../backend/src/models/message.model.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, "..");

const USER_A = "65000000000000000000000a";
const USER_B = "65000000000000000000000b";
const PARTNER = { _id: USER_B, fullName: "User B", isAi: false };
const TUESDAY_PARTNER = { _id: "tuesday-ai-companion", fullName: "Tuesday", isAi: true };

function makeMsgId(n) {
  return `6900000000000000000000${n.toString(16).padStart(2, "0")}`;
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: READ RECEIPT STATUS UI SUITE (PHASE 5)");
  console.log("=================================================\n");

  const vite = await createViteServer({
    root: frontendRoot,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  let passed = 0;
  let failed = 0;

  try {
    const { default: MessageBubble } = await vite.ssrLoadModule("/src/components/MessageBubble.jsx");
    const { getReceiptStatus } = await vite.ssrLoadModule("/src/lib/receiptStatus.js");
    const { useChatStore } = await vite.ssrLoadModule("/src/store/useChatStore.js");
    const { useAuthStore } = await vite.ssrLoadModule("/src/store/useAuthStore.js");

    function renderBubble(message, isOwn, selectedUser = PARTNER) {
      return renderToStaticMarkup(
        React.createElement(MessageBubble, { message, isOwn, selectedUser })
      );
    }

    function assert(condition, message) {
      if (condition) {
        console.log(`  [PASS] ${message}`);
        passed++;
      } else {
        console.error(`  [FAIL] ${message}`);
        failed++;
      }
    }

  // 1. Newly created outgoing message with receiptsTracked: true and null receipt fields -> Sent
  {
    const html = renderBubble(
      {
        _id: makeMsgId(1),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Hello",
        deliveredAt: null,
        seenAt: null,
        receiptsTracked: true,
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    assert(
      html.includes('data-receipt-status="sent"') &&
        html.includes('aria-label="Sent"') &&
        html.includes('title="Sent"') &&
        html.includes("text-zinc-500"),
      "1. Newly created outgoing message with receiptsTracked: true and null receipt fields renders Sent indicator"
    );
  }

  // 2. Delivered message -> double grey check
  {
    const html = renderBubble(
      {
        _id: makeMsgId(2),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Delivered msg",
        receiptsTracked: true,
        deliveredAt: "2026-11-27T10:01:00.000Z",
        seenAt: null,
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    assert(
      html.includes('data-receipt-status="delivered"') &&
        html.includes('aria-label="Delivered"') &&
        html.includes("text-zinc-400"),
      "2. Delivered outgoing message renders Delivered indicator"
    );
  }

  // 3. Seen message -> double blue check & 4. Seen takes precedence over delivered
  {
    const html = renderBubble(
      {
        _id: makeMsgId(3),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Seen msg",
        receiptsTracked: true,
        deliveredAt: "2026-11-27T10:01:00.000Z",
        seenAt: "2026-11-27T10:02:00.000Z",
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    const seenOnlyHtml = renderBubble(
      {
        _id: makeMsgId(4),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Seen only",
        receiptsTracked: true,
        deliveredAt: null,
        seenAt: "2026-11-27T10:02:00.000Z",
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    assert(
      html.includes('data-receipt-status="seen"') &&
        html.includes('aria-label="Seen"') &&
        html.includes("text-sky-400"),
      "3. Seen outgoing message renders blue Seen indicator"
    );
    assert(
      seenOnlyHtml.includes('data-receipt-status="seen"') &&
        !seenOnlyHtml.includes('data-receipt-status="delivered"'),
      "4. Seen takes precedence over delivered"
    );
  }

  // 5. Incoming message has no indicator
  {
    const html = renderBubble(
      {
        _id: makeMsgId(5),
        senderId: USER_B,
        receiverId: USER_A,
        text: "Incoming",
        deliveredAt: "2026-11-27T10:01:00.000Z",
        seenAt: "2026-11-27T10:02:00.000Z",
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      false
    );
    assert(
      !html.includes("data-receipt-status"),
      "5. Incoming message renders no receipt indicator"
    );
  }

  // 6. Tuesday AI message has no indicator
  {
    const html = renderBubble(
      {
        _id: makeMsgId(6),
        role: "user",
        content: "Hi Tuesday",
        deliveredAt: null,
        seenAt: null,
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true,
      TUESDAY_PARTNER
    );
    assert(
      !html.includes("data-receipt-status"),
      "6. Tuesday AI message renders no receipt indicator"
    );
  }

  // 7. Optimistic unsaved message has no indicator
  {
    const noIdHtml = renderBubble(
      {
        senderId: USER_A,
        receiverId: USER_B,
        text: "Optimistic",
        deliveredAt: null,
        seenAt: null,
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    const tempIdHtml = renderBubble(
      {
        _id: "temp-12345",
        senderId: USER_A,
        receiverId: USER_B,
        text: "Optimistic temp",
        isOptimistic: true,
        deliveredAt: null,
        seenAt: null,
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    assert(
      !noIdHtml.includes("data-receipt-status") &&
        !tempIdHtml.includes("data-receipt-status"),
      "7. Optimistic unsaved message renders no receipt indicator"
    );
  }

  // 8. Historical message hydrated via Mongoose Message.hydrate().toJSON() has no indicator
  {
    const hydratedLegacy = Message.hydrate({
      _id: makeMsgId(8),
      senderId: USER_A,
      receiverId: USER_B,
      text: "Legacy message in MongoDB",
      createdAt: new Date("2025-01-01T10:00:00.000Z"),
    }).toJSON();

    // Mongoose hydrates deliveredAt: null, seenAt: null, but leaves receiptsTracked undefined
    const html = renderBubble(hydratedLegacy, true);
    assert(
      hydratedLegacy.deliveredAt === null &&
        hydratedLegacy.seenAt === null &&
        hydratedLegacy.receiptsTracked === undefined &&
        !html.includes("data-receipt-status") &&
        getReceiptStatus(hydratedLegacy, { isOwn: true, selectedUser: PARTNER }) === null,
      "8. Hydrated legacy Mongoose document (with null defaults but no receiptsTracked) renders no indicator"
    );

    // Missing marker with explicit null OR populated timestamps never produces a receipt indicator
    const unmarkedHtml = renderBubble(
      {
        _id: makeMsgId(80),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Unmarked",
        deliveredAt: null,
        seenAt: null,
      },
      true
    );
    const legacyWithTimestampsHtml = renderBubble(
      {
        _id: makeMsgId(81),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Legacy with timestamps",
        deliveredAt: "2026-11-27T10:00:00.000Z",
        seenAt: "2026-11-27T10:01:00.000Z",
      },
      true
    );
    assert(
      !unmarkedHtml.includes("data-receipt-status") &&
        !legacyWithTimestampsHtml.includes("data-receipt-status"),
      "8b. Legacy/untracked messages never render an indicator even when timestamps are populated"
    );
  }

  // 9. Receipt update changes indicator without reloading messages
  {
    const listeners = new Map();
    const mockSocket = {
      id: "ui-sock",
      connected: true,
      on(e, fn) {
        if (!listeners.has(e)) listeners.set(e, []);
        listeners.get(e).push(fn);
      },
      off(e) {
        listeners.delete(e);
      },
      emit() {},
      trigger(e, p) {
        for (const fn of listeners.get(e) || []) fn(p);
      },
    };
    const M9 = makeMsgId(9);
    useAuthStore.setState({ authUser: { _id: USER_A }, socket: mockSocket });
    useChatStore.setState({
      selectedUser: PARTNER,
      messages: [
        {
          _id: M9,
          senderId: USER_A,
          receiverId: USER_B,
          text: "Live update",
          deliveredAt: null,
          seenAt: null,
          receiptsTracked: true,
          createdAt: "2026-11-27T10:00:00.000Z",
        },
      ],
      users: [],
    });
    useChatStore.getState().subscribeToMessages();

    const htmlSent = renderBubble(useChatStore.getState().messages[0], true);
    mockSocket.trigger("message:status_update", {
      updates: [{ messageId: M9, deliveredAt: "2026-11-27T10:01:00.000Z", seenAt: null }],
    });
    const htmlDelivered = renderBubble(useChatStore.getState().messages[0], true);
    mockSocket.trigger("message:status_update", {
      updates: [
        {
          messageId: M9,
          deliveredAt: "2026-11-27T10:01:00.000Z",
          seenAt: "2026-11-27T10:02:00.000Z",
        },
      ],
    });
    const htmlSeen = renderBubble(useChatStore.getState().messages[0], true);

    assert(
      htmlSent.includes('data-receipt-status="sent"') &&
        htmlDelivered.includes('data-receipt-status="delivered"') &&
        htmlSeen.includes('data-receipt-status="seen"'),
      "9. Real-time message:status_update transitions indicator Sent -> Delivered -> Seen without reload"
    );
    useChatStore.getState().unsubscribeFromMessages();
  }

  // 10. Existing image/video messages still render correctly alongside receipt indicators
  {
    const mediaHtml = renderBubble(
      {
        _id: makeMsgId(10),
        senderId: USER_A,
        receiverId: USER_B,
        text: "Check this out",
        image: "https://res.cloudinary.com/demo/image/upload/sample.jpg",
        video: "https://res.cloudinary.com/demo/video/upload/sample.mp4",
        receiptsTracked: true,
        deliveredAt: "2026-11-27T10:01:00.000Z",
        seenAt: "2026-11-27T10:02:00.000Z",
        createdAt: "2026-11-27T10:00:00.000Z",
      },
      true
    );
    assert(
      mediaHtml.includes("<img") &&
        mediaHtml.includes("<video") &&
        mediaHtml.includes("Check this out") &&
        mediaHtml.includes('data-receipt-status="seen"'),
      "10. Image, video, text, and receipt indicator all render cleanly together"
    );
  }
  } finally {
    await vite.close();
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
