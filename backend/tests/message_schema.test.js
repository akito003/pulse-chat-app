/**
 * Focused Schema Tests for Message Model (Phase 1 — Read Receipts & Delivery Status)
 */

import mongoose from "mongoose";
import Message from "../src/models/message.model.js";
import { sendMessage } from "../src/controllers/message.controller.js";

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

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: MESSAGE SCHEMA TEST SUITE (PHASE 1)");
  console.log("=================================================\n");

  const schema = Message.schema;

  // 1. Receipt fields exist with Date type and null default
  const deliveredPath = schema.path("deliveredAt");
  const seenPath = schema.path("seenAt");

  assert(Boolean(deliveredPath), "deliveredAt path exists on Message schema");
  assert(
    deliveredPath?.instance === "Date",
    "deliveredAt is a Date schema type"
  );
  assert(
    deliveredPath?.defaultValue === null,
    "deliveredAt defaults to null"
  );

  assert(Boolean(seenPath), "seenAt path exists on Message schema");
  assert(seenPath?.instance === "Date", "seenAt is a Date schema type");
  assert(seenPath?.defaultValue === null, "seenAt defaults to null");

  // 2. Document instantiation defaults and explicit Date assignment
  const senderId = new mongoose.Types.ObjectId();
  const receiverId = new mongoose.Types.ObjectId();

  const defaultDoc = new Message({
    senderId,
    receiverId,
    text: "Hello",
  });

  assert(
    defaultDoc.deliveredAt === null,
    "New Message instance defaults deliveredAt to null"
  );
  assert(
    defaultDoc.seenAt === null,
    "New Message instance defaults seenAt to null"
  );
  assert(
    defaultDoc.validateSync() === undefined,
    "New Message instance with default receipt fields passes validation"
  );

  const deliveredDate = new Date("2026-11-27T10:00:00.000Z");
  const seenDate = new Date("2026-11-27T10:01:00.000Z");
  const receiptDoc = new Message({
    senderId,
    receiverId,
    text: "Hello with receipts",
    deliveredAt: deliveredDate,
    seenAt: seenDate,
  });

  assert(
    receiptDoc.deliveredAt instanceof Date &&
      receiptDoc.deliveredAt.getTime() === deliveredDate.getTime(),
    "Message instance accepts Date for deliveredAt"
  );
  assert(
    receiptDoc.seenAt instanceof Date &&
      receiptDoc.seenAt.getTime() === seenDate.getTime(),
    "Message instance accepts Date for seenAt"
  );
  assert(
    receiptDoc.validateSync() === undefined,
    "Message instance with Date receipt fields passes validation"
  );

  // 3. Existing fields preserved
  for (const field of ["senderId", "receiverId", "text", "image", "video", "uploadId"]) {
    assert(Boolean(schema.path(field)), `Existing field '${field}' is preserved`);
  }
  assert(schema.options.timestamps === true, "Schema timestamps option remains true");

  // 4. Compound index and existing uploadId index, no duplicates
  const indexes = schema.indexes();
  const conversationIndexes = indexes.filter(
    ([fields]) =>
      fields.senderId === 1 &&
      fields.receiverId === 1 &&
      fields.createdAt === -1
  );
  assert(
    conversationIndexes.length === 1,
    "Compound index { senderId: 1, receiverId: 1, createdAt: -1 } is defined exactly once"
  );

  const uploadIndexes = indexes.filter(([fields]) => fields.uploadId === 1);
  assert(
    uploadIndexes.length === 1 &&
      uploadIndexes[0][1]?.unique === true &&
      uploadIndexes[0][1]?.sparse === true,
    "Existing unique+sparse uploadId index is preserved without duplication"
  );

  // 5. receiptsTracked marker & legacy hydration behavior
  const trackedPath = schema.path("receiptsTracked");
  assert(Boolean(trackedPath), "receiptsTracked path exists on Message schema");
  assert(trackedPath?.instance === "Boolean", "receiptsTracked is a Boolean schema type");
  assert(
    trackedPath?.defaultValue === undefined,
    "receiptsTracked does NOT define a schema default"
  );

  const hydratedLegacy = Message.hydrate({
    _id: new mongoose.Types.ObjectId(),
    senderId,
    receiverId,
    text: "Legacy BSON doc",
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
  }).toJSON();
  assert(
    hydratedLegacy.receiptsTracked === undefined,
    "Hydrated legacy document remains unmarked (receiptsTracked === undefined)"
  );

  // 6. sendMessage controller persists receiptsTracked: true on newly created messages
  let responseStatus = null;
  let responseBody = null;
  const mockRes = {
    status(code) {
      responseStatus = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };
  await sendMessage(
    {
      params: { id: receiverId.toString() },
      user: { _id: senderId },
      body: { text: "New tracked message" },
      headers: {},
    },
    mockRes,
    {
      areFriends: async () => true,
      getSocketIdsFn: () => [],
      ioServer: { to: () => ({ emit: () => {} }) },
      createMessageDoc: (data) => {
        const doc = new Message(data);
        doc.save = async () => doc;
        return doc;
      },
    }
  );
  const serializedCreated = responseBody?.toJSON ? responseBody.toJSON() : responseBody;
  assert(
    responseStatus === 201 &&
      serializedCreated?.receiptsTracked === true &&
      serializedCreated?.deliveredAt === null &&
      serializedCreated?.seenAt === null,
    "sendMessage persists and returns receiptsTracked: true with null receipt timestamps"
  );

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test suite crashed:", err);
  process.exit(1);
});
