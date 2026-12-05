import crypto from "crypto";
import cloudinary from "../lib/cloudinary.js";
import MediaUpload from "../models/mediaUpload.model.js";
import Message from "../models/message.model.js";
import Friendship from "../models/friendship.model.js";
import { areUsersFriends, isValidObjectId } from "../lib/friendship.js";

export const ALLOWED_IMAGE_FORMATS = ["jpg", "jpeg", "png", "webp", "gif"];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB Pulse application policy
export const ALLOWED_VIDEO_FORMATS = ["mp4", "webm"];
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB Pulse application policy
export const SIGNATURE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const STALE_ATTACHING_MS = 30 * 1000; // 30 seconds
export const GRACE_PERIOD_MS = 30 * 60 * 1000; // 30 minutes

export const MEDIA_POLICIES = {
  image: {
    allowedFormats: ALLOWED_IMAGE_FORMATS,
    maxBytes: MAX_IMAGE_BYTES,
    limitLabel: "10MB",
  },
  video: {
    allowedFormats: ALLOWED_VIDEO_FORMATS,
    maxBytes: MAX_VIDEO_BYTES,
    limitLabel: "50MB",
  },
};

/**
 * Generates a short-lived, restricted Cloudinary upload signature for message images
 * or videos using Dynamic Folder Mode (`asset_folder`).
 */
export const createUploadSignature = async (req, res, deps = {}) => {
  const {
    MediaUploadModel = MediaUpload,
    FriendshipModel = Friendship,
    areFriends = (userA, userB) => areUsersFriends(userA, userB, { FriendshipModel }),
    cloudinaryClient = cloudinary,
    now = () => Date.now(),
  } = deps;

  try {
    const { purpose, resourceType, receiverId } = req.body || {};
    const policy = MEDIA_POLICIES[resourceType];

    if (purpose !== "message" || !policy) {
      return res.status(400).json({
        message: "Only purpose='message' and resourceType='image' or 'video' are supported.",
      });
    }

    const userId = req.user._id;
    if (!receiverId || !isValidObjectId(receiverId)) {
      return res.status(400).json({
        message: "A valid receiverId is required for message media uploads.",
      });
    }

    if (receiverId.toString() === userId.toString()) {
      return res.status(400).json({
        message: "Cannot upload message media addressed to yourself.",
      });
    }

    const friends = await areFriends(userId, receiverId);
    if (!friends) {
      return res.status(403).json({
        message: "Forbidden: accepted friendship is required to upload message media.",
      });
    }

    const uploadId = crypto.randomUUID();
    const assetFolder = `pulse/messages/${userId.toString()}`;
    const publicId = `msg_${uploadId}`;
    const currentMs = now();
    const timestamp = Math.round(currentMs / 1000);
    const expiresAt = new Date(currentMs + SIGNATURE_TTL_MS);

    await MediaUploadModel.create({
      uploadId,
      userId,
      receiverId,
      purpose: "message",
      resourceType,
      assetFolder,
      publicId,
      status: "pending",
      expiresAt,
    });

    const paramsToSign = {
      timestamp,
      asset_folder: assetFolder,
      public_id: publicId,
      allowed_formats: policy.allowedFormats.join(","),
      overwrite: false,
    };

    const signature = cloudinaryClient.utils.api_sign_request(
      paramsToSign,
      process.env.CLOUDINARY_API_SECRET
    );

    return res.status(200).json({
      uploadId,
      receiverId: receiverId.toString(),
      signature,
      timestamp,
      apiKey: process.env.CLOUDINARY_API_KEY,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      assetFolder,
      publicId,
      resourceType,
      allowedFormats: policy.allowedFormats,
      maxFileSize: policy.maxBytes,
    });
  } catch (error) {
    console.error("Error in createUploadSignature controller:", error.message);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Verifies Cloudinary upload metadata, enforces ownership/lifecycle/size/format,
 * and atomically claims the MediaUpload record for message attachment.
 *
 * Returns either:
 * - { existingMessage } if already persisted for this uploadId (idempotent retry)
 * - { secureUrl, uploadRecord } if claimed and verified
 * - throws an Error with `.statusCode` on validation/auth/conflict/expiry failure
 */
export async function verifyAndClaimMessageUpload({
  media,
  userId,
  receiverId,
  text,
  deps = {},
}) {
  const {
    MediaUploadModel = MediaUpload,
    MessageModel = Message,
    FriendshipModel = Friendship,
    areFriends = (userA, userB) => areUsersFriends(userA, userB, { FriendshipModel }),
    cloudinaryClient = cloudinary,
    now = () => Date.now(),
  } = deps;

  const { uploadId, publicId, version, signature } = media || {};

  if (!uploadId || !publicId || version === undefined || version === null || !signature) {
    const err = new Error("Incomplete media upload metadata");
    err.statusCode = 400;
    throw err;
  }

  const record = await MediaUploadModel.findOne({ uploadId });
  if (!record) {
    const err = new Error("Upload record not found");
    err.statusCode = 404;
    throw err;
  }

  if (record.userId.toString() !== userId.toString()) {
    const err = new Error("Forbidden: upload belongs to another user");
    err.statusCode = 403;
    throw err;
  }

  const serverResourceType = record.resourceType;
  const policy = MEDIA_POLICIES[serverResourceType];

  if (record.purpose !== "message" || !policy) {
    const err = new Error("Upload purpose or resource type mismatch");
    err.statusCode = 400;
    throw err;
  }

  if (media.resourceType !== undefined && media.resourceType !== serverResourceType) {
    const err = new Error("Upload resource type mismatch");
    err.statusCode = 400;
    throw err;
  }

  if (publicId !== record.publicId) {
    const err = new Error("Public ID does not match upload record");
    err.statusCode = 400;
    throw err;
  }

  if (!receiverId || !isValidObjectId(receiverId)) {
    const err = new Error("A valid recipient ID is required to attach media");
    err.statusCode = 400;
    throw err;
  }

  if (!record.receiverId || record.receiverId.toString() !== receiverId.toString()) {
    const err = new Error("Forbidden: upload is bound to a different recipient");
    err.statusCode = 403;
    throw err;
  }

  const friends = await areFriends(userId, receiverId);
  if (!friends) {
    const err = new Error("Forbidden: accepted friendship is required to attach message media");
    err.statusCode = 403;
    throw err;
  }

  // Idempotent check for already-persisted message (including crash-recovery / consume-failure retry)
  const existingMsg = await MessageModel.findOne({ uploadId });
  if (existingMsg) {
    if (
      existingMsg.receiverId.toString() === receiverId.toString() &&
      (existingMsg.text || "") === (text || "")
    ) {
      if (record.status !== "consumed" || !record.messageId) {
        try {
          await MediaUploadModel.updateOne(
            { _id: record._id },
            {
              $set: {
                status: "consumed",
                messageId: existingMsg._id,
                consumedAt: record.consumedAt || new Date(now()),
                attachingAt: null,
              },
            }
          );
        } catch (healErr) {
          console.error("Failed to heal MediaUpload consumed state:", healErr.message);
        }
      }
      return { existingMessage: existingMsg };
    }

    const err = new Error("Upload has already been consumed");
    err.statusCode = 409;
    throw err;
  }

  if (record.status === "consumed" || record.status === "cleaning" || record.status === "cleaned") {
    const err = new Error("Upload has already been consumed or cleaned");
    err.statusCode = 409;
    throw err;
  }

  const currentMs = now();
  const currentDate = new Date(currentMs);

  // Recover stale attaching lock if server crashed before Message.save()
  if (record.status === "attaching") {
    const attachingAge = record.attachingAt ? currentMs - new Date(record.attachingAt).getTime() : Infinity;
    if (attachingAge < STALE_ATTACHING_MS) {
      const err = new Error("Upload is currently being processed");
      err.statusCode = 409;
      throw err;
    }

    // Stale lock recovery: revert to pending if still within expiry + grace window
    if (new Date(record.expiresAt).getTime() + GRACE_PERIOD_MS <= currentMs) {
      const err = new Error("Upload has expired");
      err.statusCode = 410;
      throw err;
    }

    await MediaUploadModel.updateOne(
      { _id: record._id, status: "attaching" },
      { $set: { status: "pending", attachingAt: null } }
    );
  }

  if (new Date(record.expiresAt).getTime() <= currentMs) {
    const err = new Error("Upload signature has expired");
    err.statusCode = 410;
    throw err;
  }

  // Verify Cloudinary upload response signature using server-recorded publicId
  const isValidSignature = cloudinaryClient.utils.verify_api_response_signature(
    record.publicId,
    version,
    signature
  );
  if (!isValidSignature) {
    const err = new Error("Invalid Cloudinary response signature");
    err.statusCode = 400;
    throw err;
  }

  // Atomically claim the upload record
  const claimed = await MediaUploadModel.findOneAndUpdate(
    {
      _id: record._id,
      userId,
      status: "pending",
      expiresAt: { $gt: currentDate },
    },
    {
      $set: { status: "attaching", attachingAt: currentDate },
    },
    { new: true }
  );

  if (!claimed) {
    // Re-check if a concurrent request already persisted the message
    const concurrentMsg = await MessageModel.findOne({ uploadId });
    if (
      concurrentMsg &&
      concurrentMsg.receiverId.toString() === receiverId.toString() &&
      (concurrentMsg.text || "") === (text || "")
    ) {
      return { existingMessage: concurrentMsg };
    }
    const err = new Error("Upload is no longer available for attachment");
    err.statusCode = 409;
    throw err;
  }

  // Authoritative verification via Cloudinary Admin API using server-recorded resourceType
  let asset;
  try {
    asset = await cloudinaryClient.api.resource(record.publicId, {
      resource_type: serverResourceType,
    });
  } catch (apiErr) {
    await releaseUploadLock(record._id, { MediaUploadModel, MessageModel });
    const err = new Error("Uploaded asset could not be verified on Cloudinary");
    err.statusCode = 400;
    throw err;
  }

  const format = (asset.format || "").toLowerCase();
  const isValidAsset =
    asset &&
    asset.public_id === record.publicId &&
    asset.asset_folder === record.assetFolder &&
    asset.resource_type === serverResourceType &&
    policy.allowedFormats.includes(format) &&
    typeof asset.bytes === "number" &&
    asset.bytes > 0 &&
    asset.bytes <= policy.maxBytes &&
    typeof asset.secure_url === "string" &&
    asset.secure_url.startsWith("https://");

  if (!isValidAsset) {
    // Clean up oversized or invalid asset immediately using server resourceType
    try {
      await cloudinaryClient.uploader.destroy(record.publicId, {
        resource_type: serverResourceType,
      });
      await MediaUploadModel.updateOne(
        { _id: record._id },
        { $set: { status: "cleaned", attachingAt: null } }
      );
    } catch (destroyErr) {
      await releaseUploadLock(record._id, { MediaUploadModel, MessageModel });
    }

    const err = new Error(
      asset && asset.bytes > policy.maxBytes
        ? `Uploaded ${serverResourceType} exceeds ${policy.limitLabel} limit`
        : "Uploaded asset failed format, folder, or integrity verification"
    );
    err.statusCode = asset && asset.bytes > policy.maxBytes ? 413 : 400;
    throw err;
  }

  return {
    secureUrl: asset.secure_url,
    resourceType: serverResourceType,
    uploadRecord: claimed,
  };
}

export async function markUploadConsumed(recordId, messageId, deps = {}) {
  const { MediaUploadModel = MediaUpload, now = () => Date.now() } = deps;
  await MediaUploadModel.updateOne(
    { _id: recordId },
    {
      $set: {
        status: "consumed",
        messageId,
        consumedAt: new Date(now()),
        attachingAt: null,
      },
    }
  );
}

export async function releaseUploadLock(recordId, deps = {}) {
  const { MediaUploadModel = MediaUpload, MessageModel = Message } = deps;
  const record = await MediaUploadModel.findById(recordId);
  if (!record || record.status !== "attaching") return;

  // Never revert to pending if a Message was already persisted
  const existingMsg = await MessageModel.findOne({ uploadId: record.uploadId });
  if (existingMsg) {
    await MediaUploadModel.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "consumed",
          messageId: existingMsg._id,
          consumedAt: record.consumedAt || new Date(),
          attachingAt: null,
        },
      }
    );
    return;
  }

  await MediaUploadModel.updateOne(
    { _id: record._id, status: "attaching" },
    { $set: { status: "pending", attachingAt: null } }
  );
}
