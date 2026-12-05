import React from "react";
import { useChatStore } from "../store/useChatStore.js";
import Sidebar from "../components/Sidebar.jsx";
import ChatContainer from "../components/ChatContainer.jsx";
import NoChatSelected from "../components/NoChatSelected.jsx";

const HomePage = () => {
  const { selectedUser } = useChatStore();

  return (
    <div className="h-screen bg-zinc-950 pt-16">
      <div className="flex items-center justify-center h-full px-0 sm:px-4 sm:py-4">
        <div className="bg-zinc-900/40 border-0 sm:border border-zinc-800/80 rounded-none sm:rounded-2xl w-full max-w-7xl h-full shadow-2xl flex overflow-hidden backdrop-blur-md">
          {/* Sidebar: on mobile, hide if a conversation is open */}
          <div
            className={`h-full ${
              selectedUser ? "hidden md:flex" : "flex w-full md:w-auto"
            }`}
          >
            <Sidebar />
          </div>

          {/* Chat / Empty Area */}
          <div
            className={`h-full flex-1 ${
              !selectedUser ? "hidden md:flex" : "flex"
            }`}
          >
            {!selectedUser ? <NoChatSelected /> : <ChatContainer />}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HomePage;
