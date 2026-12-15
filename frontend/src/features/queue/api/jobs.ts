import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiClient } from "../../../lib/apiClient";
import { useAuthStore } from "../../../store/authStore";
import { useSocket } from "../../../sockets/socketContext";
import { normalizeJob } from "../../../lib/normalizeJob";
import type { ApiResponse, Job, RawJob } from "../../../types";

export interface HistoryJobRow extends Job {
  printed_at?: string | null;
  deleted_at?: string | null;
  failed_at?: string | null;
}

export const useJobs = (shopId: string | undefined) => {
  return useQuery<Job[]>({
    queryKey: ["jobs", shopId],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ jobs: RawJob[] }>>(
        "/jobs",
        shopId ? { params: { shopId } } : undefined
      );
      return response.data.data.jobs.map(normalizeJob);
    },
    enabled: !!shopId,
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
  });
};

export const useJobsBySession = (sessionId: string | undefined) => {
  return useQuery<Job[]>({
    queryKey: ["jobs", "session", sessionId],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ jobs: RawJob[] }>>(
        `/jobs/session/${sessionId}`
      );
      return response.data.data.jobs.map(normalizeJob);
    },
    enabled: !!sessionId,
  });
};

export interface HistoryFilters {
  status?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export const useJobHistory = (shopId: string | undefined, filters: HistoryFilters = {}) => {
  return useQuery<{
    jobs: HistoryJobRow[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>({
    queryKey: ["jobs", "history", shopId, filters],
    queryFn: async () => {
      const response = await apiClient.get<
        ApiResponse<{
          jobs: RawJob[];
          pagination: { page: number; limit: number; total: number; totalPages: number };
        }>
      >("/jobs/history", {
        params: {
          shopId,
          status: filters.status,
          from: filters.from,
          to: filters.to,
          search: filters.search,
          page: filters.page || 1,
          limit: filters.limit || 20,
        },
      });
      const data = response.data.data;
      return {
        jobs: data.jobs.map((job) => ({
          ...normalizeJob(job),
          printed_at: job.printed_at,
          deleted_at: job.deleted_at,
          failed_at: job.failed_at,
        })) as HistoryJobRow[],
        pagination: data.pagination,
      };
    },
    enabled: !!shopId,
  });
};

export interface PrintOptions {
  copies: number;
  pageRange: string;
}

export interface PrintJobInput extends PrintOptions {
  jobId: string;
  printerName: string;
}

export const usePrintJob = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, printerName, copies, pageRange }: PrintJobInput) => {
      const response = await apiClient.patch<ApiResponse<{ job: RawJob }>>(`/jobs/${jobId}/print`, {
        printerName,
        copies,
        pageRange,
      });
      return normalizeJob(response.data.data.job);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
};

export interface DiscoveredPrinter {
  name: string;
  status: string;
}

export const helperPath = "/windows-print-helper";
export const helperStatusKey = (operatorId?: string) => ["windows-print-helper", operatorId];
export const helperPrinterKey = (operatorId?: string) => "printsafe:helper-printer:" + operatorId;
export function useWindowsHelper(enabled: boolean) {
  const operatorId = useAuthStore(state => state.session?.operator.id);
  const { socket, status } = useSocket();
  const cache = useQueryClient();
  useEffect(() => {
    if (!enabled || !operatorId || !socket) return;
    const refresh = () => void cache.invalidateQueries({ queryKey: helperStatusKey(operatorId) });
    socket.on("helper:changed", refresh);
    socket.on("connect", refresh);
    return () => {
      socket.off("helper:changed", refresh);
      socket.off("connect", refresh);
    };
  }, [cache, enabled, operatorId, socket]);
  return useQuery({
    queryKey: helperStatusKey(operatorId),
    enabled: enabled && !!operatorId,
    queryFn: async ({ signal }) => (await apiClient.get<ApiResponse<{ online: boolean; paired: boolean; printers: string[] }>>(
      helperPath, { signal })).data.data,
    // A silent helper sends no disconnect event on a network loss. Keep a
    // reconciliation poll even when website socket events are available.
    refetchInterval: query => !enabled ? false : status !== "connected" ? 10000
      : query.state.data?.online ? 15000 : 30000,
    retry: false,
  });
}

export const usePrinters = () => {
  return useQuery({
    queryKey: ["printers"],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ printers: DiscoveredPrinter[]; printingEnabled: boolean; browserPrintingEnabled: boolean; windowsHelperEnabled?: boolean }>>(
        "/printers"
      );
      return response.data.data;
    },
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });
};

export const useDeleteJob = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (jobId: string) => {
      const response = await apiClient.patch<ApiResponse<{ job: RawJob }>>(
        `/jobs/${jobId}/delete`
      );
      return normalizeJob(response.data.data.job);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
};

export const useJob = (jobId: string | undefined) => {
  return useQuery<Job>({
    queryKey: ["job", jobId],
    queryFn: async () => {
      if (!jobId) throw new Error("Job ID is required");
      const response = await apiClient.get<ApiResponse<{ job: RawJob }>>(`/jobs/${jobId}`);
      return normalizeJob(response.data.data.job);
    },
    enabled: !!jobId,
    refetchInterval: query => {
      const status = query.state.data?.status;
      if (status === "DELETED") return false;
      return status === "PRINTED" ? 30_000 : 5_000;
    },
    refetchOnWindowFocus: true,
  });
};
