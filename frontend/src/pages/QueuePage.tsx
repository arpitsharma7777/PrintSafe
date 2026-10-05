import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useJobs, usePrintJob, useDeleteJob, usePrinters } from "../features/queue/api/jobs";
import { useShopProfile, useUpdateShopSettings } from "../features/shop/api/shop";
import { useQueueSocket } from "../features/queue/hooks/useQueueSocket";
import { QueueStats } from "../features/queue/components/QueueStats";
import { JobTable } from "../features/queue/components/JobTable";
import { PdfPreviewDialog } from "../features/queue/components/PdfPreviewDialog";
import { HistoryView } from "../features/queue/components/HistoryView";
import { SettingsView } from "../features/queue/components/SettingsView";
import { useSocket } from "../sockets/socketContext";
import { useAuthStore } from "../store/authStore";
import { useShopStore } from "../store/shopStore";
import type { Job } from "../types";
import {
  RefreshCw,
  AlertTriangle,
  LayoutDashboard,
  QrCode,
  History,
  BarChart3,
  Settings,
  LogOut,
  Printer,
  CheckCircle2,
  Copy,
  Check,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "../components/ui/dialog";

export const QueuePage: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { status, joinShop } = useSocket();

  const operator = useAuthStore((s) => s.operator);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const authShop = useAuthStore((s) => s.shop);
  const setShopContext = useShopStore((s) => s.setShopContext);

  const shopSlug =
    (typeof window !== "undefined"
      ? window.location.pathname.split("/").filter(Boolean).pop()
      : null) ||
    authShop?.slug ||
    import.meta.env.VITE_DEFAULT_SHOP_SLUG ||
    "abc-digital-prints";

  const { data: shop, isLoading: shopLoading } = useShopProfile(shopSlug);
  const updateSettings = useUpdateShopSettings(shopSlug);

  useEffect(() => {
    if (shop) {
      setShopContext(shop.slug, shop);
      if (shop.id) joinShop(shop.id);
    }
  }, [shop, setShopContext, joinShop]);

  useQueueSocket(shop?.id);

  const { data: jobs = [], isLoading, isError, error, refetch } = useJobs(shop?.id);
  const printMutation = usePrintJob();
  const deleteMutation = useDeleteJob();
  const { data: printers = [] } = usePrinters();

  const [sidebarTab, setSidebarTab] = useState<
    "dashboard" | "qrcode" | "history" | "analytics" | "settings"
  >("dashboard");

  const [printingJob, setPrintingJob] = useState<Job | null>(null);
  const [printProgress, setPrintProgress] = useState(0);
  const [showCompletedScreen, setShowCompletedScreen] = useState(false);
  const [deleteJobId, setDeleteJobId] = useState<string | null>(null);
  const [printOptions, setPrintOptions] = useState<{ copies: number; pageRange: string }>({
    copies: 1,
    pageRange: "all",
  });

  const [selectedPrinter, setSelectedPrinter] = useState<string>(() => {
    return localStorage.getItem("printsafe:preferred_printer") || "";
  });

  const preferredPrinter = shop?.settings?.preferredPrinter || "";

  const effectivePrinter = (() => {
    if (
      selectedPrinter &&
      (printers.length === 0 || printers.some((p) => p.name === selectedPrinter))
    ) {
      return selectedPrinter;
    }
    if (preferredPrinter && printers.some((p) => p.name === preferredPrinter)) {
      return preferredPrinter;
    }
    return (
      printers.find((p) => p.status === "DEFAULT")?.name ||
      printers[0]?.name ||
      selectedPrinter ||
      ""
    );
  })();

  const handlePrinterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value;
    setSelectedPrinter(value);
    localStorage.setItem("printsafe:preferred_printer", value);
    if (shopSlug) {
      updateSettings.mutate({ preferredPrinter: value });
    }
  };

  const [copiedLink, setCopiedLink] = useState(false);

  const statusMap = {
    connected: {
      text: "Online",
      color: "bg-emerald-50 text-emerald-700 border-emerald-250 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-900/30",
      dot: "bg-emerald-500 animate-pulse",
    },
    reconnecting: {
      text: "Reconnecting...",
      color: "bg-amber-50 text-amber-700 border-amber-250 animate-pulse dark:bg-amber-950/20 dark:text-amber-400 dark:border-amber-900/30",
      dot: "bg-amber-500 animate-ping",
    },
    disconnected: {
      text: "Offline",
      color: "bg-rose-50 text-rose-700 border-rose-250 dark:bg-rose-950/20 dark:text-rose-400 dark:border-rose-900/30",
      dot: "bg-rose-500",
    },
  };

  const connection = statusMap[status] || statusMap.disconnected;

  const handlePrint = (jobId: string, options?: { copies?: number; pageRange?: string }) => {
    if (!effectivePrinter) {
      alert("Please select a printer from the header before printing.");
      return;
    }

    const targetJob = jobs.find((j) => j.id === jobId);
    if (!targetJob) return;

    const copies = options?.copies ?? printOptions.copies ?? 1;
    const pageRange = options?.pageRange ?? printOptions.pageRange ?? "all";

    setPrintingJob(targetJob);
    setPrintProgress(50);
    setShowCompletedScreen(false);

    printMutation.mutate(
      { jobId, printerName: effectivePrinter, copies, pageRange },
      {
        onSuccess: () => {
          setPrintProgress(100);
          setShowCompletedScreen(true);
        },
        onError: (err: unknown) => {
          setPrintingJob(null);
          const axiosError = err as {
            response?: { data?: { message?: string } };
            message?: string;
          };
          const errMsg =
            axiosError.response?.data?.message || axiosError.message || "Unknown error";
          alert(`Print job failed: ${errMsg}`);
        },
      }
    );
  };

  const handleDelete = (jobId: string) => {
    setDeleteJobId(jobId);
  };

  const isActionLoading = printMutation.isPending || deleteMutation.isPending;

  const backendBaseUrl = (import.meta.env.VITE_WS_URL || "http://localhost:5000").replace(/\/$/, "");
  // Customer QR should point at backend public redirect which creates a session
  const customerLink = `${backendBaseUrl}/s/${shopSlug}`;
  const qrImageUrl = `${backendBaseUrl}/api/shops/${shopSlug}/qr`;

  const handleCopyLink = () => {
    if (customerLink) {
      navigator.clipboard.writeText(customerLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleLogout = async () => {
    await useAuthStore.getState().logout();
    clearAuth();
    navigate("/login");
  };

  const operatorName = operator?.name || operator?.email || "Operator";
  const shopName = shop?.name || authShop?.name || "PrintSafe Shop";
  const pagesLabel = (n: number | null) => (n == null ? "—" : String(n));

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex font-sans">
      <aside className="w-64 border-r bg-white dark:bg-slate-900 flex flex-col justify-between shrink-0 select-none">
        <div className="space-y-6 py-5">
          <div className="px-6 flex items-center gap-2">
            <CheckCircle2 className="h-6 w-6 text-blue-600 dark:text-blue-450" />
            <span className="font-extrabold text-lg tracking-tight bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
              PrintSafe
            </span>
          </div>

          <nav className="space-y-1 px-4">
            {(
              [
                ["dashboard", "Dashboard", LayoutDashboard],
                ["qrcode", "QR Code", QrCode],
                ["history", "History", History],
                ["settings", "Settings", Settings],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => setSidebarTab(id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-bold transition-all duration-200 ${
                  sidebarTab === id
                    ? "bg-blue-50 text-blue-600 dark:bg-blue-950/20 dark:text-blue-400"
                    : "text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-850"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
            <div className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-bold text-slate-300 dark:text-slate-700 cursor-not-allowed select-none">
              <BarChart3 className="h-4 w-4" />
              Analytics
              <span className="ml-auto text-[9px] font-bold uppercase">Soon</span>
            </div>
          </nav>
        </div>

        <div className="p-4 border-t">
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3 py-2 text-xs font-bold text-slate-500 hover:text-slate-850 dark:hover:text-slate-200"
          >
            <LogOut className="h-4 w-4" />
            Logout
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="border-b bg-white dark:bg-slate-900 px-6 py-4 flex items-center justify-between shadow-sm select-none">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-black tracking-tight text-slate-850 dark:text-slate-105">
                {shopLoading ? "Loading shop..." : shopName}
              </h1>
              <span
                className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${connection.color}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${connection.dot}`} />
                {connection.text}
              </span>
            </div>

            <div className="flex items-center gap-2 pl-4 border-l">
              <label
                htmlFor="printer-select"
                className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider"
              >
                Printer:
              </label>
              <select
                id="printer-select"
                value={effectivePrinter}
                onChange={handlePrinterChange}
                className="text-xs font-bold bg-slate-50 dark:bg-slate-800 border rounded-lg px-2.5 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                {printers.length === 0 ? (
                  <option value="">No printers found</option>
                ) : (
                  printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} {p.status === "DEFAULT" ? "(Default)" : ""}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 border-l pl-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-600 font-bold text-xs border">
                {operatorName.charAt(0).toUpperCase()}
              </span>
              <span className="text-xs font-bold text-slate-600 dark:text-slate-350 hidden sm:inline">
                {operatorName}
              </span>
            </div>
          </div>
        </header>

        <main className="flex-1 p-6 space-y-6 overflow-y-auto max-w-6xl w-full mx-auto">
          {sidebarTab === "dashboard" ? (
            isLoading || shopLoading ? (
              <div className="space-y-6 animate-pulse">
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                  {[...Array(4)].map((_, i) => (
                    <div key={i} className="h-24 bg-white dark:bg-slate-900 border rounded-xl" />
                  ))}
                </div>
                <div className="h-64 bg-white dark:bg-slate-900 border rounded-xl w-full" />
              </div>
            ) : isError ? (
              <div className="flex flex-col items-center justify-center border border-dashed rounded-xl bg-white dark:bg-slate-900/50 p-12 text-center max-w-md mx-auto select-none mt-12">
                <AlertTriangle className="h-12 w-12 text-amber-550 mb-4" />
                <h3 className="text-base font-extrabold">Failed to load print queue</h3>
                <p className="text-xs text-slate-455 mt-2 mb-6">
                  {error instanceof Error
                    ? error.message
                    : "Ensure database connections are healthy and active."}
                </p>
                <Button onClick={() => refetch()} className="font-semibold">
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Retry Sync
                </Button>
              </div>
            ) : (
              <>
                <QueueStats jobs={jobs} />
                <JobTable
                  jobs={jobs}
                  onPrint={handlePrint}
                  onDelete={handleDelete}
                  isActionLoading={isActionLoading}
                  activePrintingId={printMutation.isPending ? printMutation.variables?.jobId : null}
                  activeDeletingId={deleteMutation.isPending ? deleteMutation.variables : null}
                />
                <PdfPreviewDialog
                  jobs={jobs}
                  onPrint={handlePrint}
                  onDelete={handleDelete}
                  isActionLoading={isActionLoading}
                  onPrintOptionsChange={setPrintOptions}
                />
              </>
            )
          ) : sidebarTab === "qrcode" ? (
            <div className="max-w-md mx-auto bg-white dark:bg-slate-900 border rounded-2xl p-6 shadow-md text-center space-y-6 select-none font-sans">
              <div className="space-y-1.5 border-b pb-4">
                <h2 className="text-lg font-black text-slate-800 dark:text-slate-100 uppercase tracking-wide">
                  Customer Upload Session
                </h2>
                <p className="text-xs text-slate-455">
                  Scan to start a secure print transfer session
                </p>
              </div>

              <div className="space-y-6">
                <div className="p-3 bg-slate-50 dark:bg-slate-950/20 border border-dashed rounded-xl inline-block">
                  <img
                    src={qrImageUrl}
                    alt="Customer Upload QR Code"
                    className="mx-auto rounded w-[200px] h-[200px]"
                  />
                </div>
                <div className="space-y-2 text-left">
                  <label className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">
                    Copy Customer Link
                  </label>
                  <div className="flex items-center gap-2 border rounded-xl p-2 bg-slate-50/50 dark:bg-slate-950/20">
                    <span className="text-xs truncate flex-1 font-mono">{customerLink}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={handleCopyLink}
                      className="h-7 w-7 rounded-lg text-slate-500 hover:text-slate-900 shrink-0"
                    >
                      {copiedLink ? (
                        <Check className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    Preferred: point customers at the shop QR redirect ({backendBaseUrl}/s/
                    {shopSlug})
                  </p>
                </div>
              </div>
            </div>
          ) : sidebarTab === "history" ? (
            <HistoryView shopId={shop?.id} />
          ) : sidebarTab === "settings" ? (
            <SettingsView
              key={shop?.id || "settings"}
              shop={shop}
              printers={printers}
              selectedPrinter={effectivePrinter}
              onPrinterChange={handlePrinterChange}
              sessionTtlMinutes={undefined}
            />
          ) : (
            <div className="border border-dashed rounded-2xl bg-white dark:bg-slate-900 p-12 text-center text-slate-400 select-none">
              <Settings className="h-10 w-10 text-slate-350 mx-auto mb-3" />
              <h3 className="font-extrabold text-sm capitalize text-slate-655">
                {sidebarTab}
              </h3>
              <p className="text-xs text-slate-400 max-w-[200px] mx-auto mt-1 leading-relaxed">
                Coming soon.
              </p>
            </div>
          )}
        </main>
      </div>

      {printingJob && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 font-sans select-none animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 border rounded-2xl max-w-md w-full shadow-2xl p-6 overflow-hidden relative">
            {!showCompletedScreen ? (
              <div className="space-y-6">
                <div className="space-y-1.5 border-b pb-4">
                  <h2 className="text-base font-black text-slate-800 dark:text-slate-100 uppercase tracking-wide">
                    Print Job in Progress
                  </h2>
                  <p className="text-xs text-slate-400">Spooling files to print hardware</p>
                </div>

                <div className="grid grid-cols-5 gap-4 items-center">
                  <div className="col-span-2 flex justify-center">
                    <div className="p-4 bg-blue-50 dark:bg-blue-950/20 text-blue-600 rounded-full border border-dashed animate-pulse">
                      <Printer className="h-12 w-12" />
                    </div>
                  </div>

                  <div className="col-span-3 text-left space-y-1.5 text-xs text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
                    <div className="truncate">
                      <span>File:</span>{" "}
                      <span className="text-slate-800 dark:text-slate-205 font-mono">
                        {printingJob.file_name}
                      </span>
                    </div>
                    <div>
                      <span>User:</span>{" "}
                      <span className="text-slate-850 dark:text-slate-205">
                        User / #{printingJob.session_id.substring(0, 4).toUpperCase()}
                      </span>
                    </div>
                    <div>
                      <span>Pages:</span>{" "}
                      <span className="text-slate-850 dark:text-slate-205 font-mono">
                        {pagesLabel(printingJob.page_count)}
                      </span>
                    </div>
                    <div>
                      <span>Status:</span>{" "}
                      <span className="text-blue-600 dark:text-blue-450 animate-pulse font-bold">
                        PRINTING...
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center text-[10px] text-slate-400 font-extrabold uppercase">
                    <span>Progress</span>
                    <span className="font-mono">{printProgress}%</span>
                  </div>
                  <div className="w-full h-3 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden shadow-inner">
                    <div
                      className="h-full bg-blue-600 rounded-full transition-all duration-300 shadow"
                      style={{ width: `${printProgress}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between text-[10px] text-slate-400 border-t pt-4 font-bold select-none px-2">
                  <span className="text-emerald-600">✓ Queued</span>
                  <span className="text-blue-650 animate-pulse">● Printing</span>
                  <span>○ Completed</span>
                </div>
              </div>
            ) : (
              <div className="py-4 text-center space-y-6">
                <div className="mx-auto p-4 bg-emerald-100 dark:bg-emerald-950/20 text-emerald-600 rounded-full inline-flex shadow-inner">
                  <CheckCircle2 className="h-12 w-12" />
                </div>
                <div className="space-y-2 max-w-sm mx-auto">
                  <h2 className="text-2xl font-black text-slate-800 dark:text-slate-200">
                    Printing Completed!
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    The print job was successfully processed and the file has been purged from
                    system memory.
                  </p>
                </div>
                <div className="pt-2">
                  <Button
                    onClick={() => {
                      setPrintingJob(null);
                      queryClient.invalidateQueries({ queryKey: ["jobs"] });
                    }}
                    className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold py-2.5 rounded-xl shadow-sm"
                  >
                    Session Closed
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <Dialog open={!!deleteJobId} onOpenChange={(open: boolean) => !open && setDeleteJobId(null)}>
        <DialogContent className="max-w-md bg-white dark:bg-slate-900 border rounded-2xl shadow-xl p-6 font-sans select-none">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-slate-800 dark:text-slate-100 uppercase tracking-wide">
              Delete Document
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-slate-400 mt-2">
              Are you sure you want to permanently delete this document? This action will purge
              the file from system storage and cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2 pt-4">
            <Button
              variant="outline"
              onClick={() => setDeleteJobId(null)}
              className="flex-1 h-9 text-xs font-bold rounded-lg border-slate-200 hover:bg-slate-50 text-slate-650"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (deleteJobId) {
                  deleteMutation.mutate(deleteJobId);
                  setDeleteJobId(null);
                }
              }}
              disabled={isActionLoading}
              className="flex-1 h-9 text-xs font-bold rounded-lg bg-rose-600 hover:bg-rose-500 text-white shadow-sm"
            >
              Delete Permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
