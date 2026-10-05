import React from "react";
import type { Job } from "../../../types";
import { Card, CardContent } from "../../../components/ui/card";
import { Printer, Play, CheckCircle, AlertOctagon } from "lucide-react";

interface QueueStatsProps {
  jobs: Job[];
}

export const QueueStats: React.FC<QueueStatsProps> = ({ jobs }) => {
  const readyToPrint = jobs.filter((job) => job.status === "PENDING").length;
  const inProgress = jobs.filter((job) => job.status === "PRINTING").length;
  const completed = jobs.filter((job) => job.status === "PRINTED").length;
  const failed = jobs.filter((job) => job.status === "FAILED").length;

  const stats = [
    {
      title: "Ready to Print",
      value: readyToPrint,
      icon: Printer,
      color: "text-emerald-650 bg-emerald-50 dark:bg-emerald-950/20 border-emerald-100 dark:border-emerald-900/30",
    },
    {
      title: "In Progress",
      value: inProgress,
      icon: Play,
      color: "text-blue-600 bg-blue-50 dark:bg-blue-950/20 border-blue-100 dark:border-blue-900/30",
    },
    {
      title: "Completed",
      value: completed,
      icon: CheckCircle,
      color: "text-purple-600 bg-purple-50 dark:bg-purple-950/20 border-purple-100 dark:border-purple-900/30",
    },
    {
      title: "Failed",
      value: failed,
      icon: AlertOctagon,
      color: "text-orange-600 bg-orange-50 dark:bg-orange-950/20 border-orange-100 dark:border-orange-900/30",
    },
  ];

  return (
    <div className="grid gap-4 grid-cols-2 lg:grid-cols-4 font-sans select-none">
      {stats.map((stat) => {
        const Icon = stat.icon;
        return (
          <Card key={stat.title} className="border shadow-sm overflow-hidden">
            <CardContent className="p-5 flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[10px] sm:text-xs font-bold text-slate-400 uppercase tracking-wider">
                  {stat.title}
                </p>
                <p className="text-2xl sm:text-3xl font-black tracking-tight leading-none text-slate-800 dark:text-slate-100">
                  {stat.value}
                </p>
              </div>
              <div className={`p-3 rounded-xl border ${stat.color} shrink-0`}>
                <Icon className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
};
