import React, { useEffect, useRef, useState } from "react";
import { useChatStore } from "../store/useChatStore.js";
import { useAiStore } from "../store/useAiStore.js";
import { useAuthStore } from "../store/useAuthStore.js";
import { useFriendStore } from "../store/useFriendStore.js";
import { uploadMessageMedia } from "../lib/cloudinaryUpload.js";
import { createTypingController } from "../lib/typingController.js";
import { Check, Clock, Image, Loader2, Lock, Send, UserPlus, X } from "lucide-react";
import toast from "react-hot-toast";

const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
const SUPPORTED_VIDEO_TYPES = ["video/mp4", "video/webm"];

const MessageInput = () => {
  const [text, setText] = useState("");
  const [mediaPreview, setMediaPreview] = useState(null);
  const [mediaType, setMediaType] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadedMedia, setUploadedMedia] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [isSending, setIsSending] = useState(false);
  const fileInputRef = useRef(null);
  const { sendMessage, selectedUser } = useChatStore();
  const { sendAiMessage, isAiLoading } = useAiStore();
  const {
    friends,
    incomingRequests,
    outgoingRequests,
    sendFriendRequest,
    respondToFriendRequest,
    cancelFriendRequest,
    actionLoading,
  } = useFriendStore();

  const isAi = selectedUser?.isAi;
  const isFriend =
    !isAi && Boolean(selectedUser?._id && friends.some((f) => f._id === selectedUser._id));
  const incomingReq = !isAi
    ? incomingRequests.find((r) => r.user?._id === selectedUser?._id)
    : null;
  const outgoingReq = !isAi
    ? outgoingRequests.find((r) => r.user?._id === selectedUser?._id)
    : null;
  const typingControllerRef = useRef(null);

  if (!typingControllerRef.current) {
    typingControllerRef.current = createTypingController({
      emitStart: (receiverId) => {
        const socket = useAuthStore.getState().socket;
        if (socket?.connected) {
          socket.emit("typing:start", { receiverId });
        }
      },
      emitStop: (receiverId) => {
        const socket = useAuthStore.getState().socket;
        if (socket?.connected) {
          socket.emit("typing:stop", { receiverId });
        }
      },
    });
  }

  useEffect(() => {
    typingControllerRef.current?.setConversation({
      receiverId: isFriend ? selectedUser?._id || null : null,
      isAi: Boolean(isAi || !isFriend),
    });
  }, [selectedUser?._id, isAi, isFriend]);

  useEffect(() => {
    return () => {
      typingControllerRef.current?.destroy();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (mediaPreview && mediaPreview.startsWith("blob:")) {
        URL.revokeObjectURL(mediaPreview);
      }
    };
  }, [mediaPreview]);

  const handleMediaChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const isImage = file.type.startsWith("image/");
    const isSupportedVideo = SUPPORTED_VIDEO_TYPES.includes(file.type);

    if (!isImage && !isSupportedVideo) {
      if (file.type.startsWith("video/")) {
        toast.error("Only MP4 and WebM videos are supported");
      } else {
        toast.error("Please select an image or MP4/WebM video file");
      }
      return;
    }

    if (isImage && file.size > MAX_IMAGE_SIZE_BYTES) {
      toast.error("Image size must be less than 10MB");
      return;
    }

    if (isSupportedVideo && file.size > MAX_VIDEO_SIZE_BYTES) {
      toast.error("Video size must be less than 50MB");
      return;
    }

    if (mediaPreview && mediaPreview.startsWith("blob:")) {
      URL.revokeObjectURL(mediaPreview);
    }

    setSelectedFile(file);
    setMediaType(isSupportedVideo ? "video" : "image");
    setUploadedMedia(null);
    setUploadProgress(null);
    setMediaPreview(URL.createObjectURL(file));
  };

  const removeMedia = () => {
    if (mediaPreview && mediaPreview.startsWith("blob:")) {
      URL.revokeObjectURL(mediaPreview);
    }
    setMediaPreview(null);
    setMediaType(null);
    setSelectedFile(null);
    setUploadedMedia(null);
    setUploadProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSendMessage = async (e) => {
    e?.preventDefault();
    if (!text.trim() && !selectedFile && !uploadedMedia) return;
    if (isSending) return;

    try {
      setIsSending(true);
      if (isAi) {
        await sendAiMessage(text.trim());
      } else {
        if (!isFriend) {
          toast.error("You can only send messages to accepted friends.");
          return;
        }
        typingControllerRef.current?.stop();
        let mediaPayload =
          uploadedMedia && uploadedMedia.receiverId === selectedUser._id
            ? {
                uploadId: uploadedMedia.uploadId,
                publicId: uploadedMedia.publicId,
                version: uploadedMedia.version,
                signature: uploadedMedia.signature,
                resourceType: uploadedMedia.resourceType,
              }
            : null;
        if (selectedFile && !mediaPayload) {
          const targetResourceType = mediaType || "image";
          if (targetResourceType === "video") {
            setUploadProgress(0);
          }
          const uploaded = await uploadMessageMedia(selectedFile, {
            resourceType: targetResourceType,
            receiverId: selectedUser._id,
            onProgress:
              targetResourceType === "video"
                ? (pct) => setUploadProgress(pct)
                : undefined,
          });
          mediaPayload = {
            uploadId: uploaded.uploadId,
            publicId: uploaded.publicId,
            version: uploaded.version,
            signature: uploaded.signature,
            resourceType: uploaded.resourceType,
          };
          setUploadedMedia({ ...mediaPayload, receiverId: selectedUser._id });
          setUploadProgress(null);
        }

        await sendMessage({
          text: text.trim(),
          ...(mediaPayload ? { media: mediaPayload } : {}),
        });
      }

      // Clear form only on successful delivery
      setText("");
      if (mediaPreview && mediaPreview.startsWith("blob:")) {
        URL.revokeObjectURL(mediaPreview);
      }
      setMediaPreview(null);
      setMediaType(null);
      setSelectedFile(null);
      setUploadedMedia(null);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (error) {
      setUploadProgress(null);
      const errMsg = error?.response?.data?.message || error?.message;
      if (errMsg && !error?.response) {
        toast.error(errMsg);
      }
      console.error("Failed to send message; preserving draft for retry:", error);
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const isActionBusy = Boolean(
    selectedUser?._id &&
      (actionLoading[`send:${selectedUser._id}`] ||
        actionLoading[`cancel:${selectedUser._id}`] ||
        (incomingReq && actionLoading[`respond:${incomingReq.requestId || incomingReq._id}`]))
  );

  if (!isAi && selectedUser && !isFriend) {
    return (
      <div className="p-3.5 w-full border-t border-zinc-800/80 bg-zinc-950/70 backdrop-blur-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-zinc-900/80 border border-zinc-800 text-xs">
          <div className="flex items-center gap-2.5 text-zinc-400">
            <Lock className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>
              You must be friends with{" "}
              <span className="text-zinc-200 font-medium">{selectedUser.fullName}</span> to send
              new messages or media.
            </span>
          </div>

          <div className="shrink-0 flex items-center gap-2">
            {incomingReq ? (
              <button
                type="button"
                disabled={isActionBusy}
                onClick={() =>
                  respondToFriendRequest(incomingReq.requestId || incomingReq._id, "accept")
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isActionBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>Accept Request</span>
              </button>
            ) : outgoingReq ? (
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-300 font-medium">
                  <Clock className="w-3.5 h-3.5" />
                  <span>Request Sent</span>
                </span>
                <button
                  type="button"
                  disabled={isActionBusy}
                  onClick={() => cancelFriendRequest(selectedUser._id)}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-medium transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isActionBusy}
                onClick={() => sendFriendRequest(selectedUser._id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isActionBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UserPlus className="w-3.5 h-3.5" />
                )}
                <span>Add Friend</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-3 w-full border-t border-zinc-800/80 bg-zinc-950/60 backdrop-blur-md">
      {/* Media preview */}
      {mediaPreview && (
        <div className="mb-3 flex items-center gap-3">
          <div className="relative">
            {mediaType === "video" ? (
              <video
                src={mediaPreview}
                controls
                muted
                playsInline
                className="w-28 h-20 object-cover rounded-xl border border-zinc-700 shadow-md bg-black"
              />
            ) : (
              <img
                src={mediaPreview}
                alt="Preview"
                className="w-16 h-16 object-cover rounded-xl border border-zinc-700 shadow-md"
              />
            )}
            <button
              onClick={removeMedia}
              disabled={isSending}
              className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center justify-center border border-zinc-600 transition-colors disabled:opacity-50"
              type="button"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          {uploadProgress !== null && (
            <div className="flex-1 max-w-xs space-y-1">
              <div className="flex justify-between text-[11px] text-zinc-400 font-mono">
                <span>Uploading video...</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-500 transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Input bar */}
      <form onSubmit={handleSendMessage} className="flex items-center gap-2">
        <div className="flex-1 flex gap-2">
          <input
            type="text"
            className="w-full bg-zinc-900/90 border border-zinc-800 text-zinc-100 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-indigo-500 placeholder-zinc-500 transition-colors"
            placeholder={isAi ? "Message Tuesday..." : "Type a message..."}
            value={text}
            onChange={(e) => {
              const nextValue = e.target.value;
              setText(nextValue);
              typingControllerRef.current?.onTextChange(nextValue);
            }}
            onKeyDown={handleKeyDown}
          />

          {!isAi && (
            <>
              <input
                type="file"
                accept="image/*,video/mp4,video/webm"
                className="hidden"
                ref={fileInputRef}
                onChange={handleMediaChange}
              />

              <button
                type="button"
                className={`p-2.5 rounded-xl border border-zinc-800 transition-colors ${
                  mediaPreview
                    ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/30"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/80"
                }`}
                onClick={() => fileInputRef.current?.click()}
                title="Attach image or video"
              >
                <Image className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        <button
          type="submit"
          className="p-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl shadow-md shadow-indigo-600/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          disabled={(!text.trim() && !mediaPreview) || isSending || (isAi && isAiLoading)}
          title="Send message"
        >
          {isSending || (isAi && isAiLoading) ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <Send className="w-5 h-5" />
          )}
        </button>
      </form>
    </div>
  );
};

export default MessageInput;
