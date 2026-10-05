import React, { useRef, useState } from "react";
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
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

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

    setIsUploading(true);
    setUploadPercent(0);

    const formData = new FormData();
    formData.append("sessionId", sessionId);
    formData.append("file", file);

    try {
      const simulateProgress = () => {
        return new Promise<void>((resolve) => {
          let currentPercent = 0;
          const interval = setInterval(() => {
            currentPercent += 10;
            setUploadPercent(currentPercent);
            if (currentPercent >= 90) {
              clearInterval(interval);
              resolve();
            }
          }, 200);
        });
      };

      const [response] = await Promise.all([
        apiClient.post<ApiResponse<{ job: RawJob }>>("/jobs", formData, {
          headers: {
            "Content-Type": "multipart/form-data",
          },
        }),
        simulateProgress(),
      ]);

      setUploadPercent(100);
      await new Promise((resolve) => setTimeout(resolve, 300));

      onUploadSuccess(normalizeJob(response.data.data.job));
    } catch (err: unknown) {
      const axiosError = err as { response?: { data?: { message?: string } } };
      const serverMessage = axiosError.response?.data?.message || "Upload failed. Please try again.";
      setErrorMsg(serverMessage);
    } finally {
      setIsUploading(false);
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
    if (e.target.files && e.target.files[0]) {
      validateAndUpload(e.target.files[0]);
    }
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
        onClick={triggerFileInput}
        className={`relative flex flex-col items-center justify-center p-8 border-2 border-dashed rounded-2xl transition-all cursor-pointer min-h-[220px] select-none text-center ${
          dragActive
            ? "border-blue-500 bg-blue-50/50 dark:bg-blue-950/10 scale-[0.99]"
            : isUploading
            ? "border-slate-200 dark:border-slate-800 bg-slate-50/30 cursor-not-allowed"
            : "border-slate-300 dark:border-slate-800 hover:border-blue-400 hover:bg-slate-50/50 dark:hover:bg-slate-900/20"
        }`}
      >
        {isUploading ? (
          <div className="space-y-4 w-full max-w-[240px]">
            <div className="flex justify-center">
              <FileText className="h-10 w-10 text-blue-500 animate-bounce" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold">Uploading Document...</p>
              <p className="text-xs text-slate-400 font-mono">{uploadPercent}%</p>
            </div>

            <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 rounded-full transition-all duration-150"
                style={{ width: `${uploadPercent}%` }}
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
        <div className="p-4 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/30 text-rose-700 dark:text-rose-400 rounded-xl flex items-start gap-2.5 text-sm select-none">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <div className="font-medium">{errorMsg}</div>
        </div>
      )}
    </div>
  );
};
