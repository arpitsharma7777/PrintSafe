import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Button } from "../../../components/ui/button";
import { apiClient } from "../../../lib/apiClient";
import { useAuthStore } from "../../../store/authStore";
import type { ApiResponse } from "../../../types";
import { helperPath, helperPrinterKey, helperStatusKey, useWindowsHelper } from "../api/jobs";

const installer = "https://github.com/arpitsharma7777/PrintSafe/releases/download/windows-helper-v1.0.0/PrintSafe-Helper-Setup.exe";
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
    mutationFn: async (kind: "generate" | "disconnect") => {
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
      setNotice(value ? "Paste the code into PrintSafe Helper and click Connect." : "Helper disconnected. Generate a new code to reconnect.");
      void cache.invalidateQueries({ queryKey: helperStatusKey(operatorId) });
    },
    onError: e => setNotice(isAxiosError(e) ? e.response?.data?.message || "Could not update helper pairing." : "Could not update helper pairing."),
  });
  const status = helper.isError ? "Cannot reach the helper status service." : helper.isPending ? "Checking helper connection…"
    : helper.data?.online ? helper.data.printers.length ? "Connected" : "Connected. No supported printers detected."
      : helper.data?.paired ? "Disconnected. Open PrintSafe Helper on your Windows PC."
        : "No helper paired.";
  const printers = helper.data?.online ? helper.data.printers : [];

  return <section className="space-y-3 rounded-xl border p-4 text-sm" aria-label="Windows printer setup">
    <h2 className="font-semibold">Windows printer setup</h2>
    <p role="status">{status}</p>
    <ol className="list-decimal space-y-1 pl-5">
      <li>Download and open the installer on the Windows PC connected to your printers.</li>
      <li>Generate a pairing code and copy it.</li>
      <li>In PrintSafe Helper, click <strong>Paste Code</strong>, then <strong>Connect</strong>.</li>
    </ol>
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline"><a href={installer}>Download PrintSafe Helper</a></Button>
      <Button type="button" disabled={action.isPending} onClick={() => action.mutate("generate")}>Generate Pairing Code</Button>
      {helper.data?.paired && <Button type="button" variant="outline" disabled={action.isPending}
        onClick={() => action.mutate("disconnect")}>Disconnect helper</Button>}
    </div>
    <p className="text-xs text-slate-500">The unsigned x64 installer may trigger a Windows warning. Download it from this page or the official release.</p>
    {ticket && seconds > 0 && <div className="flex flex-wrap items-center gap-2">
      <code className="select-all break-all rounded bg-muted px-2 py-1">{ticket.code}</code>
      <Button size="sm" variant="outline" onClick={async () => {
        if (performance.now() >= ticket.deadline) return;
        try { await navigator.clipboard.writeText(ticket.code); setNotice("Pairing code copied."); }
        catch { setNotice("Clipboard unavailable. Select and copy the displayed code."); }
      }}>Copy Code</Button>
      <span aria-label="Time until code expires">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>}
    {ticket && !seconds && <p>Code expired. Generate another one.</p>}
    {printers.length > 0 && <label className="block max-w-sm space-y-1">
      <span>Printer for PDF Preview</span>
      <select className="block w-full rounded border bg-transparent p-2" value={printers.includes(preferred) ? preferred : ""}
        onChange={event => {
          const value = event.target.value;
          setPreferred(value);
          try { localStorage.setItem(helperPrinterKey(operatorId), value); } catch { setNotice("Could not save printer selection in this browser."); }
        }}>
        <option value="">Choose in PDF Preview</option>
        {printers.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
