import React, { useEffect } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { PageContainer } from "../components/shared/PageContainer";
import { useJob } from "../features/queue/api/jobs";
import type { Job, Session, ApiResponse } from "../types";
import { useSocket } from "../sockets/socketContext";
import { SessionTimer } from "../components/shared/SessionTimer";
import { apiClient } from "../lib/apiClient";
import { Card, CardHeader, CardContent } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import {
  FileText,
  Clock,
  Printer,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  PhoneCall,
  Shield,
} from "lucide-react";

type StepStatus = "pending" | "current" | "complete";

interface StatusStep {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const LiveStatusPage: React.FC = () => {
  const { jobId } = useParams<{ jobId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { socket } = useSocket();

  // 1. Fetch initial status from REST API with safety polling
  const { data: job, isLoading, isError, error, refetch } = useJob(jobId);

  // Fetch session details when job is available to retrieve countdown details
  const { data: sessionData } = useQuery({
    queryKey: ["session", job?.session_id],
    queryFn: async () => {
      if (!job?.session_id) return null;
      const response = await apiClient.get<ApiResponse<{ session: Session; serverTime?: string }>>(`/sessions/${job.session_id}`);
      return response.data.data;
    },
    enabled: !!job?.session_id,
    retry: false,
    staleTime: 30000,
  });

  // 2. Register Socket.IO listeners for real-time status transitions
  useEffect(() => {
    if (!socket || !jobId) return;

    const handleStatusSync = (payload: { job?: { id: string; status: string; updated_at: string } } | undefined) => {
      const syncJob = payload?.job;
      if (syncJob && syncJob.id === jobId) {
        queryClient.setQueryData(["job", jobId], (oldJob: Job | undefined) => {
          if (!oldJob) return oldJob;
          return {
            ...oldJob,
            status: syncJob.status as Job["status"],
            updated_at: syncJob.updated_at,
          };
        });
      }
    };

    socket.on("job:printing", handleStatusSync);
    socket.on("job:printed", handleStatusSync);
    socket.on("job:deleted", handleStatusSync);
    socket.on("job:failed", handleStatusSync);

    return () => {
      socket.off("job:printing", handleStatusSync);
      socket.off("job:printed", handleStatusSync);
      socket.off("job:deleted", handleStatusSync);
      socket.off("job:failed", handleStatusSync);
    };
  }, [socket, jobId, queryClient]);

  if (isLoading) {
    return (
      <PageContainer>
        <Card className="border shadow-md animate-pulse">
          <CardHeader>
            <div className="h-6 bg-slate-200 dark:bg-slate-800 rounded w-1/3 mb-2" />
            <div className="h-4 bg-slate-100 dark:bg-slate-900 rounded w-1/2" />
          </CardHeader>
          <CardContent className="space-y-4 py-6">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="flex gap-4">
                <div className="h-8 w-8 rounded-full bg-slate-200 dark:bg-slate-800 shrink-0" />
                <div className="space-y-2 flex-1 pt-1">
                  <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-1/4" />
                  <div className="h-3 bg-slate-100 dark:bg-slate-900 rounded w-3/4" />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </PageContainer>
    );
  }

  if (isError || !job) {
    const errorMsg = (error as { response?: { data?: { message?: string } } })?.response?.data?.message || "Document status is unavailable.";
    return (
      <PageContainer>
        <Card className="border shadow-md text-center p-8 select-none font-sans">
          <AlertTriangle className="mx-auto h-12 w-12 text-rose-500 mb-4 animate-bounce" />
          <h2 className="text-xl font-bold">Failed to Load Status</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-2 mb-6">
            {errorMsg}
          </p>
          <div className="flex gap-3 justify-center">
            <Button onClick={() => refetch()} variant="outline" className="font-semibold gap-1.5">
              <RefreshCw className="h-4 w-4" />
              Retry
            </Button>
            <Link to="/">
              <Button className="font-semibold">Go Back Home</Button>
            </Link>
          </div>
        </Card>
      </PageContainer>
    );
  }

  // Horizontal Stepper Steps definition
  const steps: StatusStep[] = [
    { label: "Uploaded", icon: FileText },
    { label: "Queued", icon: Clock },
    { label: "Printing", icon: Printer },
    { label: "Submitted", icon: CheckCircle2 },
  ];

  let activeIndex = 0;
  let showDeletedState = false;
  let showFailedState = false;

  if (job.status === "PENDING") {
    activeIndex = 1; // Queued
  } else if (job.status === "PRINTING") {
    activeIndex = 2; // Printing
  } else if (job.status === "PRINTED") {
    activeIndex = 3; // Completed
  } else if (job.status === "DELETED") {
    showDeletedState = true;
  } else if (job.status === "FAILED") {
    showFailedState = true;
  }

  const getStepStatus = (index: number): StepStatus => {
    if (index < activeIndex) return "complete";
    if (index === activeIndex) return "current";
    return "pending";
  };

  return (
    <PageContainer maxWidthClassName="max-w-xl">
      <div className="space-y-6">
        {/* Header Block */}
        <div className="flex justify-between items-center pb-4 border-b select-none font-sans">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-blue-600 dark:text-blue-450" />
            <span className="font-extrabold text-lg tracking-tight bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
              PrintSafe
            </span>
          </div>
          <div className="flex items-center gap-3">
            {sessionData?.session && (
              <div className="shrink-0 flex items-center gap-1.5">
                <span className="text-[10px] text-rose-605 font-extrabold uppercase tracking-wider">Time Left</span>
                <Clock className="h-3.5 w-3.5 text-rose-500 mr-0.5" />
                <SessionTimer
                  expiresAt={sessionData.session.expires_at}
                  initialServerTime={sessionData.serverTime}
                  onExpire={() => navigate("/expired", { replace: true })}
                />
              </div>
            )}
            <Badge variant="outline" className="text-xs font-bold bg-slate-50 border-slate-200 text-slate-650">
              #{job.session_id.substring(0, 8).toUpperCase()}
            </Badge>
          </div>
        </div>

        {/* Stepper Status Screen */}
        <Card className="border shadow-md overflow-hidden font-sans select-none">
          <CardHeader className="border-b bg-slate-50/50 dark:bg-slate-900/10 py-5">
            <div className="flex justify-between items-center">
              <h1 className="text-sm font-bold uppercase tracking-wider text-slate-400">
                Status: <span className="text-blue-600 dark:text-blue-450">{job.status === "PRINTED" ? "Submitted" : job.status}</span>
              </h1>
              <span className="text-[10px] text-slate-400 font-mono">
                Last Sync: {new Date(job.updated_at).toLocaleTimeString()}
              </span>
            </div>
          </CardHeader>

          <CardContent className="p-6 py-8 space-y-8">
            {showDeletedState || job.status === "PRINTED" ? (
              <div className="py-6 text-center space-y-6">
                <div className="mx-auto p-4 bg-emerald-100 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-450 rounded-full inline-flex shadow-inner">
                  <CheckCircle2 className="h-12 w-12" />
                </div>
                <div className="space-y-2 max-w-sm mx-auto">
                  <h2 className="text-2xl font-black text-slate-800 dark:text-slate-200">
                    {showDeletedState ? "Document removed from queue" : "Submitted to printer"}
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    {showDeletedState
                      ? "The document is no longer available in PrintSafe. File removal may still be pending."
                      : "The printer system accepted the submission. Check the printer for physical output. File removal may still be pending."}
                  </p>
                </div>
                <div className="pt-2">
                  <Link to="/">
                    <Button className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold py-2.5 rounded-xl shadow">
                      Done
                    </Button>
                  </Link>
                </div>
                <div className="text-[10px] text-slate-400 font-medium">
                  Thank you for using PrintSafe.
                </div>
              </div>
            ) : showFailedState ? (
              /* Figma 10 — Error State view */
              <div className="py-6 text-center space-y-6">
                <div className="mx-auto p-4 bg-rose-100 dark:bg-rose-950/20 text-rose-600 dark:text-rose-450 rounded-full inline-flex border border-rose-200">
                  <AlertTriangle className="h-12 w-12 animate-bounce" />
                </div>
                <div className="space-y-2 max-w-sm mx-auto">
                  <h2 className="text-2xl font-black text-rose-700 dark:text-rose-400">Print Failed!</h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    {job.failure_reason || "We couldn't print this document. Please try again or contact the shopkeeper."}
                  </p>
                </div>
                <div className="flex gap-3 pt-2">
                  <Button onClick={() => refetch()} className="flex-1 bg-slate-900 hover:bg-slate-800 text-white font-bold py-2.5 rounded-xl shadow">
                    Retry
                  </Button>
                  <Link to={`/session/${job.session_id}`} className="flex-1">
                    <Button variant="outline" className="w-full border-slate-200 text-slate-600 font-bold py-2.5 rounded-xl">
                      Back to Session
                    </Button>
                  </Link>
                </div>
                <div className="text-[10px] text-slate-400 font-medium">
                  If issues persist, contact the shop.
                </div>
              </div>
            ) : (
              /* Figma 4 — Horizontal Stepper view */
              <div className="space-y-8">
                {/* Horizontal Stepper Component */}
                <div className="flex items-center justify-between w-full relative px-2">
                  {/* Stepper connector line */}
                  <div className="absolute left-8 right-8 top-[18px] h-0.5 bg-slate-200 dark:bg-slate-800 -z-10" />
                  
                  {steps.map((step, index) => {
                    const Icon = step.icon;
                    const stepStatus = getStepStatus(index);

                    let circleStyle = "bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-900 dark:text-slate-700 dark:border-slate-800";
                    let labelStyle = "text-slate-400 dark:text-slate-600";

                    if (stepStatus === "complete") {
                      circleStyle = "bg-emerald-500 text-white border-emerald-500";
                      labelStyle = "text-emerald-600 dark:text-emerald-450 font-bold";
                    } else if (stepStatus === "current") {
                      circleStyle = "bg-blue-600 text-white border-blue-600 ring-4 ring-blue-100 dark:ring-blue-950";
                      labelStyle = "text-blue-600 dark:text-blue-450 font-black";
                    }

                    return (
                      <div key={step.label} className="flex flex-col items-center gap-2 relative z-10 flex-1">
                        <span className={`flex h-9 w-9 items-center justify-center rounded-full border text-xs font-semibold shrink-0 shadow-sm transition-all duration-300 ${circleStyle}`}>
                          {stepStatus === "complete" ? <CheckCircle2 className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                        </span>
                        <span className={`text-[10px] tracking-tight text-center ${labelStyle}`}>{step.label}</span>
                      </div>
                    );
                  })}
                </div>

                {/* Printer Mock Illustration Area */}
                <div className="flex flex-col items-center justify-center py-6 text-center space-y-4 border border-dashed rounded-xl bg-slate-50/50 dark:bg-slate-900/10">
                  <div className="p-6 bg-white dark:bg-slate-950 border rounded-full shadow-sm relative">
                    <Printer className={`h-14 w-14 text-blue-500 ${job.status === "PRINTING" ? "animate-bounce" : ""}`} />
                  </div>
                  <div className="space-y-1 px-4">
                    <h3 className="text-base font-extrabold text-slate-800 dark:text-slate-200">
                      {job.status === "PENDING" && "Your document is in the queue"}
                      {job.status === "PRINTING" && "Your document is being printed..."}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed mx-auto">
                      {job.status === "PENDING" && "Awaiting print execution by operator. Please wait."}
                      {job.status === "PRINTING" && "Please wait. The operator is sending your document to the physical printer."}
                    </p>
                  </div>
                </div>

                {/* Security alert strip */}
                <div className="text-center p-3.5 bg-blue-50/50 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/20 rounded-xl text-[10px] text-blue-700 dark:text-blue-400">
                  🛡️ PrintSafe schedules file removal after printing.
                </div>

                {/* Footer shop contact detail */}
                <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-semibold select-none pt-2 border-t">
                  <PhoneCall className="h-4 w-4 text-slate-400" />
                  <span>Need help? Contact the shop.</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
};
