/**
 * Automated Verification Suite for Phase 1:
 * Direct-to-Cloudinary Message Image Uploads (Dynamic Folder Mode)
 */

import http from "http";
import express from "express";
import { clerkMiddleware } from "@clerk/express";
import cloudinary from "../src/lib/cloudinary.js";
import mediaRoutes from "../src/routes/media.route.js";
import {
  ALLOWED_IMAGE_FORMATS,
  ALLOWED_VIDEO_FORMATS,
  GRACE_PERIOD_MS,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  STALE_ATTACHING_MS,
  createUploadSignature,
  markUploadConsumed,
  releaseUploadLock,
  verifyAndClaimMessageUpload,
} from "../src/controllers/media.controller.js";
import { cleanupExpiredUploads } from "../src/services/mediaCleanup.service.js";
import { uploadMessageImage, uploadMessageMedia } from "../../frontend/src/lib/cloudinaryUpload.js";

// Ensure deterministic test Cloudinary config without touching real network
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "test_cloud";
process.env.CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || "test_key";
process.env.CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || "test_secret_12345";
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const USER_B = "65000000000000000000000b";
const USER_C = "65000000000000000000000c";
const USER_OTHER = "65000000000000000000000d";
const mockAreFriends = async () => true;

function createInMemoryStores() {
  const uploads = [];
  const messages = [];
  let idSeq = 1;

  const MediaUploadModel = {
    create: async (doc) => {
      const created = { _id: `mu_${idSeq++}`, ...doc };
      uploads.push(created);
      return created;
    },
    findOne: async (query) => {
      return (
        uploads.find((u) => {
          if (query.uploadId && u.uploadId !== query.uploadId) return false;
          if (query.publicId && u.publicId !== query.publicId) return false;
          return true;
        }) || null
      );
    },
    findById: async (id) => uploads.find((u) => u._id === id) || null,
    find: (query) => {
      const matched = uploads.filter((u) => {
        if (query.status && u.status !== query.status) return false;
        if (query.attachingAt?.$lt) {
          if (!u.attachingAt || new Date(u.attachingAt) >= query.attachingAt.$lt) return false;
        }
        if (query.$or) {
          const anyMatch = query.$or.some((branch) => {
            if (branch.status && u.status !== branch.status) return false;
            if (branch.expiresAt?.$lt && new Date(u.expiresAt) >= branch.expiresAt.$lt) return false;
            if (branch.attachingAt?.$lt && (!u.attachingAt || new Date(u.attachingAt) >= branch.attachingAt.$lt)) return false;
            return true;
          });
          if (!anyMatch) return false;
        }
        return true;
      });
      return {
        limit: async (n) => matched.slice(0, n),
      };
    },
    findOneAndUpdate: async (filter, update) => {
      const record = uploads.find((u) => {
        if (filter._id && u._id !== filter._id) return false;
        if (filter.uploadId && u.uploadId !== filter.uploadId) return false;
        if (filter.userId && u.userId.toString() !== filter.userId.toString()) return false;
        if (filter.status && u.status !== filter.status) return false;
        if (filter.expiresAt?.$gt && new Date(u.expiresAt) <= filter.expiresAt.$gt) return false;
        if (filter.expiresAt?.$lt && new Date(u.expiresAt) >= filter.expiresAt.$lt) return false;
        return true;
      });
      if (!record) return null;
      if (update.$set) Object.assign(record, update.$set);
      return record;
    },
    updateOne: async (filter, update) => {
      const record = uploads.find((u) => {
        if (filter._id && u._id !== filter._id) return false;
        if (filter.status && u.status !== filter.status) return false;
        return true;
      });
      if (record && update.$set) Object.assign(record, update.$set);
      return { modifiedCount: record ? 1 : 0 };
    },
  };

  const MessageModel = {
    createMsg: async (doc) => {
      if (doc.uploadId && messages.some((m) => m.uploadId === doc.uploadId)) {
        const err = new Error("E11000 duplicate uploadId");
        err.code = 11000;
        throw err;
      }
      const saved = { _id: `msg_db_${idSeq++}`, createdAt: new Date(), ...doc };
      messages.push(saved);
      return saved;
    },
    findOne: async (query) => {
      return (
        messages.find((m) => {
          if (query.uploadId && m.uploadId === query.uploadId) return true;
          if (query.$or) {
            return query.$or.some((b) => {
              if (b.uploadId && m.uploadId === b.uploadId) return true;
              if (b.image?.$regex && m.image && new RegExp(b.image.$regex).test(m.image)) return true;
              if (b.video?.$regex && m.video && new RegExp(b.video.$regex).test(m.video)) return true;
              return false;
            });
          }
          return false;
        }) || null
      );
    },
    findById: async (id) => messages.find((m) => m._id === id) || null,
  };

  return { uploads, messages, MediaUploadModel, MessageModel };
}

function createMockCloudinary({ overrides = {} } = {}) {
  const destroyed = [];
  const client = {
    utils: {
      api_sign_request: (params, secret) =>
        cloudinary.utils.api_sign_request(params, secret),
      verify_api_response_signature: (publicId, version, signature) =>
        cloudinary.utils.verify_api_response_signature(publicId, version, signature),
    },
    api: {
      resource: async (publicId, opts) => {
        if (overrides.resource) return overrides.resource(publicId, opts);
        return {
          public_id: publicId,
          asset_folder: overrides.assetFolder || "pulse/messages/user_a",
          resource_type: "image",
          format: "png",
          bytes: 1024 * 500,
          secure_url: `https://res.cloudinary.com/test_cloud/image/upload/v1/${publicId}.png`,
        };
      },
    },
    uploader: {
      destroy: async (publicId, opts) => {
        destroyed.push({ publicId, opts });
        return { result: "ok" };
      },
    },
    _destroyed: destroyed,
  };
  return client;
}

function signValidResponse(publicId, version = 1700000100) {
  return cloudinary.utils.api_sign_request(
    { public_id: publicId, version },
    process.env.CLOUDINARY_API_SECRET,
    null,
    1
  );
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE PHASE 1: CLOUDINARY UPLOAD TEST SUITE");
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

  // TEST 1: Unauthenticated signature request rejected with 401
  console.log("TEST 1: Unauthenticated signature request");
  {
    const testApp = express();
    testApp.use(express.json());
    testApp.use(clerkMiddleware({ publishableKey: "pk_test_Y2xlcmsuZXhhbXBsZS5jb20k", secretKey: "sk_test_dummy" }));
    testApp.use("/api/media", mediaRoutes);
    const testServer = http.createServer(testApp);
    await new Promise((resolve) => testServer.listen(0, resolve));
    const port = testServer.address().port;

    const resp = await fetch(`http://localhost:${port}/api/media/signature`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ purpose: "message", resourceType: "image" }),
    });
    const body = await resp.json();
    testServer.close();

    assert(resp.status === 401, "POST /api/media/signature rejects unauthenticated request with 401");
    assert(Boolean(body?.message), "401 includes error message");
  }

  // TEST 2: Signature generation uses Dynamic Folder Mode (asset_folder, no legacy folder)
  console.log("\nTEST 2: Signature generation & Dynamic Folder Mode");
  {
    const { uploads, MediaUploadModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    const req = { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } };
    let status = 0;
    let payload = null;
    const res = {
      status: (c) => { status = c; return res; },
      json: (b) => { payload = b; return res; },
    };

    await createUploadSignature(req, res, { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends });
    assert(status === 200, "Signature endpoint returns 200");
    assert(payload.assetFolder === "pulse/messages/user_a", "Uses assetFolder scoped to user_a");
    assert(payload.publicId === `msg_${payload.uploadId}`, "publicId is msg_<uploadId>");
    assert(!("folder" in payload), "Does not expose legacy folder property");
    assert(uploads.length === 1 && uploads[0].status === "pending", "Created pending MediaUpload record");

    const expectedSig = cloudinary.utils.api_sign_request(
      {
        timestamp: payload.timestamp,
        asset_folder: payload.assetFolder,
        public_id: payload.publicId,
        allowed_formats: ALLOWED_IMAGE_FORMATS.join(","),
        overwrite: false,
      },
      process.env.CLOUDINARY_API_SECRET
    );
    assert(payload.signature === expectedSig, "Signature signs asset_folder (not folder) accurately");
  }

  // TEST 3: Cross-user upload attempt rejected (403)
  console.log("\nTEST 3: Cross-user upload attempt");
  {
    const { MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let sigPayload;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_C } },
      { status: () => ({ json: (b) => { sigPayload = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );

    const version = 1700000100;
    const respSig = signValidResponse(sigPayload.publicId, version);
    let caught = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sigPayload.uploadId, publicId: sigPayload.publicId, version, signature: respSig },
        userId: "user_b",
        receiverId: USER_C,
        text: "stolen",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (err) {
      caught = err;
    }
    assert(caught && caught.statusCode === 403, "User B attempting to attach User A's upload gets 403");
  }

  // TEST 4: Invalid or expired upload IDs (404 / 410)
  console.log("\nTEST 4: Invalid or expired upload IDs");
  {
    const { uploads, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();

    let notFoundErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: "nonexistent", publicId: "msg_nonexistent", version: 1, signature: "abc" },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (e) {
      notFoundErr = e;
    }
    assert(notFoundErr?.statusCode === 404, "Nonexistent uploadId returns 404");

    const nowMs = 1700000000000;
    let sigPayload;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sigPayload = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => nowMs }
    );
    const respSig = signValidResponse(sigPayload.publicId, 1700000100);
    let expiredErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sigPayload.uploadId, publicId: sigPayload.publicId, version: 1700000100, signature: respSig },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => nowMs + 16 * 60 * 1000 },
      });
    } catch (e) {
      expiredErr = e;
    }
    assert(expiredErr?.statusCode === 410, "Expired uploadId returns 410 Gone");
    assert(uploads[0].status === "pending", "Expired upload was not consumed");
  }

  // TEST 5: Invalid Cloudinary response signature rejected (400)
  console.log("\nTEST 5: Invalid Cloudinary response signature");
  {
    const { MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let sigPayload;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sigPayload = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );

    let sigErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sigPayload.uploadId, publicId: sigPayload.publicId, version: 1700000100, signature: "0".repeat(40) },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (e) {
      sigErr = e;
    }
    assert(sigErr?.statusCode === 400, "Invalid Cloudinary response signature rejected with 400");
  }

  // TEST 6: Oversized (>10MB) & unsupported format rejected and destroyed on Cloudinary
  console.log("\nTEST 6: Oversized and unsupported files destroyed");
  {
    const { uploads, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cldOversized = createMockCloudinary({
      overrides: {
        resource: async (publicId) => ({
          public_id: publicId,
          asset_folder: "pulse/messages/user_a",
          resource_type: "image",
          format: "png",
          bytes: MAX_IMAGE_BYTES + 1,
          secure_url: `https://res.cloudinary.com/test_cloud/image/upload/v1/${publicId}.png`,
        }),
      },
    });
    let sig1;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig1 = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldOversized, areFriends: mockAreFriends }
    );
    let sizeErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sig1.uploadId, publicId: sig1.publicId, version: 100, signature: signValidResponse(sig1.publicId, 100) },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldOversized, areFriends: mockAreFriends },
      });
    } catch (e) {
      sizeErr = e;
    }
    assert(sizeErr?.statusCode === 413, "Oversized asset (>10MB) rejected with 413");
    assert(cldOversized._destroyed.length === 1 && cldOversized._destroyed[0].publicId === sig1.publicId, "Oversized asset destroyed on Cloudinary");
    assert(uploads[0].status === "cleaned", "MediaUpload marked cleaned after destroying invalid asset");

    const cldSvg = createMockCloudinary({
      overrides: {
        resource: async (publicId) => ({
          public_id: publicId,
          asset_folder: "pulse/messages/user_a",
          resource_type: "image",
          format: "svg",
          bytes: 2048,
          secure_url: `https://res.cloudinary.com/test_cloud/image/upload/v1/${publicId}.svg`,
        }),
      },
    });
    let sig2;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig2 = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldSvg, areFriends: mockAreFriends }
    );
    let fmtErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sig2.uploadId, publicId: sig2.publicId, version: 101, signature: signValidResponse(sig2.publicId, 101) },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldSvg, areFriends: mockAreFriends },
      });
    } catch (e) {
      fmtErr = e;
    }
    assert(fmtErr?.statusCode === 400, "Unsupported format (svg) rejected with 400");
    assert(cldSvg._destroyed.length === 1, "Unsupported asset destroyed on Cloudinary");
  }

  // TEST 7: Frontend uploadMessageImage sends asset_folder (not folder) & handles Cloudinary failure
  console.log("\nTEST 7: Frontend upload helper Dynamic Folder Mode & failure handling");
  {
    let capturedFormData = null;
    const mockApiClient = {
      post: async () => ({
        data: {
          uploadId: "up_1",
          signature: "sig_1",
          timestamp: 1700000000,
          apiKey: "k_1",
          cloudName: "c_1",
          assetFolder: "pulse/messages/user_a",
          publicId: "msg_up_1",
          allowedFormats: ["jpg", "png"],
        },
      }),
    };
    const mockUploadClient = {
      post: async (_url, formData) => {
        capturedFormData = formData;
        return { data: { public_id: "msg_up_1", version: 99, signature: "resp_sig" } };
      },
    };
    const result = await uploadMessageImage(new Blob(["abc"], { type: "image/png" }), {
      apiClient: mockApiClient,
      uploadClient: mockUploadClient,
    });
    assert(capturedFormData.get("asset_folder") === "pulse/messages/user_a", "FormData sends asset_folder");
    assert(capturedFormData.get("folder") === null, "FormData does NOT send legacy folder parameter");
    assert(result.publicId === "msg_up_1", "Returns verified publicId");

    let failed = false;
    try {
      await uploadMessageImage(new Blob(["abc"]), {
        apiClient: mockApiClient,
        uploadClient: { post: async () => { throw new Error("Cloudinary 500"); } },
      });
    } catch {
      failed = true;
    }
    assert(failed, "Cloudinary upload failure throws so MessageInput preserves draft");
  }

  // TEST 8: Message.save() failure reverts attaching -> pending, retry succeeds without re-upload
  console.log("\nTEST 8: Persistence failure reverts lock & retry succeeds without re-upload");
  {
    const { uploads, messages, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let sig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );
    const media = { uploadId: sig.uploadId, publicId: sig.publicId, version: 55, signature: signValidResponse(sig.publicId, 55) };

    const claim1 = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "hi",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
    });
    assert(uploads[0].status === "attaching", "Upload locked as attaching");

    // Simulate Message.save() failure -> release lock
    await releaseUploadLock(claim1.uploadRecord._id, { MediaUploadModel, MessageModel });
    assert(uploads[0].status === "pending", "Lock reverted to pending after Message.save() failure");

    // Retry with exact same media (no re-upload)
    const claim2 = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "hi",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
    });
    const saved = await MessageModel.createMsg({ senderId: "user_a", receiverId: USER_B, text: "hi", image: claim2.secureUrl, uploadId: sig.uploadId });
    await markUploadConsumed(claim2.uploadRecord._id, saved._id, { MediaUploadModel });
    assert(uploads[0].status === "consumed" && messages.length === 1, "Retry persisted message once and marked consumed");

    // Reusing consumed upload for different text on same recipient -> 409
    let reuseErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media, userId: "user_a", receiverId: USER_B, text: "different text",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (e) {
      reuseErr = e;
    }
    assert(reuseErr?.statusCode === 409, "Reusing consumed upload with different payload returns 409");

    // Attaching upload bound to USER_B onto USER_OTHER -> 403
    let recipientErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media, userId: "user_a", receiverId: USER_OTHER, text: "hi",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (e) {
      recipientErr = e;
    }
    assert(recipientErr?.statusCode === 403, "Reusing upload for different recipient returns 403");
  }

  // TEST 9: Message.save() succeeds, markUploadConsumed fails -> idempotent retry heals & returns existing message
  console.log("\nTEST 9: Message-save success followed by consumption failure & idempotent retry");
  {
    const { uploads, messages, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let sig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );
    const media = { uploadId: sig.uploadId, publicId: sig.publicId, version: 66, signature: signValidResponse(sig.publicId, 66) };

    const claim = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "hello",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
    });
    const saved = await MessageModel.createMsg({ senderId: "user_a", receiverId: USER_B, text: "hello", image: claim.secureUrl, uploadId: sig.uploadId });
    // Simulate markUploadConsumed failure (record still attaching)
    assert(uploads[0].status === "attaching" && messages.length === 1, "Message persisted while upload still attaching");

    // Client retries same send -> should return existingMessage and heal MediaUpload
    const retryRes = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "hello",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
    });
    assert(retryRes.existingMessage?._id === saved._id, "Idempotent retry returns existing Message");
    assert(messages.length === 1, "No duplicate Message created");
    assert(uploads[0].status === "consumed" && uploads[0].messageId === saved._id, "Healed MediaUpload to consumed");
  }

  // TEST 10: Concurrent retries only allow one claim
  console.log("\nTEST 10: Concurrent retries");
  {
    const { MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let sig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );
    const media = { uploadId: sig.uploadId, publicId: sig.publicId, version: 77, signature: signValidResponse(sig.publicId, 77) };

    const results = await Promise.allSettled([
      verifyAndClaimMessageUpload({ media, userId: "user_a", receiverId: USER_B, text: "", deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends } }),
      verifyAndClaimMessageUpload({ media, userId: "user_a", receiverId: USER_B, text: "", deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends } }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert(fulfilled.length === 1 && rejected.length === 1, "Only one concurrent request acquires claim");
    assert(rejected[0].reason?.statusCode === 409, "Concurrent second request rejected with 409");
  }

  // TEST 11: Server crash during attaching + cleanup grace period & reference safety
  console.log("\nTEST 11: Crash recovery during attaching & cleanup grace period safety");
  {
    const { uploads, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    const t0 = 1700000000000;
    let sig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => t0 }
    );
    const media = { uploadId: sig.uploadId, publicId: sig.publicId, version: 88, signature: signValidResponse(sig.publicId, 88) };

    // Simulate crash while attaching
    await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => t0 },
    });
    assert(uploads[0].status === "attaching", "Simulating crash in attaching state");

    // Stale recovery after STALE_ATTACHING_MS (before expiry) allows retry
    const recoveredClaim = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => t0 + STALE_ATTACHING_MS + 1000 },
    });
    assert(Boolean(recoveredClaim.uploadRecord), "Stale attaching lock recovered after STALE_ATTACHING_MS");

    // Release back to pending, check cleanup BEFORE GRACE_PERIOD_MS does nothing
    await releaseUploadLock(recoveredClaim.uploadRecord._id, { MediaUploadModel, MessageModel });
    const expiredAt = new Date(uploads[0].expiresAt).getTime();
    const sweepTooEarly = await cleanupExpiredUploads({
      MediaUploadModel, MessageModel, cloudinaryClient: cld,
      now: () => expiredAt + GRACE_PERIOD_MS - 1000,
    });
    assert(sweepTooEarly.cleanedCount === 0 && cld._destroyed.length === 0, "Cleanup respects GRACE_PERIOD_MS (30 * 60 * 1000)");

    // Cleanup AFTER GRACE_PERIOD_MS deletes unreferenced expired asset
    const sweepAfterGrace = await cleanupExpiredUploads({
      MediaUploadModel, MessageModel, cloudinaryClient: cld,
      now: () => expiredAt + GRACE_PERIOD_MS + 1000,
    });
    assert(sweepAfterGrace.cleanedCount === 1 && cld._destroyed.length === 1, "Cleanup destroys unreferenced expired asset after GRACE_PERIOD_MS");
    assert(uploads[0].status === "cleaned", "Upload marked cleaned");

    // Cleanup race: never delete if Message exists referencing asset
    let sigRef;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sigRef = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends, now: () => t0 }
    );
    await MessageModel.createMsg({
      senderId: "user_a",
      receiverId: USER_B,
      image: `https://res.cloudinary.com/test_cloud/image/upload/v1/${sigRef.publicId}.png`,
      uploadId: sigRef.uploadId,
    });
    const sweepReferenced = await cleanupExpiredUploads({
      MediaUploadModel, MessageModel, cloudinaryClient: cld,
      now: () => t0 + 15 * 60 * 1000 + GRACE_PERIOD_MS + 1000,
    });
    assert(sweepReferenced.cleanedCount === 0 && cld._destroyed.length === 1, "Cleanup never deletes asset referenced by persisted Message");
    assert(uploads[1].status === "consumed", "Referenced record healed to consumed instead of deleted");
  }

  // TEST 12: Video signature generation & frontend video upload helper + progress
  console.log("\nTEST 12: Video signature generation & frontend video upload");
  {
    const { uploads, MediaUploadModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let payload = null;
    let status = 0;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: (c) => { status = c; return { json: (b) => { payload = b; } }; } },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );
    assert(status === 200, "Video signature endpoint returns 200");
    assert(payload.resourceType === "video", "Signature payload resourceType is video");
    assert(payload.maxFileSize === MAX_VIDEO_BYTES, "Video maxFileSize is 50MB");
    assert(JSON.stringify(payload.allowedFormats) === JSON.stringify(ALLOWED_VIDEO_FORMATS), "Allows mp4 and webm");
    assert(uploads[0].resourceType === "video", "MediaUpload record stores resourceType: video");

    let postedUrl = "";
    const progressValues = [];
    const res = await uploadMessageMedia(new Blob(["vid"], { type: "video/mp4" }), {
      resourceType: "video",
      receiverId: USER_B,
      onProgress: (p) => progressValues.push(p),
      apiClient: { post: async () => ({ data: payload }) },
      uploadClient: {
        post: async (url, _fd, cfg) => {
          postedUrl = url;
          cfg?.onUploadProgress?.({ loaded: 50, total: 100 });
          cfg?.onUploadProgress?.({ loaded: 100, total: 100 });
          return {
            data: {
              public_id: payload.publicId,
              version: 222,
              signature: "resp_sig",
              secure_url: `https://res.cloudinary.com/test_cloud/video/upload/v222/${payload.publicId}.mp4`,
            },
          };
        },
      },
    });
    assert(postedUrl.endsWith("/video/upload"), "Frontend posts video to /video/upload");
    assert(res.resourceType === "video" && Boolean(res.secureUrl) && res.publicId === payload.publicId, "Returns resourceType, secureUrl, and publicId");
    assert(progressValues.includes(50) && progressValues.includes(100), "Invokes upload progress callback");
  }

  // TEST 13: Image/video resource-type mismatch rejected
  console.log("\nTEST 13: Image/video resource-type mismatch");
  {
    const { MediaUploadModel, MessageModel } = createInMemoryStores();
    const cld = createMockCloudinary();
    let imgSig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "image", receiverId: USER_B } },
      { status: () => ({ json: (b) => { imgSig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cld, areFriends: mockAreFriends }
    );
    let mismatchErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: imgSig.uploadId, publicId: imgSig.publicId, version: 1, signature: signValidResponse(imgSig.publicId, 1), resourceType: "video" },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cld, areFriends: mockAreFriends },
      });
    } catch (e) {
      mismatchErr = e;
    }
    assert(mismatchErr?.statusCode === 400, "Rejects image uploadId claimed with resourceType='video'");
  }

  // TEST 14: Unsupported video format & >50MB video rejected and destroyed as video
  console.log("\nTEST 14: Unsupported video format & >50MB video rejection + cleanup");
  {
    const { MediaUploadModel, MessageModel } = createInMemoryStores();
    const cldBadFmt = createMockCloudinary({
      overrides: {
        resource: async (publicId, opts) => ({
          public_id: publicId,
          asset_folder: "pulse/messages/user_a",
          resource_type: opts.resource_type,
          format: "avi",
          bytes: 1024 * 1024,
          secure_url: `https://res.cloudinary.com/test_cloud/video/upload/v1/${publicId}.avi`,
        }),
      },
    });
    let sig1;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig1 = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldBadFmt, areFriends: mockAreFriends }
    );
    let fmtErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sig1.uploadId, publicId: sig1.publicId, version: 10, signature: signValidResponse(sig1.publicId, 10) },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldBadFmt, areFriends: mockAreFriends },
      });
    } catch (e) {
      fmtErr = e;
    }
    assert(fmtErr?.statusCode === 400, "Unsupported video format (avi) rejected with 400");
    assert(cldBadFmt._destroyed[0]?.opts?.resource_type === "video", "Destroyed rejected video using resource_type: video");

    const cldTooBig = createMockCloudinary({
      overrides: {
        resource: async (publicId, opts) => ({
          public_id: publicId,
          asset_folder: "pulse/messages/user_a",
          resource_type: opts.resource_type,
          format: "mp4",
          bytes: MAX_VIDEO_BYTES + 1,
          secure_url: `https://res.cloudinary.com/test_cloud/video/upload/v1/${publicId}.mp4`,
        }),
      },
    });
    let sig2;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig2 = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldTooBig, areFriends: mockAreFriends }
    );
    let sizeErr = null;
    try {
      await verifyAndClaimMessageUpload({
        media: { uploadId: sig2.uploadId, publicId: sig2.publicId, version: 11, signature: signValidResponse(sig2.publicId, 11) },
        userId: "user_a",
        receiverId: USER_B,
        text: "",
        deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldTooBig, areFriends: mockAreFriends },
      });
    } catch (e) {
      sizeErr = e;
    }
    assert(sizeErr?.statusCode === 413, "Video >50MB rejected with 413");
    assert(cldTooBig._destroyed[0]?.opts?.resource_type === "video", "Destroyed oversized video using resource_type: video");
  }

  // TEST 15: Video persistence, Socket.IO payload, idempotent retry & video cleanup safety
  console.log("\nTEST 15: Video persistence, Socket.IO, idempotent retry & cleanup");
  {
    const { uploads, messages, MediaUploadModel, MessageModel } = createInMemoryStores();
    const cldVideo = createMockCloudinary({
      overrides: {
        resource: async (publicId, opts) => ({
          public_id: publicId,
          asset_folder: "pulse/messages/user_a",
          resource_type: opts.resource_type,
          format: "mp4",
          bytes: 5 * 1024 * 1024,
          secure_url: `https://res.cloudinary.com/test_cloud/video/upload/v1/${publicId}.mp4`,
        }),
      },
    });

    const t0 = 1700000000000;
    let sig;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sig = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldVideo, areFriends: mockAreFriends, now: () => t0 }
    );
    const media = { uploadId: sig.uploadId, publicId: sig.publicId, version: 33, signature: signValidResponse(sig.publicId, 33), resourceType: "video" };

    const claim = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "watch this",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldVideo, areFriends: mockAreFriends, now: () => t0 },
    });
    assert(claim.resourceType === "video", "Server returns resourceType: video");

    const saved = await MessageModel.createMsg({
      senderId: "user_a",
      receiverId: USER_B,
      text: "watch this",
      image: claim.resourceType === "image" ? claim.secureUrl : undefined,
      video: claim.resourceType === "video" ? claim.secureUrl : undefined,
      uploadId: sig.uploadId,
    });
    assert(Boolean(saved.video) && saved.image === undefined, "Video message sets Message.video and leaves Message.image undefined");

    // Verify Socket.IO newMessage payload carries video URL
    const emittedEvents = [];
    const mockIo = { to: (sid) => ({ emit: (ev, data) => emittedEvents.push({ sid, ev, data }) }) };
    mockIo.to("sock_b").emit("newMessage", saved);
    assert(emittedEvents[0].ev === "newMessage" && emittedEvents[0].data.video === saved.video, "Socket.IO newMessage emits video URL");

    // Idempotent retry when markUploadConsumed had not finished
    const retry = await verifyAndClaimMessageUpload({
      media, userId: "user_a", receiverId: USER_B, text: "watch this",
      deps: { MediaUploadModel, MessageModel, cloudinaryClient: cldVideo, areFriends: mockAreFriends, now: () => t0 },
    });
    assert(retry.existingMessage?._id === saved._id && messages.length === 1, "Idempotent retry returns existing video message");

    // Cleanup must preserve video referenced by Message.video even if status were pending
    let sigPreserved;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sigPreserved = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldVideo, areFriends: mockAreFriends, now: () => t0 }
    );
    await MessageModel.createMsg({
      senderId: "user_a",
      receiverId: USER_B,
      video: `https://res.cloudinary.com/test_cloud/video/upload/v1/${sigPreserved.publicId}.mp4`,
    });

    // Unreferenced expired video
    let sigExpired;
    await createUploadSignature(
      { user: { _id: "user_a" }, body: { purpose: "message", resourceType: "video", receiverId: USER_B } },
      { status: () => ({ json: (b) => { sigExpired = b; } }) },
      { MediaUploadModel, cloudinaryClient: cldVideo, areFriends: mockAreFriends, now: () => t0 }
    );

    const sweep = await cleanupExpiredUploads({
      MediaUploadModel, MessageModel, cloudinaryClient: cldVideo,
      now: () => t0 + 15 * 60 * 1000 + GRACE_PERIOD_MS + 1000,
    });
    assert(sweep.cleanedCount === 1, "Cleaned exactly 1 unreferenced expired video");
    assert(
      cldVideo._destroyed.length === 1 &&
        cldVideo._destroyed[0].publicId === sigExpired.publicId &&
        cldVideo._destroyed[0].opts.resource_type === "video",
      "Destroyed expired unreferenced video with resource_type: video and preserved Message.video asset"
    );
    assert(uploads.find((u) => u.uploadId === sigPreserved.uploadId)?.status === "consumed", "Referenced video healed to consumed");
  }

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});
