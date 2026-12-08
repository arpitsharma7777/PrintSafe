import React from "react";
import { Link } from "react-router-dom";
import { FileQuestion } from "lucide-react";

export const NotFoundPage: React.FC = () => {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-6 font-sans">
      <div className="max-w-md w-full text-center space-y-6 bg-white dark:bg-slate-900 p-8 rounded-2xl border shadow-md">
        <div className="flex flex-col items-center space-y-3">
          <div className="p-3 bg-slate-100 dark:bg-slate-950/30 text-slate-500 dark:text-slate-400 rounded-xl">
            <FileQuestion className="h-10 w-10 animate-bounce" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">Page Not Found</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            The page you are looking for does not exist or has been moved.
          </p>
        </div>

        <Link
          to="/"
          className="w-full inline-flex items-center justify-center px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-semibold shadow transition-colors"
        >
          Go Back Home
        </Link>
      </div>
    </div>
  );
};
