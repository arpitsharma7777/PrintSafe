import React from "react";
import { useSocket } from "../../sockets/socketContext";
import { Activity, ShieldCheck } from "lucide-react";

interface PageContainerProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  maxWidthClassName?: string;
}

export const PageContainer: React.FC<PageContainerProps> = ({
  children,
  title,
  description,
  maxWidthClassName = "max-w-md",
}) => {
  const { status } = useSocket();

  const statusMap = {
    connected: {
      text: "Sync Active",
      color: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/30",
      dot: "bg-emerald-500",
    },
    reconnecting: {
      text: "Connecting...",
      color: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-400 dark:border-amber-900/30 animate-pulse",
      dot: "bg-amber-500 animate-ping",
    },
    disconnected: {
      text: "Offline",
      color: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/20 dark:text-rose-400 dark:border-rose-900/30",
      dot: "bg-rose-500",
    },
  };

  const connection = statusMap[status] || statusMap.disconnected;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans antialiased">
      {/* Top Floating status bar */}
      <header className="w-full px-6 py-4 flex items-center justify-between border-b bg-white dark:bg-slate-900 shadow-sm shrink-0">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <span className="font-bold text-base tracking-tight">PrintSafe</span>
        </div>
        
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${connection.color}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${connection.dot}`} />
            {connection.text}
          </span>
        </div>
      </header>

      {/* Primary responsive body wrapper */}
      <main className="flex-1 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
        <div className={`mx-auto w-full ${maxWidthClassName} space-y-6`}>
          {(title || description) && (
            <div className="text-center space-y-1 select-none">
              {title && <h2 className="text-2xl font-bold tracking-tight">{title}</h2>}
              {description && <p className="text-sm text-slate-500 dark:text-slate-400">{description}</p>}
            </div>
          )}
          {children}
        </div>
      </main>

      {/* Subtle brand footer */}
      <footer className="w-full py-4 text-center text-xs text-slate-400 dark:text-slate-600 border-t bg-white dark:bg-slate-900 select-none">
        <div className="flex justify-center items-center gap-1">
          <Activity className="h-3 w-3 text-slate-300 dark:text-slate-700" />
          <span>Secured Sandbox Print Transfer System</span>
        </div>
      </footer>
    </div>
  );
};
