import React from "react";
import { Link } from "react-router-dom";
import { Clock } from "lucide-react";
import { Button } from "../components/ui/button";

export const ExpiredPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-6 font-sans">
      <div className="max-w-md w-full text-center space-y-6 bg-white dark:bg-slate-900 p-8 rounded-2xl border shadow-md select-none">
        <div className="flex flex-col items-center space-y-4">
          <div className="p-4 bg-orange-50 dark:bg-orange-950/20 text-orange-600 rounded-full border border-orange-200">
            <Clock className="h-10 w-10 animate-pulse" />
          </div>
          <h1 className="text-2xl font-black text-slate-800 dark:text-slate-200 tracking-tight">
            Session Expired
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed max-w-xs mx-auto">
            This session has expired. <br />
            Documents are no longer available in PrintSafe. File removal may still be pending.
          </p>
        </div>

        <div className="pt-2">
          <Link to="/" className="w-full inline-flex">
            <Button className="w-full border border-orange-500 hover:bg-orange-50 dark:hover:bg-orange-950/20 text-orange-600 font-extrabold py-2.5 rounded-xl shadow-sm bg-transparent">
              Start New Session
            </Button>
          </Link>
        </div>

        <div className="text-[10px] text-slate-400 font-semibold border-t pt-4">
          Please scan the QR code again.
        </div>
      </div>
    </div>
  );
};
