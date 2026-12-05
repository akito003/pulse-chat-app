import React from "react";
import { MessageSquareCode, ShieldCheck, Sparkles, Zap } from "lucide-react";

const AuthImagePanel = ({ title, subtitle }) => {
  return (
    <div className="hidden lg:flex flex-col items-center justify-center bg-gradient-to-br from-zinc-950 via-zinc-900 to-indigo-950/40 p-12 border-l border-zinc-800/60 relative overflow-hidden">
      {/* Decorative background glow */}
      <div className="absolute -top-24 -right-24 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-24 -left-24 w-96 h-96 bg-violet-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="max-w-md text-center relative z-10">
        <div className="grid grid-cols-3 gap-3 mb-8">
          {[
            { icon: Zap, label: "Realtime" },
            { icon: ShieldCheck, label: "Secure" },
            { icon: Sparkles, label: "Polished" },
            { icon: MessageSquareCode, label: "Modern" },
            { icon: Zap, label: "Instant" },
            { icon: ShieldCheck, label: "Private" },
            { icon: Sparkles, label: "Smooth" },
            { icon: MessageSquareCode, label: "Synced" },
            { icon: Zap, label: "Fast" },
          ].map((item, i) => {
            const Icon = item.icon;
            return (
              <div
                key={i}
                className={`aspect-square rounded-2xl flex flex-col items-center justify-center gap-1.5 transition-all duration-300 ${
                  i % 2 === 0
                    ? "bg-indigo-600/15 border border-indigo-500/20 text-indigo-400"
                    : "bg-zinc-800/40 border border-zinc-700/30 text-zinc-400"
                }`}
              >
                <Icon className="w-6 h-6" />
                <span className="text-[11px] font-medium tracking-wide uppercase">
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>

        <h2 className="text-2xl font-bold text-zinc-100 mb-3 tracking-tight">
          {title}
        </h2>
        <p className="text-zinc-400 text-sm leading-relaxed">{subtitle}</p>
      </div>
    </div>
  );
};

export default AuthImagePanel;
