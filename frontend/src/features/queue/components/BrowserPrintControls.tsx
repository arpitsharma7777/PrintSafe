import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Link } from "react-router-dom";
import { Button } from "../../../components/ui/button";
import { apiClient } from "../../../lib/apiClient";
import { useAuthStore } from "../../../store/authStore";
import { useUiStore } from "../../../store/uiStore";
import type { ApiResponse } from "../../../types";
import { useWindowsHelper, helperPrinterKey, type PrintOptions } from "../api/jobs";

interface Attempt {
  id: string;
  can_confirm: boolean;
  helper_state?: "QUEUED" | "DISPATCHING" | "ACCEPTED" | "NOT_SUBMITTED" | "REVIEW" | null;
  queue_expired?: boolean;
  claim_stale?: boolean;
}

type Outcome = "OPERATOR_CONFIRMED_PRINTED" | "OPERATOR_CONFIRMED_CANCELLED";

function directStatus(attempt: Attempt) {
  switch (attempt.helper_state) {
    case "QUEUED":
      return attempt.queue_expired ? "The helper did not collect this request. Cancel this attempt before trying again."
        : "Waiting for the Windows helper. Check that it is running and the selected printer is available.";
    case "NOT_SUBMITTED": return "The helper did not submit this request. Check the printer before trying again.";
    case "ACCEPTED": return "The print adapter accepted the request. Check the physical output before confirming.";
    case "REVIEW": return "Submission is uncertain. Check the Windows print queue and physical output. Avoid printing again.";
    case "DISPATCHING":
      return attempt.claim_stale ? "No submission result was received. Check the Windows print queue and physical output. Avoid printing again."
        : "The helper has collected this request. Waiting for its submission result.";
    default: return "Check the physical output before confirming.";
  }
}

export function BrowserPrintControls({ jobId, canStart, directOptions }: {
  jobId: string;
  canStart: boolean;
  directOptions?: () => PrintOptions | undefined;
}) {
  const url = `/jobs/${jobId}/browser-print`;
  const queryClient = useQueryClient();
  const operatorId = useAuthStore(state => state.session?.operator.id);
  const setActivePreviewJobId = useUiStore(state => state.setActivePreviewJobId);
  const { data: attempt, isPending, isError, refetch } = useQuery({
    queryKey: ["browser-print", operatorId, jobId],
    queryFn: async ({ signal }) => {
      const response = await apiClient.get<ApiResponse<{ attempt: Attempt | null }>>(url, { signal });
      return response.data.data.attempt;
    },
    retry: false,
    refetchInterval: directOptions ? 10000 : false,
  });
  const helper = useWindowsHelper(!!directOptions);
  const [selectedPrinter, setPrinter] = useState(() => {
    try { return localStorage.getItem(helperPrinterKey(operatorId)) ?? ""; } catch { return ""; }
  });
  const printer = helper.data?.printers.includes(selectedPrinter) ? selectedPrinter : "";
  const [color, setColor] = useState("default");
  const printWindow = useRef<Window | null>(null);
  const objectUrl = useRef<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const directAttempt = !!attempt?.helper_state;
  const canConfirmPrinted = !directAttempt || attempt.helper_state === "ACCEPTED" ||
    attempt.helper_state === "REVIEW" || (attempt.helper_state === "DISPATCHING" && attempt.claim_stale);
  const canConfirmCancelled = !directAttempt || attempt.helper_state === "NOT_SUBMITTED" ||
    (attempt.helper_state === "QUEUED" && attempt.queue_expired);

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
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(directOptions && isAxiosError(error) ? error.response?.data?.message || failure : failure);
      }
    } finally {
      if (!controller.signal.aborted) {
        await refetch();
        setBusy(false);
      }
      operation.current = null;
      active.current = false;
    }
  }

  function sendDirect() {
    if (!canStart || attempt !== null || !helper.data?.online || !helper.data.printers.includes(printer)) return;
    const options = directOptions?.();
    if (!options) return;
    void run(async signal => {
      await apiClient.post(`/jobs/${jobId}/windows-print`, { ...options, printerName: printer, color }, { signal });
      if (!signal.aborted) setMessage("Request sent to the Windows helper.");
    }, "Could not confirm this request. Check the recorded attempt before trying again.");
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
          <p>{directAttempt ? directStatus(attempt) : "Print outcome pending. Check the physical output before confirming."}</p>
          {attempt.can_confirm ? (
            <div className="flex flex-wrap gap-2">
              {canConfirmPrinted && <Button disabled={busy} onClick={() => confirm("OPERATOR_CONFIRMED_PRINTED")}>Confirm printed</Button>}
              {canConfirmCancelled && <Button variant="outline" disabled={busy} onClick={() => confirm("OPERATOR_CONFIRMED_CANCELLED")}>Cancelled, no pages printed</Button>}
              <p>If any pages may have printed or remain queued, leave the attempt pending.</p>
            </div>
          ) : <p>The operator who started this attempt must confirm its outcome.</p>}
        </>
      ) : directOptions ? (
        <>
          {!helper.data?.online && <p role="status">{helper.isError ? "Could not check the Windows helper."
            : helper.data?.paired ? "Windows helper offline. Start it on the computer connected to your printers."
            : "Install and pair the Windows helper on the Printers page."}</p>}
          {!helper.data?.online && <Link to="?view=printers" onClick={() => setActivePreviewJobId(null)}
            className="underline">Open Printers</Link>}
          {helper.data?.online && !helper.data.printers.length && <p role="status">No Windows printers detected.</p>}
          {helper.data?.online && helper.data.printers.length > 0 && <label className="block space-y-1">
            <span>Printer</span>
            <select value={printer} onChange={event => setPrinter(event.target.value)} className="block w-full rounded border bg-transparent p-2">
              <option value="">Select a Windows printer</option>
              {helper.data.printers.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
          {helper.data?.online && helper.data.printers.length > 0 && <label className="block space-y-1">
            <span>Color</span>
            <select value={color} onChange={event => setColor(event.target.value)} className="block w-full rounded border bg-transparent p-2">
              <option value="default">Printer default</option>
              <option value="color">Color</option>
              <option value="monochrome">Black and white</option>
            </select>
          </label>}
          <Button disabled={busy || !canStart || !helper.data?.online || !helper.data.printers.includes(printer)} onClick={sendDirect}>Print</Button>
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
