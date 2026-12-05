import React, { useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { useAuth, AuthenticateWithRedirectCallback } from "@clerk/react";
import { useAuthStore } from "./store/useAuthStore.js";
import { useChatStore } from "./store/useChatStore.js";
import { useFriendStore } from "./store/useFriendStore.js";
import { setAuthTokenGetter } from "./lib/axios.js";
import Navbar from "./components/Navbar.jsx";
import HomePage from "./pages/HomePage.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import SignUpPage from "./pages/SignUpPage.jsx";
import ProfilePage from "./pages/ProfilePage.jsx";
import { Loader2 } from "lucide-react";

function App() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const {
    authUser,
    syncAuthUser,
    isCheckingAuth,
    socket,
    clearAuth,
    setGetToken,
  } = useAuthStore();
  const { subscribeToMessages, unsubscribeFromMessages } = useChatStore();
  const {
    getFriends,
    getFriendRequests,
    subscribeToFriendEvents,
    unsubscribeFromFriendEvents,
  } = useFriendStore();

  // Wire Clerk token getter into Axios and Zustand
  useEffect(() => {
    if (getToken) {
      setAuthTokenGetter(getToken);
      setGetToken(getToken);
    }
  }, [getToken, setGetToken]);

  // Synchronize authenticated MongoDB user profile upon Clerk authentication
  useEffect(() => {
    if (isLoaded) {
      if (isSignedIn) {
        syncAuthUser();
      } else {
        clearAuth();
      }
    }
  }, [isLoaded, isSignedIn]);

  // Load initial friendship lists when authenticated user profile is ready
  useEffect(() => {
    if (authUser) {
      getFriends();
      getFriendRequests();
    }
  }, [authUser, getFriends, getFriendRequests]);

  // Hook global socket messaging & friendship listeners when authenticated user and socket are active
  useEffect(() => {
    if (authUser && socket) {
      subscribeToMessages();
      subscribeToFriendEvents();
    }
    return () => {
      unsubscribeFromMessages();
      unsubscribeFromFriendEvents();
    };
  }, [
    authUser,
    socket,
    subscribeToMessages,
    unsubscribeFromMessages,
    subscribeToFriendEvents,
    unsubscribeFromFriendEvents,
  ]);

  if (!isLoaded || (isSignedIn && isCheckingAuth && !authUser)) {
    return (
      <div className="flex flex-col items-center justify-center h-screen bg-zinc-950 text-zinc-400 gap-3">
        <Loader2 className="w-9 h-9 text-indigo-500 animate-spin" />
        <p className="text-xs font-mono tracking-wider uppercase text-zinc-500">
          Connecting to Pulse...
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col antialiased selection:bg-indigo-500/30 selection:text-indigo-200">
      <Navbar />

      <main className="flex-1 flex flex-col">
        <Routes>
          <Route
            path="/"
            element={isSignedIn ? <HomePage /> : <Navigate to="/login" />}
          />
          <Route
            path="/signup"
            element={!isSignedIn ? <SignUpPage /> : <Navigate to="/" />}
          />
          <Route
            path="/login"
            element={!isSignedIn ? <LoginPage /> : <Navigate to="/" />}
          />
          <Route
            path="/profile"
            element={isSignedIn ? <ProfilePage /> : <Navigate to="/login" />}
          />
          <Route
            path="/sso-callback"
            element={<AuthenticateWithRedirectCallback />}
          />
        </Routes>
      </main>

      <Toaster
        position="top-center"
        toastOptions={{
          style: {
            background: "#18181b",
            color: "#f4f4f5",
            border: "1px solid #27272a",
          },
        }}
      />
    </div>
  );
}

export default App;
