import { create } from "zustand";
import { axiosInstance } from "../lib/axios.js";
import toast from "react-hot-toast";
import { io } from "socket.io-client";
import { useChatStore } from "./useChatStore.js";
import { useAiStore } from "./useAiStore.js";
import { useFriendStore } from "./useFriendStore.js";

const BASE_URL = import.meta.env?.MODE === "development" ? "http://localhost:5001" : "/";

export const useAuthStore = create((set, get) => ({
  authUser: null,
  isUpdatingProfile: false,
  isCheckingAuth: true,
  onlineUsers: [],
  socket: null,
  getToken: null,

  setGetToken: (fn) => set({ getToken: fn }),

  syncAuthUser: async () => {
    set({ isCheckingAuth: true });
    try {
      const res = await axiosInstance.get("/auth/check");
      set({ authUser: res.data });
      await get().connectSocket();
    } catch (error) {
      console.error("Failed to sync authenticated user profile:", error);
      set({ authUser: null });
    } finally {
      set({ isCheckingAuth: false });
    }
  },

  clearAuth: () => {
    get().disconnectSocket();
    useChatStore.getState().clearTypingState();
    set({ authUser: null, onlineUsers: [], isCheckingAuth: false });

    // Clean up private conversation and friendship stores to prevent data leakage across account switches
    useChatStore.setState({
      messages: [],
      users: [],
      selectedUser: null,
      unreadCounts: {},
      processedMessageIds: new Set(),
      typingUsers: {},
    });
    useFriendStore.getState().clearFriendState();
    useAiStore.setState({
      aiMessages: [],
    });
  },

  updateProfile: async (data) => {
    set({ isUpdatingProfile: true });
    try {
      const res = await axiosInstance.put("/auth/update-profile", data);
      set({ authUser: res.data });
      toast.success("Profile updated!");
    } catch (error) {
      toast.error(error.response?.data?.message || "Update failed");
    } finally {
      set({ isUpdatingProfile: false });
    }
  },

  connectSocket: async () => {
    const { authUser, socket: existingSocket, getToken } = get();
    if (!authUser) return;
    if (existingSocket?.connected) return;

    if (existingSocket) {
      existingSocket.disconnect();
    }

    let token = null;
    if (getToken) {
      try {
        token = await getToken();
      } catch (err) {
        console.error("Error retrieving Clerk token for socket connection:", err);
      }
    }

    const socket = io(BASE_URL, {
      auth: { token },
      withCredentials: true,
    });

    socket.connect();
    set({ socket });

    socket.on("getOnlineUsers", (userIds) => {
      if (get().socket === socket) {
        set({ onlineUsers: userIds });
      }
    });

    socket.on("disconnect", () => {
      if (get().socket === socket) {
        useChatStore.getState().clearTypingState();
      }
    });
  },

  disconnectSocket: () => {
    useChatStore.getState().clearTypingState();
    if (get().socket?.connected) get().socket.disconnect();
    set({ socket: null });
  },
}));
