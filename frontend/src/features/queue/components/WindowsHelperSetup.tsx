import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Download, Printer, RefreshCw } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { apiClient } from "../../../lib/apiClient";
import { useAuthStore } from "../../../store/authStore";
import type { ApiResponse } from "../../../types";
import { helperPath, helperPrinterKey, helperStatusKey, useWindowsHelper } from "../api/jobs";

const installer = "https://github.com/arpitsharma7777/PrintSafe/releases/download/windows-helper-v1.1.0/PrintSafe-Helper-Setup.exe";
type Ticket = { code: string; validForSeconds: number };

export function WindowsHelperSetup() {
  const operatorId = useAuthStore(state => state.session?.operator.id);
  const helper = useWindowsHelper(true);
  const cache = useQueryClient();
  const [ticket, setTicket] = useState<{ code: string; deadline: number }>();
  const [now, setNow] = useState(() => performance.now());
  const [notice, setNotice] = useState("");
  const [preferred, setPreferred] = useState(() => {
    try { return localStorage.getItem(helperPrinterKey(operatorId)) ?? ""; } catch { return ""; }
  });
  const seconds = ticket ? Math.max(0, Math.ceil((ticket.deadline - now) / 1000)) : 0;
  useEffect(() => {
    if (!ticket) return;
    const timer = window.setInterval(() => setNow(performance.now()), 500);
    return () => window.clearInterval(timer);
  }, [ticket]);

  const action = useMutation({
    mutationFn: async (kind: "generate" | "reconnect" | "disconnect") => {
      if (kind === "disconnect") {
        await apiClient.delete(helperPath + "/pair");
        return;
      }
      const requestedAt = performance.now();
      const { data } = await apiClient.post<ApiResponse<Ticket>>(helperPath + "/pairing-code");
      return { code: data.data.code, deadline: requestedAt + data.data.validForSeconds * 1000 };
    },
    onSuccess: (value) => {
      setNow(performance.now());
      setTicket(value);
      setNotice(value ? "" : "Helper disconnected. Generate a new code to reconnect.");
      void cache.invalidateQueries({ queryKey: helperStatusKey(operatorId) });
    },
    onError: (e, kind) => {
      if (kind === "disconnect") {
        setNotice("Disconnection was not confirmed. Check the connection or try again.");
        void cache.invalidateQueries({ queryKey: helperStatusKey(operatorId) });
      } else setNotice(isAxiosError(e) ? e.response?.data?.message || "Could not create a pairing code." : "Could not create a pairing code.");
    },
  });
  const online = helper.data?.online === true;
  const paired = helper.data?.paired === true;
  const status = action.isPending && action.variables === "disconnect" ? "Disconnecting helper…"
    : helper.isError ? "Connection status unavailable" : helper.isPending ? "Checking connection…"
    : online ? "Helper connected" : paired ? "Helper temporarily offline" : ticket && seconds > 0
      ? "Waiting for the helper to connect" : "Helper disconnected";
  const printers = helper.data?.printers ?? [];
  const showCode = ticket && (!online || action.variables === "reconnect");

  return <div className="overflow-hidden rounded-xl border bg-card text-sm shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4 sm:px-6">
      <p role="status" className="flex items-center gap-2 font-semibold">
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${online && !helper.isError ? "bg-blue-500" : "bg-slate-400"}`} />
        {status}
      </p>
      <Button type="button" variant="outline" size="sm" disabled={helper.isFetching} onClick={() => void helper.refetch()}>
        <RefreshCw aria-hidden="true" className="h-4 w-4" />
        {online ? "Refresh printers" : "Check connection"}
      </Button>
    </div>
    <div className="space-y-5 px-4 py-5 sm:px-6">
      {online ? <>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <h3 className="font-semibold">Detected printers</h3>
            {printers.length ? <ul className="divide-y rounded-lg border">
              {printers.map(name => <li key={name} className="flex min-w-0 items-center gap-2 px-3 py-2.5">
                <Printer aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                <span className="break-all">{name}</span>
              </li>)}
            </ul> : <p className="text-muted-foreground">No printers detected. Check that Windows can see your printer, then refresh.</p>}
          </div>
          <label className="block min-w-0 space-y-2">
            <span className="font-semibold">Default printer</span>
            <select className="block h-9 w-full rounded-lg border bg-background px-3 disabled:opacity-60"
              disabled={!printers.length} value={printers.includes(preferred) ? preferred : ""}
              onChange={event => {
                const value = event.target.value;
                setPreferred(value);
                try {
                  localStorage.setItem(helperPrinterKey(operatorId), value);
                  setNotice(value ? "Default printer saved." : "Default printer cleared.");
                } catch { setNotice("Could not save the default printer in this browser."); }
              }}>
              <option value="">Choose in PDF Preview</option>
              {printers.map(name => <option key={name}>{name}</option>)}
            </select>
            <span className="block text-xs text-muted-foreground">Used as your initial selection in PDF Preview.</span>
          </label>
        </div>
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <Button type="button" variant="outline" disabled={action.isPending}
            onClick={() => action.mutate("reconnect")}>Reconnect helper</Button>
          <Button type="button" variant="outline" disabled={action.isPending}
            onClick={() => action.mutate("disconnect")}>Disconnect Helper</Button>
        </div>
      </> : !helper.isPending && <>
        {paired && <p className="text-muted-foreground">Open PrintSafe Helper on the paired PC. It reconnects automatically when online.</p>}
        <ol className="list-decimal space-y-4 pl-5 marker:font-semibold marker:text-primary">
          <li className="space-y-2">
            <p>Install the helper on the Windows PC connected to your printers.</p>
            <Button asChild variant="outline">
              <a href={installer}><Download aria-hidden="true" className="h-4 w-4" />Download PrintSafe Helper</a>
            </Button>
            <p className="text-xs text-muted-foreground">Windows may warn you before opening the unsigned x64 installer.</p>
          </li>
          <li className="space-y-2">
            <p>Generate and copy a pairing code.</p>
            <Button type="button" disabled={action.isPending} onClick={() => action.mutate("generate")}>Generate Pairing Code</Button>
          </li>
          <li>In PrintSafe Helper, click <strong>Paste Code</strong>, then <strong>Connect</strong>.</li>
        </ol>
        {paired && <Button type="button" variant="outline" disabled={action.isPending}
          onClick={() => action.mutate("disconnect")}>Disconnect Helper</Button>}
      </>}
      {showCode && <div className="space-y-2 rounded-lg border bg-blue-50/60 p-3 dark:bg-blue-950/20">
        {online && <p>Paste the new code into the helper and click Connect. This replaces the current connection when the code is used.</p>}
        {seconds > 0 ? <div className="flex flex-wrap items-center gap-2">
          <code className="select-all break-all rounded bg-background px-2 py-1">{ticket.code}</code>
          <Button type="button" size="sm" variant="outline" onClick={async () => {
            if (performance.now() >= ticket.deadline) return;
            try { await navigator.clipboard.writeText(ticket.code); setNotice("Pairing code copied."); }
            catch { setNotice("Clipboard unavailable. Select and copy the displayed code."); }
          }}>Copy Code</Button>
          <span className="text-xs tabular-nums text-muted-foreground">Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
        </div> : <p>Code expired. Generate another one.</p>}
      </div>}
      {notice && <p role="status" className="text-muted-foreground">{notice}</p>}
    </div>
  </div>;
}
