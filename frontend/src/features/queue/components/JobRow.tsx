import React from "react";
import type { Job } from "../../../types";
import type { PrintOptions } from "../api/jobs";
import { useUiStore } from "../../../store/uiStore";
import { TableRow, TableCell } from "../../../components/ui/table";
import { Button } from "../../../components/ui/button";
import { FileText, Printer, Trash2 } from "lucide-react";

interface JobRowProps {
  job: Job;
  onPrint?: (jobId: string, options: PrintOptions) => void;
  browserPrinting?: boolean;
  onDelete: (jobId: string) => void;
  isActionLoading: boolean;
  isPrinting: boolean;
  isDeleting: boolean;
}

export const JobRow: React.FC<JobRowProps> = ({
  job,
  onPrint,
  browserPrinting,
  onDelete,
  isActionLoading,
  isPrinting,
  isDeleting,
}) => {
  const setActivePreviewJobId = useUiStore((state) => state.setActivePreviewJobId);

  const fileSizeMb = (job.file_size / (1024 * 1024)).toFixed(1);

  // Helper to calculate relative time ago
  const getRelativeTime = (dateString: string) => {
    // eslint-disable-next-line react-hooks/purity
    const now = Date.now();
    const diffMs = now - new Date(dateString).getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return "Just now";
    if (diffMins === 1) return "1 min ago";
    if (diffMins < 60) return `${diffMins} mins ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours === 1) return "1 hr ago";
    if (diffHours < 24) return `${diffHours} hrs ago`;
    return new Date(dateString).toLocaleDateString();
  };

  // Mock User Identity based on session_id hash
  const getUserLabel = (sid: string) => {
    const charCodeSum = sid.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const userIndex = (charCodeSum % 3) + 1; // User 1, 2, or 3
    const userLetter = String.fromCharCode(64 + userIndex); // A, B, or C
    return {
      name: `User ${userLetter}`,
      initial: userLetter,
      color: userIndex === 1 
        ? "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400"
        : userIndex === 2
        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400"
        : "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400",
    };
  };

  const user = getUserLabel(job.session_id);

  return (
    <TableRow className="hover:bg-slate-50/50 dark:hover:bg-slate-900/30 transition-colors font-sans select-none">
      {/* Column 1: User / Session */}
      <TableCell className="py-3.5">
        <div className="flex items-center gap-2.5">
          <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold shrink-0 ${user.color}`}>
            {user.initial}
          </span>
          <div className="space-y-0.5">
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{user.name}</p>
            <p className="text-[10px] text-slate-400 font-mono">#{job.session_id.substring(0, 4).toUpperCase()}</p>
          </div>
        </div>
      </TableCell>

      {/* Column 2: File */}
      <TableCell>
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-slate-405 shrink-0" />
          <div className="space-y-0.5 max-w-[150px] sm:max-w-[200px]">
            <p className="text-xs font-bold truncate text-slate-700 dark:text-slate-200" title={job.file_name}>
              {job.file_name}
            </p>
            <p className="text-[10px] text-slate-400 font-medium">
              {fileSizeMb} MB
            </p>
          </div>
        </div>
      </TableCell>

      {/* Column 3: Pages */}
      <TableCell className="text-center font-bold text-xs">
        {job.page_count ?? "—"}
      </TableCell>

      {/* Column 4: Time */}
      <TableCell className="text-xs text-slate-500 dark:text-slate-400 font-medium">
        {getRelativeTime(job.created_at)}
      </TableCell>

      {/* Column 5: Actions */}
      <TableCell className="text-right py-3.5">
        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setActivePreviewJobId(job.id)}
            className="h-7 text-[10px] font-bold px-2.5 rounded-lg border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-850"
          >
            Preview
          </Button>

          {(job.status === "PENDING" || job.status === "FAILED") && (
            <Button
              size="sm"
              onClick={() => browserPrinting ? setActivePreviewJobId(job.id) : onPrint?.(job.id, { copies: 1, pageRange: "all" })}
              disabled={(!browserPrinting && !onPrint) || isActionLoading || isPrinting}
              className="h-7 text-[10px] font-bold px-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white shadow-sm flex items-center gap-1"
            >
              {isPrinting ? (
                <span className="h-3 w-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1" />
              ) : (
                <Printer className="h-3 w-3" />
              )}
              {browserPrinting ? "Print" : job.status === "FAILED" ? (isPrinting ? "Retrying..." : "Retry") : (isPrinting ? "Printing..." : "Print")}
            </Button>
          )}

          {job.status === "PRINTING" && (
            <span className="text-[10px] font-bold text-blue-600 dark:text-blue-450 animate-pulse bg-blue-50 dark:bg-blue-950/20 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-900/30">
              Printing...
            </span>
          )}

          {(job.status === "PENDING" || job.status === "PRINTING" || job.status === "FAILED") && (
            <Button
              size="icon"
              variant="ghost"
              disabled={isActionLoading || isDeleting}
              onClick={() => onDelete(job.id)}
              className="h-7 w-7 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/20 rounded-lg flex items-center justify-center"
              title="Delete Document"
            >
              {isDeleting ? (
                <span className="h-3.5 w-3.5 border-2 border-rose-650 border-t-transparent rounded-full animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
};
