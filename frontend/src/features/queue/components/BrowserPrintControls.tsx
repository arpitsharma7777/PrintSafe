import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "../../../components/ui/button";
import { apiClient } from "../../../lib/apiClient";
import type { ApiResponse } from "../../../types";

interface Attempt {
  id: string;
  can_confirm: boolean;
}

type Outcome = "OPERATOR_CONFIRMED_PRINTED" | "OPERATOR_CONFIRMED_CANCELLED";

export function BrowserPrintControls({ jobId, canStart }: { jobId: string; canStart: boolean }) {
  const url = `/jobs/${jobId}/browser-print`;
  const queryClient = useQueryClient();
  const { data: attempt, isPending, isError, refetch } = useQuery({
    queryKey: ["browser-print", jobId],
    queryFn: async ({ signal }) => {
      const response = await apiClient.get<ApiResponse<{ attempt: Attempt | null }>>(url, { signal });
      return response.data.data.attempt;
    },
    retry: false,
  });
  const printWindow = useRef<Window | null>(null);
  const objectUrl = useRef<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function releaseDocument() {
    printWindow.current?.close();
    printWindow.current = null;
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
  }

  useEffect(() => () => {
    operation.current?.abort();
    releaseDocument();
  }, []);

  async function run(action: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    const controller = new AbortController();
    operation.current = controller;
    try {
      await action(controller.signal);
    } catch {
      if (!controller.signal.aborted) setMessage(failure);
    } finally {
      if (!controller.signal.aborted) {
        await refetch();
        setBusy(false);
      }
      operation.current = null;
      active.current = false;
    }
  }

  function openDocument() {
    if (active.current || attempt !== null || !canStart) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      setMessage("Allow pop-ups for PrintSafe, then try again.");
      return;
    }
    tab.opener = null;
    tab.document.body.textContent = "Loading the authorized PDF…";
    printWindow.current = tab;
    void run(async signal => {
      try {
        const { data } = await apiClient.post<Blob>(url, {}, { responseType: "blob", signal });
        if (tab.closed || signal.aborted || data.type !== "application/pdf") throw new Error("PDF window unavailable");
        objectUrl.current = URL.createObjectURL(data);
        tab.location.replace(objectUrl.current);
      } catch (error) {
        releaseDocument();
        throw error;
      }
    }, "The print PDF could not be opened. Check the recorded attempt before trying again.");
  }

  function confirm(outcome: Outcome) {
    if (!attempt?.can_confirm || active.current) return;
    releaseDocument();
    void run(async signal => {
      await apiClient.patch(`${url}/${attempt.id}`, { outcome }, { signal });
      await queryClient.invalidateQueries({ queryKey: ["jobs"] });
      if (!signal.aborted) setMessage(outcome === "OPERATOR_CONFIRMED_PRINTED" ? "Print completion recorded." : "Cancellation recorded.");
    }, "The outcome could not be confirmed. Check the attempt status before taking another action.");
  }

  return (
    <div className="space-y-3 border-t pt-4 text-xs text-slate-600 dark:text-slate-300">
      {isError ? (
        <Button variant="outline" disabled={busy} onClick={() => void refetch()}>Check print status</Button>
      ) : isPending ? (
        <p role="status">Checking print status…</p>
      ) : attempt ? (
        <>
          <p>Print outcome pending. Use the PDF viewer’s Print button and choose the printer, page range, and copies there. Check the physical output before confirming.</p>
          {attempt.can_confirm ? (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => confirm("OPERATOR_CONFIRMED_PRINTED")}>Confirm printed</Button>
              <Button variant="outline" disabled={busy} onClick={() => confirm("OPERATOR_CONFIRMED_CANCELLED")}>Cancelled, no pages printed</Button>
              <p>If any pages may have printed or remain queued, leave the attempt pending.</p>
            </div>
          ) : <p>The operator who started this attempt must confirm its outcome.</p>}
        </>
      ) : canStart && (
        <>
          <p>Your browser controls the printer, pages, and copies. The next tab opens the PDF. Use its Print button to open the system dialog.</p>
          <Button onClick={openDocument} disabled={busy}>Open PDF for printing</Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
