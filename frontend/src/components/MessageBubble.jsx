import React, { useEffect, useRef } from "react";
import { formatMessageTime } from "../lib/utils.js";
import { getReceiptStatus } from "../lib/receiptStatus.js";
import { Check, CheckCheck, Sparkles } from "lucide-react";

const RECEIPT_META = {
  sent: {
    label: "Sent",
    Icon: Check,
    className: "text-zinc-500",
  },
  delivered: {
    label: "Delivered",
    Icon: CheckCheck,
    className: "text-zinc-400",
  },
  seen: {
    label: "Seen",
    Icon: CheckCheck,
    className: "text-sky-400",
  },
};

const MessageBubble = ({ message, isOwn, selectedUser, onRegisterVisibility }) => {
  const bubbleRef = useRef(null);
  const textContent = message.content || message.text || "";
  const receiptStatus = getReceiptStatus(message, {
    isOwn,
    isAi: Boolean(selectedUser?.isAi),
    selectedUser,
  });
  const receiptMeta = receiptStatus ? RECEIPT_META[receiptStatus] : null;

  useEffect(() => {
    const el = bubbleRef.current;
    const messageId = message?._id;
    if (!onRegisterVisibility || !messageId || !el) return;

    onRegisterVisibility(messageId, el);
    return () => {
      onRegisterVisibility(messageId, null);
    };
  }, [message?._id, onRegisterVisibility]);

  return (
    <div
      ref={bubbleRef}
      className={`flex items-end gap-2.5 mb-3 ${
        isOwn ? "justify-end" : "justify-start"
      }`}
    >
      {/* Received avatar */}
      {!isOwn && (
        <div className="shrink-0 mb-1">
          {selectedUser.isAi ? (
            <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-violet-600 via-indigo-600 to-fuchsia-500 flex items-center justify-center shadow-sm">
              <Sparkles className="w-3.5 h-3.5 text-white" />
            </div>
          ) : selectedUser.profilePic ? (
            <img
              src={selectedUser.profilePic}
              alt={selectedUser.fullName}
              className="w-7 h-7 rounded-full object-cover border border-zinc-800"
            />
          ) : (
            <div className="w-7 h-7 rounded-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/20 flex items-center justify-center font-bold text-xs">
              {selectedUser.fullName?.charAt(0)?.toUpperCase() || "U"}
            </div>
          )}
        </div>
      )}

      {/* Bubble Container */}
      <div
        className={`max-w-[80%] sm:max-w-[70%] md:max-w-[60%] flex flex-col ${
          isOwn ? "items-end" : "items-start"
        }`}
      >
        <div
          className={`px-4 py-2.5 rounded-2xl text-sm leading-relaxed break-words shadow-sm ${
            isOwn
              ? "bg-indigo-600 text-white rounded-br-xs"
              : selectedUser.isAi
              ? "bg-zinc-800/95 text-zinc-100 rounded-bl-xs border border-violet-500/30 shadow-violet-950/10"
              : "bg-zinc-800/90 text-zinc-100 rounded-bl-xs border border-zinc-700/40"
          }`}
        >
          {message.image && (
            <div className="mb-2 overflow-hidden rounded-xl">
              <img
                src={message.image}
                alt="Attachment"
                className="max-h-60 w-full object-cover rounded-xl cursor-pointer hover:opacity-95 transition-opacity"
                onClick={() => window.open(message.image, "_blank")}
              />
            </div>
          )}
          {message.video && (
            <div className="mb-2 overflow-hidden rounded-xl">
              <video
                src={message.video}
                controls
                playsInline
                preload="metadata"
                className="max-h-72 w-full rounded-xl bg-black"
              />
            </div>
          )}
          {textContent && <p className="whitespace-pre-wrap">{textContent}</p>}
        </div>

        {/* Timestamp & Receipt Status */}
        <div className="flex items-center gap-1 mt-1 px-1">
          <span className="text-[10px] text-zinc-500 font-mono">
            {formatMessageTime(message.createdAt)}
          </span>
          {receiptMeta && (
            <span
              title={receiptMeta.label}
              aria-label={receiptMeta.label}
              data-receipt-status={receiptStatus}
              className={`inline-flex items-center ${receiptMeta.className}`}
            >
              <receiptMeta.Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export default MessageBubble;
