import { create } from "zustand";
import toast from "react-hot-toast";
import { axiosInstance } from "../lib/axios.js";
import { useAuthStore } from "./useAuthStore.js";
import { useChatStore } from "./useChatStore.js";

function sortFriendsByName(list = []) {
  return [...list].sort((a, b) =>
    (a.fullName || "").localeCompare(b.fullName || "")
  );
}

function dedupeById(list = []) {
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const id = item?._id || item?.requestId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(item);
  }
  return result;
}

function updateDiscoverRelationship(discoverResults, targetUserId, patch) {
  if (!targetUserId || !Array.isArray(discoverResults) || discoverResults.length === 0) {
    return discoverResults;
  }
  let changed = false;
  const next = discoverResults.map((user) => {
    if (user._id === targetUserId) {
      changed = true;
      return { ...user, ...patch };
    }
    return user;
  });
  return changed ? next : discoverResults;
}

export const useFriendStore = create((set, get) => ({
  friends: [],
  incomingRequests: [],
  outgoingRequests: [],
  discoverResults: [],
  isLoading: false,
  isFriendsLoading: false,
  isRequestsLoading: false,
  isDiscoverLoading: false,
  actionLoading: {},
  error: null,

  getFriends: async () => {
    set({ isFriendsLoading: true, isLoading: true, error: null });
    try {
      const res = await axiosInstance.get("/friends");
      const unique = dedupeById(res.data || []);
      set({ friends: sortFriendsByName(unique) });
    } catch (error) {
      const message = error.response?.data?.message || "Failed to load friends";
      set({ error: message });
      toast.error(message);
    } finally {
      set((state) => ({
        isFriendsLoading: false,
        isLoading: state.isRequestsLoading,
      }));
    }
  },

  getFriendRequests: async () => {
    set({ isRequestsLoading: true, isLoading: true, error: null });
    try {
      const res = await axiosInstance.get("/friends/requests");
      const incoming = dedupeById(res.data?.incoming || []);
      const outgoing = dedupeById(res.data?.outgoing || []);
      set({ incomingRequests: incoming, outgoingRequests: outgoing });
    } catch (error) {
      const message = error.response?.data?.message || "Failed to load friend requests";
      set({ error: message });
      toast.error(message);
    } finally {
      set((state) => ({
        isRequestsLoading: false,
        isLoading: state.isFriendsLoading,
      }));
    }
  },

  discoverUsers: async (query = "") => {
    set({ isDiscoverLoading: true, error: null });
    try {
      const trimmed = typeof query === "string" ? query.trim() : "";
      const res = await axiosInstance.get("/friends/discover", {
        params: trimmed ? { q: trimmed } : {},
      });
      set({ discoverResults: res.data || [] });
      return res.data || [];
    } catch (error) {
      const message = error.response?.data?.message || "Failed to search users";
      set({ error: message });
      toast.error(message);
      return [];
    } finally {
      set({ isDiscoverLoading: false });
    }
  },

  sendFriendRequest: async (userId) => {
    if (!userId) return null;
    const key = `send:${userId}`;
    if (get().actionLoading[key]) return null;

    set((state) => ({
      actionLoading: { ...state.actionLoading, [key]: true },
      error: null,
    }));

    const socket = useAuthStore.getState().socket;
    const socketId = socket?.id;

    try {
      const res = await axiosInstance.post(
        `/friends/request/${userId}`,
        {},
        { headers: socketId ? { "x-socket-id": socketId } : {} }
      );
      const data = res.data;

      set((state) => {
        const entry = {
          _id: data.requestId || data._id,
          requestId: data.requestId || data._id,
          createdAt: data.createdAt || new Date().toISOString(),
          user: data.user,
        };
        const alreadyExists = state.outgoingRequests.some(
          (r) => r.requestId === entry.requestId || r.user?._id === userId
        );
        const nextOutgoing = alreadyExists
          ? state.outgoingRequests
          : [entry, ...state.outgoingRequests];

        return {
          outgoingRequests: nextOutgoing,
          discoverResults: updateDiscoverRelationship(state.discoverResults, userId, {
            relationshipState: "pending_sent",
            requestId: entry.requestId,
          }),
        };
      });

      toast.success("Friend request sent");
      return data;
    } catch (error) {
      const message = error.response?.data?.message || "Failed to send friend request";
      const code = error.response?.data?.code;
      const existingRequestId = error.response?.data?.requestId;

      if (code === "INCOMING_REQUEST_EXISTS") {
        set((state) => ({
          discoverResults: updateDiscoverRelationship(state.discoverResults, userId, {
            relationshipState: "pending_received",
            requestId: existingRequestId || null,
          }),
        }));
        get().getFriendRequests();
      } else if (code === "REQUEST_ALREADY_SENT") {
        set((state) => ({
          discoverResults: updateDiscoverRelationship(state.discoverResults, userId, {
            relationshipState: "pending_sent",
            requestId: existingRequestId || null,
          }),
        }));
      }

      set({ error: message });
      toast.error(message);
      return null;
    } finally {
      set((state) => {
        const nextLoading = { ...state.actionLoading };
        delete nextLoading[key];
        return { actionLoading: nextLoading };
      });
    }
  },

  respondToFriendRequest: async (requestId, action) => {
    if (!requestId || (action !== "accept" && action !== "reject")) return null;
    const key = `respond:${requestId}`;
    if (get().actionLoading[key]) return null;

    set((state) => ({
      actionLoading: { ...state.actionLoading, [key]: true },
      error: null,
    }));

    const socket = useAuthStore.getState().socket;
    const socketId = socket?.id;

    try {
      const res = await axiosInstance.post(
        `/friends/respond/${requestId}`,
        { action },
        { headers: socketId ? { "x-socket-id": socketId } : {} }
      );
      const data = res.data;

      set((state) => {
        const targetReq = state.incomingRequests.find(
          (r) => r.requestId === requestId || r._id === requestId
        );
        const peerId = data?.friend?._id || targetReq?.user?._id;
        const nextIncoming = state.incomingRequests.filter(
          (r) => r.requestId !== requestId && r._id !== requestId
        );

        let nextFriends = state.friends;
        if (action === "accept" && data?.friend?._id) {
          const exists = state.friends.some((f) => f._id === data.friend._id);
          nextFriends = exists
            ? state.friends
            : sortFriendsByName([...state.friends, data.friend]);
        }

        const nextDiscover = peerId
          ? updateDiscoverRelationship(state.discoverResults, peerId, {
              relationshipState: action === "accept" ? "accepted" : "none",
              requestId: null,
              ...(action === "accept" && data?.friend
                ? { isOnline: Boolean(data.friend.isOnline) }
                : { isOnline: false }),
            })
          : state.discoverResults;

        return {
          incomingRequests: nextIncoming,
          friends: nextFriends,
          discoverResults: nextDiscover,
        };
      });

      toast.success(action === "accept" ? "Friend request accepted" : "Friend request rejected");
      return data;
    } catch (error) {
      const message = error.response?.data?.message || "Failed to process friend request";
      set({ error: message });
      toast.error(message);
      if (error.response?.status === 404 || error.response?.status === 409) {
        get().getFriendRequests();
        get().getFriends();
      }
      return null;
    } finally {
      set((state) => {
        const nextLoading = { ...state.actionLoading };
        delete nextLoading[key];
        return { actionLoading: nextLoading };
      });
    }
  },

  cancelFriendRequest: async (userId) => {
    if (!userId) return false;
    const key = `cancel:${userId}`;
    if (get().actionLoading[key]) return false;

    set((state) => ({
      actionLoading: { ...state.actionLoading, [key]: true },
      error: null,
    }));

    const socket = useAuthStore.getState().socket;
    const socketId = socket?.id;

    try {
      await axiosInstance.delete(`/friends/request/${userId}`, {
        headers: socketId ? { "x-socket-id": socketId } : {},
      });

      set((state) => ({
        outgoingRequests: state.outgoingRequests.filter(
          (r) => r.user?._id !== userId
        ),
        discoverResults: updateDiscoverRelationship(state.discoverResults, userId, {
          relationshipState: "none",
          requestId: null,
        }),
      }));

      toast.success("Friend request cancelled");
      return true;
    } catch (error) {
      const message = error.response?.data?.message || "Failed to cancel friend request";
      set({ error: message });
      toast.error(message);
      return false;
    } finally {
      set((state) => {
        const nextLoading = { ...state.actionLoading };
        delete nextLoading[key];
        return { actionLoading: nextLoading };
      });
    }
  },

  removeFriend: async (userId) => {
    if (!userId) return false;
    const key = `remove:${userId}`;
    if (get().actionLoading[key]) return false;

    set((state) => ({
      actionLoading: { ...state.actionLoading, [key]: true },
      error: null,
    }));

    const socket = useAuthStore.getState().socket;
    const socketId = socket?.id;

    try {
      await axiosInstance.delete(`/friends/${userId}`, {
        headers: socketId ? { "x-socket-id": socketId } : {},
      });

      useChatStore.getState().clearTypingForUser(userId);

      set((state) => ({
        friends: state.friends.filter((f) => f._id !== userId),
        discoverResults: updateDiscoverRelationship(state.discoverResults, userId, {
          relationshipState: "none",
          requestId: null,
          isOnline: false,
        }),
      }));

      toast.success("Friend removed");
      return true;
    } catch (error) {
      const message = error.response?.data?.message || "Failed to remove friend";
      set({ error: message });
      toast.error(message);
      return false;
    } finally {
      set((state) => {
        const nextLoading = { ...state.actionLoading };
        delete nextLoading[key];
        return { actionLoading: nextLoading };
      });
    }
  },

  handleRequestReceived: (payload, sourceSocket = null) => {
    if (!payload || !payload.requestId) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser?._id) return;

    const myId = currentAuthUser._id;

    if (payload.recipientId === myId && payload.requester?._id) {
      let addedNew = false;
      set((state) => {
        const exists = state.incomingRequests.some(
          (r) =>
            r.requestId === payload.requestId ||
            r._id === payload.requestId ||
            r.user?._id === payload.requester._id
        );
        const entry = {
          _id: payload.requestId,
          requestId: payload.requestId,
          createdAt: payload.createdAt || new Date().toISOString(),
          user: payload.requester,
        };
        addedNew = !exists;
        return {
          incomingRequests: exists
            ? state.incomingRequests
            : [entry, ...state.incomingRequests],
          discoverResults: updateDiscoverRelationship(
            state.discoverResults,
            payload.requester._id,
            {
              relationshipState: "pending_received",
              requestId: payload.requestId,
            }
          ),
        };
      });

      if (addedNew && payload.requester?.fullName) {
        toast(`${payload.requester.fullName} sent you a friend request`, {
          icon: "👋",
        });
      }
      return;
    }

    if (payload.requesterId === myId && payload.recipient?._id) {
      set((state) => {
        const exists = state.outgoingRequests.some(
          (r) =>
            r.requestId === payload.requestId ||
            r._id === payload.requestId ||
            r.user?._id === payload.recipient._id
        );
        const entry = {
          _id: payload.requestId,
          requestId: payload.requestId,
          createdAt: payload.createdAt || new Date().toISOString(),
          user: payload.recipient,
        };
        return {
          outgoingRequests: exists
            ? state.outgoingRequests
            : [entry, ...state.outgoingRequests],
          discoverResults: updateDiscoverRelationship(
            state.discoverResults,
            payload.recipient._id,
            {
              relationshipState: "pending_sent",
              requestId: payload.requestId,
            }
          ),
        };
      });
    }
  },

  handleRequestAccepted: (payload, sourceSocket = null) => {
    if (!payload) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser?._id) return;

    const myId = currentAuthUser._id;
    let peer = null;
    if (payload.requesterId === myId) {
      peer = payload.recipient;
    } else if (payload.recipientId === myId) {
      peer = payload.requester;
    }
    if (!peer || !peer._id) return;

    let addedNewFriend = false;
    set((state) => {
      const nextIncoming = state.incomingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peer._id
      );
      const nextOutgoing = state.outgoingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peer._id
      );

      const exists = state.friends.some((f) => f._id === peer._id);
      addedNewFriend = !exists;
      const nextFriends = exists
        ? state.friends
        : sortFriendsByName([
            ...state.friends,
            {
              ...peer,
              friendsSince: payload.friendsSince || peer.friendsSince,
            },
          ]);

      return {
        incomingRequests: nextIncoming,
        outgoingRequests: nextOutgoing,
        friends: nextFriends,
        discoverResults: updateDiscoverRelationship(state.discoverResults, peer._id, {
          relationshipState: "accepted",
          requestId: null,
          isOnline: Boolean(peer.isOnline),
        }),
      };
    });

    if (addedNewFriend && payload.requesterId === myId && peer.fullName) {
      toast.success(`${peer.fullName} accepted your friend request`);
    }
  },

  handleRequestRejected: (payload, sourceSocket = null) => {
    if (!payload) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser?._id) return;

    const myId = currentAuthUser._id;
    const peerId =
      payload.requesterId === myId ? payload.recipientId : payload.requesterId;

    set((state) => ({
      incomingRequests: state.incomingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peerId
      ),
      outgoingRequests: state.outgoingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peerId
      ),
      discoverResults: updateDiscoverRelationship(state.discoverResults, peerId, {
        relationshipState: "none",
        requestId: null,
      }),
    }));
  },

  handleRequestCancelled: (payload, sourceSocket = null) => {
    if (!payload) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser?._id) return;

    const myId = currentAuthUser._id;
    const peerId =
      payload.requesterId === myId ? payload.recipientId : payload.requesterId;

    set((state) => ({
      incomingRequests: state.incomingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peerId
      ),
      outgoingRequests: state.outgoingRequests.filter(
        (r) =>
          r.requestId !== payload.requestId &&
          r._id !== payload.requestId &&
          r.user?._id !== peerId
      ),
      discoverResults: updateDiscoverRelationship(state.discoverResults, peerId, {
        relationshipState: "none",
        requestId: null,
      }),
    }));
  },

  handleFriendRemoved: (payload, sourceSocket = null) => {
    if (!payload) return;
    if (sourceSocket && useAuthStore.getState().socket !== sourceSocket) return;

    const currentAuthUser = useAuthStore.getState().authUser;
    if (!currentAuthUser?._id) return;

    const myId = currentAuthUser._id;
    const peerId = payload.userId === myId ? payload.peerId : payload.userId;
    if (!peerId) return;

    useChatStore.getState().clearTypingForUser(peerId);

    set((state) => ({
      friends: state.friends.filter((f) => f._id !== peerId),
      discoverResults: updateDiscoverRelationship(state.discoverResults, peerId, {
        relationshipState: "none",
        requestId: null,
        isOnline: false,
      }),
    }));
  },

  subscribeToFriendEvents: () => {
    const socket = useAuthStore.getState().socket;
    if (!socket) return;

    socket.off("friend:request_received");
    socket.off("friend:request_accepted");
    socket.off("friend:request_rejected");
    socket.off("friend:request_cancelled");
    socket.off("friend:removed");

    socket.on("friend:request_received", (payload) => {
      get().handleRequestReceived(payload, socket);
    });
    socket.on("friend:request_accepted", (payload) => {
      get().handleRequestAccepted(payload, socket);
    });
    socket.on("friend:request_rejected", (payload) => {
      get().handleRequestRejected(payload, socket);
    });
    socket.on("friend:request_cancelled", (payload) => {
      get().handleRequestCancelled(payload, socket);
    });
    socket.on("friend:removed", (payload) => {
      get().handleFriendRemoved(payload, socket);
    });
  },

  unsubscribeFromFriendEvents: () => {
    const socket = useAuthStore.getState().socket;
    if (socket) {
      socket.off("friend:request_received");
      socket.off("friend:request_accepted");
      socket.off("friend:request_rejected");
      socket.off("friend:request_cancelled");
      socket.off("friend:removed");
    }
  },

  clearFriendState: () => {
    set({
      friends: [],
      incomingRequests: [],
      outgoingRequests: [],
      discoverResults: [],
      isLoading: false,
      isFriendsLoading: false,
      isRequestsLoading: false,
      isDiscoverLoading: false,
      actionLoading: {},
      error: null,
    });
  },
}));
