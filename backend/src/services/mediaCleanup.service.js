import cloudinary from "../lib/cloudinary.js";
import MediaUpload from "../models/mediaUpload.model.js";
import Message from "../models/message.model.js";
import { GRACE_PERIOD_MS, STALE_ATTACHING_MS } from "../controllers/media.controller.js";

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Recovers stale attaching locks and cleans up expired, unreferenced Cloudinary assets.
 * Never deletes an asset referenced by any persisted Message.
 */
export async function cleanupExpiredUploads(deps = {}) {
  const {
    MediaUploadModel = MediaUpload,
    MessageModel = Message,
    cloudinaryClient = cloudinary,
    now = () => Date.now(),
  } = deps;

  const currentMs = now();
  const expiryCutoff = new Date(currentMs - GRACE_PERIOD_MS);
  const staleAttachCutoff = new Date(currentMs - Math.max(STALE_ATTACHING_MS, GRACE_PERIOD_MS));

  // 1. Recover stale attaching records whose Message was persisted before a crash
  const staleAttaching = await MediaUploadModel.find({
    status: "attaching",
    attachingAt: { $lt: new Date(currentMs - STALE_ATTACHING_MS) },
  }).limit(50);

  for (const record of staleAttaching) {
    const existingMsg = await MessageModel.findOne({ uploadId: record.uploadId });
    if (existingMsg) {
      await MediaUploadModel.updateOne(
        { _id: record._id },
        {
          $set: {
            status: "consumed",
            messageId: existingMsg._id,
            consumedAt: record.consumedAt || new Date(currentMs),
            attachingAt: null,
          },
        }
      );
    } else if (new Date(record.expiresAt).getTime() > currentMs) {
      await MediaUploadModel.updateOne(
        { _id: record._id, status: "attaching" },
        { $set: { status: "pending", attachingAt: null } }
      );
    }
  }

  // 2. Clean up expired, unreferenced uploads past GRACE_PERIOD_MS
  const candidates = await MediaUploadModel.find({
    $or: [
      { status: "pending", expiresAt: { $lt: expiryCutoff } },
      { status: "attaching", attachingAt: { $lt: staleAttachCutoff }, expiresAt: { $lt: expiryCutoff } },
    ],
  }).limit(50);

  let cleanedCount = 0;

  for (const candidate of candidates) {
    const claimed = await MediaUploadModel.findOneAndUpdate(
      {
        _id: candidate._id,
        status: candidate.status,
        expiresAt: { $lt: expiryCutoff },
      },
      { $set: { status: "cleaning", attachingAt: null } },
      { new: true }
    );

    if (!claimed) continue;

    try {
      // Double-check no Message references this upload before deleting
      const referencedMsg = claimed.messageId
        ? await MessageModel.findById(claimed.messageId)
        : await MessageModel.findOne({
            $or: [
              { uploadId: claimed.uploadId },
              { image: { $regex: escapeRegex(claimed.publicId) } },
              { video: { $regex: escapeRegex(claimed.publicId) } },
            ],
          });

      if (referencedMsg) {
        await MediaUploadModel.updateOne(
          { _id: claimed._id },
          {
            $set: {
              status: "consumed",
              messageId: referencedMsg._id,
              consumedAt: claimed.consumedAt || new Date(currentMs),
            },
          }
        );
        continue;
      }

      await cloudinaryClient.uploader.destroy(claimed.publicId, {
        resource_type: claimed.resourceType || "image",
      });

      await MediaUploadModel.updateOne(
        { _id: claimed._id },
        { $set: { status: "cleaned" } }
      );
      cleanedCount++;
    } catch (error) {
      console.error(
        `[MediaCleanup] Failed to clean up ${claimed.publicId}:`,
        error.message
      );
      // Revert to pending so a future sweep can retry
      await MediaUploadModel.updateOne(
        { _id: claimed._id, status: "cleaning" },
        { $set: { status: "pending" } }
      );
    }
  }

  return { cleanedCount };
}

export function startMediaCleanupScheduler(intervalMs = 15 * 60 * 1000) {
  const timer = setInterval(() => {
    cleanupExpiredUploads().catch((err) => {
      console.error("[MediaCleanup] Sweep error:", err.message);
    });
  }, intervalMs);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
  return timer;
}
