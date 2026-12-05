import { create } from "zustand";
import toast from "react-hot-toast";
import { axiosInstance } from "../lib/axios.js";

export const TUESDAY_USER = {
  _id: "tuesday-ai-companion",
  fullName: "Tuesday",
  isAi: true,
};

export const useAiStore = create((set, get) => ({
  aiMessages: [],
  isAiLoading: false,
  isAiHistoryLoading: false,
  isConfigured: true,

  fetchAiHistory: async () => {
    set({ isAiHistoryLoading: true });
    try {
      const res = await axiosInstance.get("/ai/history");
      set({ aiMessages: res.data || [] });
    } catch (error) {
      console.error("Error fetching Tuesday AI history:", error);
    } finally {
      set({ isAiHistoryLoading: false });
    }
  },

  checkAiStatus: async () => {
    try {
      const res = await axiosInstance.get("/ai/status");
      set({ isConfigured: res.data.isConfigured });
    } catch (error) {
      console.error("Error checking AI status:", error);
    }
  },

  sendAiMessage: async (text) => {
    const { aiMessages } = get();
    if (!text || !text.trim()) return;

    // Optimistically render user message in UI
    const tempUserMsg = {
      _id: `temp-${Date.now()}`,
      role: "user",
      content: text.trim(),
      createdAt: new Date().toISOString(),
    };

    set({
      aiMessages: [...aiMessages, tempUserMsg],
      isAiLoading: true,
    });

    try {
      const res = await axiosInstance.post("/ai/chat", {
        message: text.trim(),
      });
      const { userMessage, assistantMessage } = res.data;

      // Replace optimistic user message with server-persisted messages
      const filtered = get().aiMessages.filter((m) => m._id !== tempUserMsg._id);
      set({
        aiMessages: [...filtered, userMessage, assistantMessage],
      });
      return assistantMessage;
    } catch (error) {
      // Revert optimistic message so draft preservation works cleanly in composer
      const reverted = get().aiMessages.filter((m) => m._id !== tempUserMsg._id);
      set({ aiMessages: reverted });

      const errorMsg =
        error.response?.data?.message ||
        "Failed to get a response from Tuesday.";
      toast.error(errorMsg);
      throw error;
    } finally {
      set({ isAiLoading: false });
    }
  },

  clearAiHistory: async () => {
    try {
      await axiosInstance.delete("/ai/history");
      set({ aiMessages: [] });
      toast.success("Conversation cleared.");
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to clear conversation");
    }
  },
}));
