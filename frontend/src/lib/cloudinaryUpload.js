import axios from "axios";
import { axiosInstance } from "./axios.js";

/**
 * Uploads an image or video file directly from the browser to Cloudinary using a
 * short-lived server-generated signature in Dynamic Folder Mode (`asset_folder`).
 *
 * Returns verified upload metadata to be sent to `/api/messages/send/:id`.
 */
export async function uploadMessageMedia(
  file,
  { resourceType = "image", receiverId, onProgress, apiClient = axiosInstance, uploadClient = axios } = {}
) {
  const sigRes = await apiClient.post("/media/signature", {
    purpose: "message",
    resourceType,
    ...(receiverId ? { receiverId } : {}),
  });

  const {
    uploadId,
    signature,
    timestamp,
    apiKey,
    cloudName,
    assetFolder,
    publicId,
    allowedFormats,
  } = sigRes.data;

  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", apiKey);
  formData.append("timestamp", String(timestamp));
  formData.append("signature", signature);
  formData.append("asset_folder", assetFolder);
  formData.append("public_id", publicId);
  formData.append("allowed_formats", allowedFormats.join(","));
  formData.append("overwrite", "false");

  const uploadUrl = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
  const uploadRes = await uploadClient.post(uploadUrl, formData, {
    onUploadProgress: (progressEvent) => {
      if (typeof onProgress === "function" && progressEvent?.total) {
        const percent = Math.min(
          100,
          Math.round((progressEvent.loaded * 100) / progressEvent.total)
        );
        onProgress(percent);
      }
    },
  });
  const data = uploadRes.data;

  if (!data || data.public_id !== publicId) {
    throw new Error("Cloudinary returned unexpected public_id");
  }

  return {
    uploadId,
    publicId: data.public_id,
    version: data.version,
    signature: data.signature,
    resourceType,
    secureUrl: data.secure_url,
  };
}

/**
 * Backward-compatible helper for image uploads.
 */
export async function uploadMessageImage(file, deps = {}) {
  return uploadMessageMedia(file, { ...deps, resourceType: "image" });
}
