import React, { useEffect, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { useUiStore } from "../../../store/uiStore";
import { apiClient } from "../../../lib/apiClient";
import type { Job } from "../../../types";
import type { PrintOptions } from "../api/jobs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Button } from "../../../components/ui/button";
import { ZoomIn, ZoomOut, Maximize2, Trash2 } from "lucide-react";
import { BrowserPrintControls } from "./BrowserPrintControls";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

// JBIG2 and JPEG 2000 page images need PDF.js WASM assets. The Vite build
// copies pdfjs-dist/wasm to /wasm/; without this base URL those images fail.
const pdfDocumentOptions = { wasmUrl: "/wasm/" };

interface PdfPreviewDialogProps {
  jobs: Job[];
  onPrint?: (jobId: string, options: PrintOptions) => void;
  browserPrinting?: boolean;
  windowsHelper?: boolean;
  onDelete: (jobId: string) => void;
  isActionLoading: boolean;
}

function validateCustomRange(range: string, pageCount: number | null) {
  if (!range.trim()) return "Enter a custom page range.";
  for (const part of range.split(",")) {
    const match = /^([0-9]+)(?:\s*-\s*([0-9]+))?$/.exec(part.trim());
    if (!match) return "Use page numbers or ranges like 1-3,5.";
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      return "Use positive page numbers and put the lower number first in each range.";
    }
    if (pageCount !== null && end > pageCount) return "Choose pages within the PDF page count (" + pageCount + ").";
  }
  return null;
}

const PreviewBody: React.FC<{
  job: Job;
  onPrint?: (jobId: string, options: PrintOptions) => void;
  browserPrinting?: boolean;
  windowsHelper?: boolean;
  onDelete: (jobId: string) => void;
  isActionLoading: boolean;
  onClose: () => void;
}> = ({ job, onPrint, browserPrinting, windowsHelper, onDelete, isActionLoading, onClose }) => {
  const [copies, setCopies] = useState(1);
  const [pageRange, setPageRange] = useState("all");
  const [customRange, setCustomRange] = useState("");
  const [scale, setScale] = useState(1);
  const [pageNum, setPageNum] = useState(1);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState<number | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let revoked: string | null = null;

    const load = async () => {
      try {
        const { data: blob } = await apiClient.get<Blob>(`/jobs/${job.id}/preview`, {
          responseType: "blob",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        revoked = URL.createObjectURL(blob);
        setPreviewUrl(revoked);
        setPreviewError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setPreviewError(
          err instanceof Error ? err.message : "Preview unavailable for this job."
        );
        setPreviewUrl(null);
      }
    };

    load();

    return () => {
      controller.abort();
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [job.id]);

  const fileSizeMb = (job.file_size / (1024 * 1024)).toFixed(1);
  const pageCount = numPages ?? (job.page_count && job.page_count > 0 ? job.page_count : 1);
  const currentPage = Math.min(pageNum, pageCount);

  const getPrintOptions = (): PrintOptions | undefined => {
    let range = pageRange;
    if (pageRange === "custom") {
      range = customRange;
      const error = validateCustomRange(range, numPages);
      if (error) {
        setRangeError(error);
        return;
      }
    } else if (pageRange === "current") {
      range = String(currentPage);
    }

    return { copies, pageRange: range };
  };

  const handlePrintConfirm = () => {
    if (!onPrint) return;
    const options = getPrintOptions();
    if (!options) return;
    onPrint(job.id, options);
    onClose();
  };

  const handleDeleteClick = () => {
    onDelete(job.id);
    onClose();
  };

  return (
    <>
      <DialogHeader className="p-5 border-b flex flex-row items-center justify-between">
        <div className="space-y-0.5">
          <DialogTitle className="text-base font-black text-slate-800 dark:text-slate-100 uppercase tracking-wide">
            Preview Document
          </DialogTitle>
          <p className="text-[10px] text-slate-400 font-medium truncate max-w-[280px]">
            {job.file_name}
          </p>
        </div>
      </DialogHeader>

      <div className="grid md:grid-cols-5 p-6 gap-6">
        <div className="md:col-span-3 flex flex-col items-center justify-center border border-dashed rounded-xl bg-slate-50 dark:bg-slate-950/20 p-4 min-h-[320px] relative">
          <div className="absolute top-3 left-3 right-3 flex items-center justify-between text-[10px] text-slate-400 font-bold bg-white/80 dark:bg-slate-900/80 backdrop-blur px-3 py-1.5 rounded-lg border shadow-sm z-10">
            <span className="truncate max-w-[120px]">{job.file_name.substring(0, 15)}...</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.1).toFixed(2))))}
                className="hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Zoom out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono">{Math.round(scale * 100)}%</span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(2, Number((s + 0.1).toFixed(2))))}
                className="hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Zoom in"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setScale(1)}
                className="hover:text-slate-700 dark:hover:text-slate-200 pl-1.5 border-l"
                aria-label="Reset zoom"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="mt-8 w-full flex flex-col items-center">
            {previewError ? (
              <div className="text-center space-y-2 py-10">
                <p className="text-xs font-bold text-slate-500">PDF preview unavailable</p>
                <p className="text-[11px] text-slate-400 max-w-[220px]">
                  {previewError} {onPrint && "You can still print this job."}
                </p>
              </div>
            ) : previewUrl ? (
              <div className="max-w-full overflow-auto">
                <Document
                  file={previewUrl}
                  options={pdfDocumentOptions}
                  suspense={false}
                  error={
                    <p role="alert" className="text-xs text-slate-500 py-10">
                      Unable to load this PDF.
                    </p>
                  }
                  onLoadSuccess={({ numPages: n }) => setNumPages(n)}
                  loading={<div className="text-xs text-slate-400 py-10">Loading PDF...</div>}
                >
                  <Page
                    pageNumber={currentPage}
                    scale={scale}
                    width={360}
                  />
                </Document>
              </div>
            ) : (
              <div className="text-xs text-slate-400 py-10">Loading preview...</div>
            )}

            <div className="flex items-center gap-2 mt-3 text-[10px] text-slate-400 font-bold">
              <button
                type="button"
                disabled={pageNum <= 1}
                onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                className="px-2 py-1 border rounded disabled:opacity-40"
              >
                Prev
              </button>
              <span className="font-mono">
                {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                disabled={pageNum >= pageCount}
                onClick={() => setPageNum((p) => Math.min(pageCount, p + 1))}
                className="px-2 py-1 border rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>

        <div className="md:col-span-2 flex flex-col justify-between space-y-6">
          {(!browserPrinting || windowsHelper) && <div className="space-y-4">
            <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider border-b pb-1.5">
              Print Settings
            </h3>

            <div className="space-y-1.5">
              <label className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">
                Copies
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCopies(Math.max(1, copies - 1))}
                  className="h-8 w-8 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-850 rounded-lg text-slate-500 font-bold flex items-center justify-center"
                >
                  -
                </button>
                <span className="h-8 w-12 border border-slate-200 dark:border-slate-800 rounded-lg flex items-center justify-center font-bold text-sm bg-slate-50/50 dark:bg-slate-950/20 font-mono">
                  {copies}
                </span>
                <button
                  type="button"
                  onClick={() => setCopies(Math.min(20, copies + 1))}
                  className="h-8 w-8 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-850 rounded-lg text-slate-500 font-bold flex items-center justify-center"
                >
                  +
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">
                Page Range
              </label>
              <select
                value={pageRange}
                onChange={(e) => {
                  setPageRange(e.target.value);
                  setRangeError(null);
                }}
                className="w-full h-8 px-2 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-semibold bg-transparent outline-none cursor-pointer"
              >
                <option value="all">All Pages ({pageCount})</option>
                <option value="current">Current Page ({currentPage})</option>
                <option value="custom">Custom Range</option>
              </select>
              {pageRange === "custom" && (
                <input
                  value={customRange}
                  onChange={(e) => {
                    setCustomRange(e.target.value);
                    setRangeError(null);
                  }}
                  aria-label="Custom page range"
                  aria-invalid={!!rangeError}
                  aria-describedby={rangeError ? "custom-page-range-error" : undefined}
                  placeholder="e.g. 1-3,5"
                  className="w-full h-8 px-2 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono bg-transparent outline-none"
                />
              )}
              {rangeError && (
                <p id="custom-page-range-error" role="alert" className="text-xs text-red-700 dark:text-red-400">
                  {rangeError}
                </p>
              )}
            </div>

            <div className="pt-2.5 border-t space-y-1.5 text-[10px] text-slate-400 font-semibold uppercase tracking-wider">
              <div className="flex justify-between">
                <span>File Size:</span>
                <span className="text-slate-600 dark:text-slate-300 font-mono">{fileSizeMb} MB</span>
              </div>
              <div className="flex justify-between">
                <span>Pages:</span>
                <span className="text-slate-600 dark:text-slate-300 font-mono">{pageCount}</span>
              </div>
            </div>
          </div>}

          <div className="flex flex-col gap-2 border-t pt-4">
            {browserPrinting ? <BrowserPrintControls jobId={job.id}
              directOptions={windowsHelper ? getPrintOptions : undefined}
              canStart={!!previewUrl && !isActionLoading && (job.status === "PENDING" || job.status === "FAILED")} /> : <Button
              onClick={handlePrintConfirm}
              disabled={!onPrint || isActionLoading}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-2 rounded-lg text-xs shadow-sm flex items-center justify-center gap-1.5"
            >
              Confirm Print
            </Button>}

            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={onClose}
                className="flex-1 h-8 text-[10px] font-bold rounded-lg border-slate-200 hover:bg-slate-50 text-slate-650"
              >
                Cancel
              </Button>
              {(job.status === "PENDING" || job.status === "FAILED") && (
                <Button
                  variant="outline"
                  onClick={handleDeleteClick}
                  disabled={isActionLoading}
                  className="h-8 px-2.5 border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/30 dark:text-rose-400 dark:hover:bg-rose-950/20 rounded-lg"
                  title="Delete Job"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export const PdfPreviewDialog: React.FC<PdfPreviewDialogProps> = ({
  jobs,
  onPrint,
  browserPrinting,
  windowsHelper,
  onDelete,
  isActionLoading,
}) => {
  const activePreviewJobId = useUiStore((state) => state.activePreviewJobId);
  const setActivePreviewJobId = useUiStore((state) => state.setActivePreviewJobId);

  const job = jobs.find((j) => j.id === activePreviewJobId);

  if (!job) return null;

  return (
    <Dialog open={!!activePreviewJobId} onOpenChange={(open: boolean) => !open && setActivePreviewJobId(null)}>
      <DialogContent className="max-w-3xl sm:rounded-2xl border shadow-xl p-0 overflow-hidden bg-white dark:bg-slate-900 font-sans select-none">
        <PreviewBody
          key={job.id}
          job={job}
          onPrint={onPrint}
          browserPrinting={browserPrinting}
          windowsHelper={windowsHelper}
          onDelete={onDelete}
          isActionLoading={isActionLoading}
          onClose={() => setActivePreviewJobId(null)}
        />
      </DialogContent>
    </Dialog>
  );
};
