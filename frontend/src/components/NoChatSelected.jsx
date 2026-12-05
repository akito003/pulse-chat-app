import React from "react";
import { MessageSquare, Zap } from "lucide-react";

const NoChatSelected = () => {
  return (
    <div className="w-full flex-1 flex flex-col items-center justify-center p-16 bg-zinc-950/20">
      <div className="max-w-md text-center space-y-5">
        {/* Icon display */}
        <div className="flex justify-center gap-4 mb-4">
          <div className="relative">
            <div className="w-16 h-16 rounded-2xl bg-indigo-600/10 border border-indigo-500/20 flex items-center justify-center animate-bounce shadow-xl shadow-indigo-500/5">
              <Zap className="w-8 h-8 text-indigo-400 fill-indigo-400/20" />
            </div>
          </div>
        </div>

        {/* Welcome text */}
        <h2 className="text-2xl font-bold text-zinc-100 tracking-tight">
          Welcome to Pulse
        </h2>
        <p className="text-zinc-400 text-sm leading-relaxed">
          Select a contact from the sidebar to start a real-time conversation or share photos seamlessly.
        </p>

        <div className="pt-2 flex items-center justify-center gap-6 text-xs text-zinc-500 font-mono">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            Live presence
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-indigo-500" />
            End-to-end sync
          </span>
        </div>
      </div>
    </div>
  );
};

export default NoChatSelected;
