import React, { useState } from "react";
import type { Job } from "../../../types";
import type { PrintOptions } from "../api/jobs";
import { JobRow } from "./JobRow";
import { Table, TableBody, TableHeader, TableHead, TableRow } from "../../../components/ui/table";
import { Card, CardContent } from "../../../components/ui/card";
import { FileQuestion } from "lucide-react";

interface JobTableProps {
  jobs: Job[];
  onPrint?: (jobId: string, options: PrintOptions) => void;
  browserPrinting?: boolean;
  onDelete: (jobId: string) => void;
  isActionLoading: boolean;
  activePrintingId?: string | null;
  activeDeletingId?: string | null;
}

type TabType = "ready" | "progress" | "completed" | "failed";

export const JobTable: React.FC<JobTableProps> = ({
  jobs,
  onPrint,
  browserPrinting,
  onDelete,
  isActionLoading,
  activePrintingId = null,
  activeDeletingId = null,
}) => {
  const [activeTab, setActiveTab] = useState<TabType>("ready");

  // Tab counts
  const readyCount = jobs.filter((j) => j.status === "PENDING").length;
  const progressCount = jobs.filter((j) => j.status === "PRINTING").length;
  const completedCount = jobs.filter((j) => j.status === "PRINTED").length;
  const failedCount = jobs.filter((j) => j.status === "FAILED" || j.status === "DELETED").length;

  // Filter jobs based on selected tab
  const getFilteredJobs = () => {
    switch (activeTab) {
      case "ready":
        return jobs.filter((j) => j.status === "PENDING");
      case "progress":
        return jobs.filter((j) => j.status === "PRINTING");
      case "completed":
        return jobs.filter((j) => j.status === "PRINTED");
      case "failed":
        return jobs.filter((j) => j.status === "FAILED" || j.status === "DELETED");
      default:
        return [];
    }
  };

  const filteredJobs = getFilteredJobs().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  const tabs = [
    { id: "ready", label: "Ready to Print", count: readyCount, activeColor: "border-emerald-500 text-emerald-600 dark:text-emerald-400" },
    { id: "progress", label: "In Progress", count: progressCount, activeColor: "border-blue-500 text-blue-600 dark:text-blue-400" },
    { id: "completed", label: "Completed", count: completedCount, activeColor: "border-purple-500 text-purple-600 dark:text-purple-400" },
    { id: "failed", label: "Failed", count: failedCount, activeColor: "border-orange-500 text-orange-600 dark:text-orange-400" },
  ] as const;

  return (
    <Card className="border shadow-sm w-full font-sans select-none overflow-hidden">
      {/* Figma style Queue tabs switcher header */}
      <div className="flex border-b bg-white dark:bg-slate-900 overflow-x-auto">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 min-w-[120px] py-3.5 text-center text-xs font-extrabold border-b-2 transition-all duration-200 flex items-center justify-center gap-1.5 outline-none select-none ${
                isActive
                  ? `${tab.activeColor} bg-slate-50/50 dark:bg-slate-850/50`
                  : "border-transparent text-slate-450 hover:text-slate-700 dark:hover:text-slate-300"
              }`}
            >
              <span>{tab.label}</span>
              {tab.count > 0 && (
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  isActive 
                    ? "bg-slate-100 dark:bg-slate-800" 
                    : "bg-slate-50 dark:bg-slate-950 text-slate-400"
                }`}>
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <CardContent className="p-0 overflow-x-auto bg-white dark:bg-slate-900">
        {filteredJobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-16 text-center text-slate-400">
            <FileQuestion className="h-10 w-10 text-slate-350 mb-3" />
            <p className="text-sm font-extrabold text-slate-655">No jobs found</p>
            <p className="text-xs text-slate-400 max-w-[240px] mt-1.5 leading-relaxed">
              No files match the "{tabs.find((t) => t.id === activeTab)?.label}" queue filter state.
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader className="bg-slate-50/50 dark:bg-slate-950/20">
              <TableRow>
                <TableHead className="w-[180px] font-bold text-xs uppercase tracking-wider">User / Session</TableHead>
                <TableHead className="w-[280px] font-bold text-xs uppercase tracking-wider">File</TableHead>
                <TableHead className="text-center font-bold text-xs uppercase tracking-wider">Pages</TableHead>
                <TableHead className="font-bold text-xs uppercase tracking-wider">Time</TableHead>
                <TableHead className="text-right font-bold text-xs uppercase tracking-wider">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredJobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  onPrint={onPrint}
                  browserPrinting={browserPrinting}
                  onDelete={onDelete}
                  isActionLoading={isActionLoading}
                  isPrinting={activePrintingId === job.id}
                  isDeleting={activeDeletingId === job.id}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};
