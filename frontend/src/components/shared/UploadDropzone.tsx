import React, { useEffect, useRef, useState } from "react";
import { UploadCloud, FileText, AlertCircle } from "lucide-react";
import { apiClient } from "../../lib/apiClient";
import { normalizeJob } from "../../lib/normalizeJob";
import type { Job, ApiResponse, RawJob } from "../../types";

interface UploadDropzoneProps {
  sessionId: string;
  onUploadSuccess: (job: Job) => void;
}

export const UploadDropzone: React.FC<UploadDropzoneProps> = ({
  sessionId,
  onUploadSuccess,
}) => {
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeUpload = useRef<AbortController | null>(null);
  useEffect(() => () => { activeUpload.current?.abort(); }, [sessionId]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const validateAndUpload = async (file: File) => {
    if (activeUpload.current) return;
    setErrorMsg(null);

    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setErrorMsg("Only PDF files are allowed.");
      return;
    }

    const MAX_SIZE_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_SIZE_BYTES) {
      setErrorMsg("File is too large. Maximum size allowed is 10 MB.");
      return;
    }

    const controller = new AbortController();
    activeUpload.current = controller;
    setIsUploading(true);
    setUploadPercent(null);

    const formData = new FormData();
    formData.append("sessionId", sessionId);
    formData.append("file", file);

    try {
      const response = await apiClient.post<ApiResponse<{ job: RawJob }>>("/jobs", formData, {
        headers: { "Content-Type": "multipart/form-data" },
        signal: controller.signal,
        onUploadProgress: ({ loaded, total }) => {
          if (!controller.signal.aborted && total) {
            setUploadPercent(Math.min(100, Math.floor(loaded / total * 100)));
          }
        },
      });
      if (!controller.signal.aborted) onUploadSuccess(normalizeJob(response.data.data.job));
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      const axiosError = err as { response?: { data?: { message?: string } } };
      const serverMessage = axiosError.response?.data?.message || "Upload failed. Please try again.";
      setErrorMsg(serverMessage);
    } finally {
      if (activeUpload.current === controller) {
        activeUpload.current = null;
        if (!controller.signal.aborted) setIsUploading(false);
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      validateAndUpload(e.dataTransfer.files[0]);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (file) void validateAndUpload(file);
  };

  const triggerFileInput = () => {
    if (!isUploading) {
      fileInputRef.current?.click();
    }
  };

  return (
    <div className="w-full space-y-4 font-sans">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={handleFileInputChange}
        className="hidden"
        disabled={isUploading}
      />

      <div
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
        className={`relative flex flex-col items-center justify-center p-8 border-2 border-dashed rounded-2xl transition-all cursor-pointer min-h-[220px] select-none text-center ${
          dragActive
            ? "border-blue-500 bg-blue-50/50 dark:bg-blue-950/10 scale-[0.99]"
            : isUploading
            ? "border-slate-200 dark:border-slate-800 bg-slate-50/30 cursor-not-allowed"
            : "border-slate-300 dark:border-slate-800 hover:border-blue-400 hover:bg-slate-50/50 dark:hover:bg-slate-900/20"
        }`}
      >
        {!isUploading && (
          <button
            type="button"
            aria-label="Choose a PDF to upload"
            onClick={triggerFileInput}
            className="absolute inset-0 z-10 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          />
        )}
        {isUploading ? (
          <div className="space-y-4 w-full max-w-[240px]">
            <div className="flex justify-center">
              <FileText className="h-10 w-10 text-blue-500 animate-bounce" />
            </div>
            <div className="space-y-1">
              <p role="status" className="text-sm font-semibold">
                {uploadPercent === 100 ? "Validating PDF…" : "Uploading document…"}
              </p>
              {uploadPercent !== null && <p className="text-xs text-slate-400 font-mono">{uploadPercent}%</p>}
            </div>

            <div role="progressbar" aria-label="Upload progress" aria-valuenow={uploadPercent ?? undefined}
              className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div
                className={`h-full bg-blue-600 rounded-full transition-all duration-150 ${uploadPercent === null ? "animate-pulse w-1/3" : ""}`}
                style={uploadPercent === null ? undefined : { width: `${uploadPercent}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="p-3 bg-blue-50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-405 rounded-full inline-flex">
              <UploadCloud className="h-8 w-8" />
            </div>
            <div className="space-y-1 px-4 select-none">
              <p className="text-base font-extrabold text-slate-800 dark:text-slate-200">
                Drag & drop PDF here
              </p>
              <p className="text-sm font-semibold text-blue-600 dark:text-blue-450 hover:underline">
                or click to upload
              </p>
              <p className="text-xs text-slate-400 pt-2 font-medium">
                PDF only • Max 10MB per file
              </p>
            </div>
          </div>
        )}
      </div>

      {errorMsg && (
        <div role="alert" className="p-4 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/30 text-rose-700 dark:text-rose-400 rounded-xl flex items-start gap-2.5 text-sm select-none">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <div className="font-medium">{errorMsg}</div>
        </div>
      )}
    </div>
  );
};
