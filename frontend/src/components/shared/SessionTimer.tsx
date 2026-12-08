import React, { useEffect, useState } from "react";
import { Timer, AlertTriangle } from "lucide-react";

interface SessionTimerProps {
  expiresAt: string;
  initialServerTime?: string;
  onExpire?: () => void;
}

export const SessionTimer: React.FC<SessionTimerProps> = ({
  expiresAt,
  initialServerTime,
  onExpire,
}) => {
  // Initialize state directly using drift calculation to prevent synchronous setState inside useEffect
  const [timeLeft, setTimeLeft] = useState<number>(() => {
    const expiresMs = new Date(expiresAt).getTime();
    const serverMs = initialServerTime ? new Date(initialServerTime).getTime() : Date.now();
    const drift = serverMs - Date.now();
    const adjustedExpiresMs = expiresMs - drift;
    return Math.max(0, adjustedExpiresMs - Date.now());
  });

  useEffect(() => {
    const expiresMs = new Date(expiresAt).getTime();
    // Parse initialServerTime (from HTTP Date headers) or fallback to local time if header is absent
    const serverMs = initialServerTime ? new Date(initialServerTime).getTime() : Date.now();
    
    // Calculate client-to-server time drift once on load
    const drift = serverMs - Date.now();

    const calculateTimeLeft = () => {
      // Offset local device clock drift
      const adjustedExpiresMs = expiresMs - drift;
      const diff = adjustedExpiresMs - Date.now();
      return Math.max(0, diff);
    };

    const timer = setInterval(() => {
      const remaining = calculateTimeLeft();
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        if (onExpire) onExpire();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [expiresAt, initialServerTime, onExpire]);

  const minutes = Math.floor(timeLeft / 60000);
  const seconds = Math.floor((timeLeft % 60000) / 1000);

  const formattedTime = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  const isUrgent = timeLeft < 120000; // Less than 2 minutes remaining

  if (timeLeft <= 0) {
    return (
      <div className="flex items-center gap-1.5 text-rose-600 font-bold text-sm bg-rose-50 dark:bg-rose-950/20 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/30">
        <AlertTriangle className="h-4 w-4 shrink-0 animate-bounce" />
        <span>Session Expired</span>
      </div>
    );
  }

  return (
    <div className={`flex items-center gap-1.5 font-mono font-bold text-sm px-3 py-1.5 rounded-lg border select-none transition-colors ${
      isUrgent
        ? "bg-rose-50 border-rose-200 text-rose-600 dark:bg-rose-950/20 dark:border-rose-900/30 animate-pulse"
        : "bg-slate-50 border-slate-200 text-slate-700 dark:bg-slate-900/50 dark:border-slate-850 dark:text-slate-350"
    }`}>
      <Timer className={`h-4 w-4 shrink-0 ${isUrgent ? "text-rose-500 animate-spin" : "text-slate-400"}`} />
      <span>{formattedTime}</span>
    </div>
  );
};
