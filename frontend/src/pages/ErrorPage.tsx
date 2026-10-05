import React from "react";
import { Link, useLocation } from "react-router-dom";
import { AlertCircle } from "lucide-react";
import { Button } from "../components/ui/button";

export const ErrorPage: React.FC = () => {
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const errorMsg =
    (location.state as { message?: string } | null)?.message ||
    queryParams.get("message") ||
    "An unexpected error occurred.";

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-6 font-sans">
      <div className="max-w-md w-full text-center space-y-6 bg-white dark:bg-slate-900 p-8 rounded-2xl border shadow-md select-none">
        <div className="flex flex-col items-center space-y-4">
          <div className="p-4 bg-rose-50 dark:bg-rose-950/20 text-rose-650 rounded-full border border-rose-200">
            <AlertCircle className="h-10 w-10 animate-bounce" />
          </div>
          <h1 className="text-2xl font-black text-rose-700 dark:text-rose-400 tracking-tight">
            Print Failed!
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed max-w-xs mx-auto">
            {errorMsg}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <Button
            onClick={() => window.location.reload()}
            className="flex-1 bg-slate-900 hover:bg-slate-800 text-white font-bold py-2.5 rounded-xl shadow-sm"
          >
            Retry
          </Button>
          <Link to="/" className="flex-1">
            <Button
              variant="outline"
              className="w-full border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/30 dark:text-rose-400 dark:hover:bg-rose-950/20 font-bold py-2.5 rounded-xl"
            >
              Cancel Job
            </Button>
          </Link>
        </div>

        <div className="text-[10px] text-slate-400 font-semibold border-t pt-4">
          If issues persist, contact the shop.
        </div>
      </div>
    </div>
  );
};
