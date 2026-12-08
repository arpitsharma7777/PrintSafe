import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageContainer } from "../components/shared/PageContainer";
import { SessionTimer } from "../components/shared/SessionTimer";
import { UploadDropzone } from "../components/shared/UploadDropzone";
import { Card, CardHeader, CardContent } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { apiClient } from "../lib/apiClient";
import { normalizeJob } from "../lib/normalizeJob";
import { clearCancellationGrant, readCancellationGrant } from "../lib/sessionCancellation";
import { useJobsBySession } from "../features/queue/api/jobs";
import type { ApiResponse, Session, RawJob, Job } from "../types";
import { Shield, Clock, FileText, CheckCircle2 } from "lucide-react";

export const SessionEntryPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [uploadedJob, setUploadedJob] = useState<Job | null>(null);
  const [shopName, setShopName] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const cancellationGrant = sessionId ? readCancellationGrant(sessionId) : null;

  const storedJobId = sessionId ? localStorage.getItem(`printsafe_job_${sessionId}`) : null;

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["session", sessionId, storedJobId],
    queryFn: async () => {
      const sessionResponse = await apiClient.get<
        ApiResponse<{ session: Session; serverTime?: string }>
      >(`/sessions/${sessionId}`);
      const session = sessionResponse.data.data.session;
      const serverTime = sessionResponse.data.data.serverTime || sessionResponse.headers.date;

      let restoredJob: Job | null = null;
      if (storedJobId) {
        try {
          const jobResponse = await apiClient.get<ApiResponse<{ job: RawJob }>>(
            `/jobs/${storedJobId}`
          );
          restoredJob = normalizeJob(jobResponse.data.data.job);
        } catch (e) {
          console.error("Failed to restore job from localStorage", e);
          if (sessionId) {
            localStorage.removeItem(`printsafe_job_${sessionId}`);
          }
        }
      }

      return {
        session,
        serverTime,
        restoredJob,
      };
    },
    enabled: !!sessionId,
    retry: false,
    staleTime: 30000,
  });

  const job = uploadedJob || data?.restoredJob;

  const { data: sessionJobs = [] } = useJobsBySession(sessionId);

  // Fetch shop name via session shop_id
  useEffect(() => {
    let cancelled = false;
    const loadShopName = async () => {
      if (!data?.session?.shop_id) return;
      try {
        const response = await apiClient.get<ApiResponse<{ shop: { name: string } }>>(
          `/shops/by-id/${data.session.shop_id}/profile`
        );
        if (!cancelled) setShopName(response.data.data.shop?.name || null);
      } catch {
        // Fallback: try common slug from env
        try {
          const slug = import.meta.env.VITE_DEFAULT_SHOP_SLUG || "abc-digital-prints";
          const fallback = await apiClient.get<ApiResponse<{ shop: { name: string } }>>(
            `/shops/${slug}/profile`
          );
          if (!cancelled) setShopName(fallback.data.data.shop?.name || null);
        } catch {
          if (!cancelled) setShopName("Print Shop");
        }
      }
    };
    loadShopName();
    return () => {
      cancelled = true;
    };
  }, [data?.session?.shop_id]);

  useEffect(() => {
    if (isError && error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 410) {
        if (sessionId) clearCancellationGrant(sessionId);
        navigate("/expired", { replace: true });
      } else {
        const msg =
          (error as { response?: { data?: { message?: string } } }).response?.data?.message ||
          "Session not found or closed.";
        navigate("/error", { state: { message: msg }, replace: true });
      }
    }
  }, [isError, error, navigate, sessionId]);

  useEffect(() => {
    if (data?.session) {
      const serverMs = data.serverTime ? new Date(data.serverTime).getTime() : Date.now();
      const drift = serverMs - Date.now();
      const adjustedNow = Date.now() + drift;
      const isExpired =
        data.session.status === "EXPIRED" ||
        new Date(data.session.expires_at).getTime() < adjustedNow;

      if (isExpired) {
        navigate("/expired", { replace: true });
      } else if (data.session.status === "CLOSED") {
        navigate("/error", {
          state: { message: "This print session has been closed by the operator." },
          replace: true,
        });
      }
    }
  }, [data, navigate]);

  if (isLoading) {
    return (
      <PageContainer>
        <Card className="border shadow-md animate-pulse">
          <CardHeader className="space-y-2">
            <div className="h-6 bg-slate-200 dark:bg-slate-800 rounded w-1/3" />
            <div className="h-4 bg-slate-100 dark:bg-slate-900 rounded w-2/3" />
          </CardHeader>
          <CardContent className="h-32 bg-slate-50 dark:bg-slate-900/50 rounded-b-xl" />
        </Card>
      </PageContainer>
    );
  }

  const session = data?.session;
  const serverTime = data?.serverTime;

  if (!session) return null;

  const handleSessionExpired = () => {
    navigate("/expired", { replace: true });
  };

  const handleCancelSession = async () => {
    if (!sessionId || !cancellationGrant || isCancelling) return;
    setIsCancelling(true);
    setCancelError(null);
    try {
      await apiClient.patch(`/sessions/${sessionId}/close`, null, {
        headers: { "X-PrintSafe-Cancel": cancellationGrant },
      });
      clearCancellationGrant(sessionId);
      localStorage.removeItem(`printsafe_job_${sessionId}`);
      queryClient.removeQueries({ queryKey: ["jobs", "session", sessionId] });
      queryClient.removeQueries({ queryKey: ["session", sessionId] });
      navigate("/expired", { replace: true });
    } catch {
      setCancelError("Could not cancel the session. Try again or ask the shop operator.");
    } finally {
      setIsCancelling(false);
    }
  };

  const fileSizeMb = job ? (job.file_size / (1024 * 1024)).toFixed(1) : "0";
  const pagesLabel = (n: number | null) => (n == null ? "—" : String(n));
  const displayJobs = job ? [job, ...sessionJobs.filter((j) => j.id !== job.id)] : sessionJobs;

  return (
    <PageContainer maxWidthClassName="max-w-xl">
      <div className="flex justify-between items-center pb-4 border-b mb-6 select-none font-sans">
        <div className="flex items-center gap-2">
          <Shield className="h-5 w-5 text-blue-600 dark:text-blue-450" />
          <span className="font-extrabold text-lg tracking-tight bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
            PrintSafe
          </span>
        </div>
        <div className="shrink-0 flex items-center gap-1">
          <Clock className="h-4 w-4 text-slate-400 mr-1" />
          <SessionTimer
            expiresAt={session.expires_at}
            initialServerTime={serverTime}
            onExpire={handleSessionExpired}
          />
        </div>
      </div>

      {job ? (
        <Card className="border shadow-md font-sans select-none overflow-hidden">
          <CardHeader className="text-center py-6 pb-2">
            <div className="mx-auto p-3 bg-emerald-100 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-400 rounded-full inline-flex mb-3 shadow-inner">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h1 className="text-xl font-black text-slate-800 dark:text-slate-200">
              File Uploaded Successfully!
            </h1>
          </CardHeader>

          <CardContent className="p-6 pt-2 space-y-6">
            <div className="flex items-center justify-between border rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/10">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-blue-50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-450 rounded-lg">
                  <FileText className="h-6 w-6" />
                </div>
                <div className="space-y-0.5 max-w-[200px] sm:max-w-[280px]">
                  <p className="font-bold text-sm truncate" title={job.file_name}>
                    {job.file_name}
                  </p>
                  <p className="text-[10px] text-slate-400 font-mono">
                    {pagesLabel(job.page_count)} Pages • PDF • {fileSizeMb} MB
                  </p>
                </div>
              </div>
            </div>

            <div className="border rounded-xl p-4 bg-slate-50 dark:bg-slate-900/50 space-y-2.5">
              <div className="flex justify-between items-center text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                <span>Preview</span>
                <span className="font-mono">1 / {pagesLabel(job.page_count)}</span>
              </div>
              <div className="aspect-[4/3] bg-white dark:bg-slate-950 border rounded-lg p-6 flex flex-col justify-between shadow-sm relative overflow-hidden select-none">
                <div className="space-y-3">
                  <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-1/3 mb-4" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-900 rounded w-full" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-900 rounded w-5/6" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-900 rounded w-4/5" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-900 rounded w-11/12" />
                  <div className="h-2.5 bg-slate-100 dark:bg-slate-900 rounded w-2/3" />
                </div>
                <div className="flex justify-between items-center text-[10px] text-slate-400 mt-6 border-t pt-2.5">
                  <span>PrintSafe Secure Document Transfer</span>
                  <span>Page 1 of {pagesLabel(job.page_count)}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <Button
                onClick={() => navigate(`/status/${job.id}`)}
                className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-bold py-2.5 rounded-xl shadow-sm"
              >
                View Print Status
              </Button>
              <Button
                variant="outline"
                onClick={handleCancelSession}
                disabled={!cancellationGrant || isCancelling}
                className="flex-1 border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/30 dark:text-rose-450 dark:hover:bg-rose-950/20 font-bold py-2.5 rounded-xl"
              >
                {isCancelling ? "Cancelling…" : "Cancel Session"}
              </Button>
            </div>

            {cancelError && <p role="alert" className="text-sm text-rose-600">{cancelError}</p>}
            {!cancellationGrant && (
              <p className="text-sm text-slate-500">Ask the shop operator to close a session opened elsewhere.</p>
            )}

            <div className="text-center p-3 bg-blue-50/50 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/20 rounded-xl text-[10px] text-blue-700 dark:text-blue-400">
              PrintSafe schedules file removal after printing or when the session ends.
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card className="border shadow-md font-sans overflow-hidden">
          <div className="p-6 border-b space-y-1.5 select-none bg-slate-50/50 dark:bg-slate-900/10">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-bold">
              Connected to
            </span>
            <h2 className="text-2xl font-black text-slate-800 dark:text-slate-100">
              {shopName || "Print Shop"}
            </h2>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2">
              <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-405 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded">
                Session ID: #{session.id.substring(0, 8).toUpperCase()}
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 px-2.5 py-1 rounded-full border border-emerald-100 dark:border-emerald-900/30 font-bold">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping" />
                Secure Session
              </span>
            </div>
          </div>

          <CardContent className="p-6 space-y-6">
            <UploadDropzone
              key={session.id}
              sessionId={session.id}
              onUploadSuccess={(newJob) => {
                if (sessionId) {
                  localStorage.setItem(`printsafe_job_${sessionId}`, newJob.id);
                }
                setUploadedJob(newJob);
                queryClient.invalidateQueries({ queryKey: ["jobs", "session", sessionId] });
              }}
            />

            <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider">
                Uploaded Files ({displayJobs.length})
              </h3>
              {displayJobs.length === 0 ? (
                <div className="text-center py-5 border border-dashed rounded-xl bg-slate-50/50 dark:bg-slate-900/5 text-slate-400 text-xs font-semibold">
                  No files uploaded yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {displayJobs.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between border rounded-xl px-3 py-2 bg-white dark:bg-slate-900"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                        <span className="text-xs font-bold truncate">{item.file_name}</span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0 ml-2">
                        {pagesLabel(item.page_count)}p
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="text-center p-4 bg-emerald-50/30 dark:bg-emerald-950/10 border border-emerald-100 dark:border-emerald-900/20 rounded-xl text-[10px] text-emerald-700 dark:text-emerald-450 leading-relaxed select-none">
              PrintSafe schedules file removal after printing or when the session ends.
            </div>
          </CardContent>
        </Card>
      )}
    </PageContainer>
  );
};
