const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");

const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");
const {
  emitJobCreated,
  emitJobPrinting,
  emitJobPrinted,
  emitJobDeleted,
  emitJobFailed,
} = require("../../socket/jobSocket");
const { getSessionById } = require("../session/session.service");
const { createJob, markJobDeleted } = require("./jobs.model");
const {
  findJobById,
  findJobWithShopById,
  markPendingJobPrinted,
  markJobPrinting,
  markJobFailed,
} = require("./jobs.repository");
const {
  getAvailablePrinters,
  acquirePrinterLock,
  releasePrinterLock,
  printPdf,
} = require("../printer/printer.service");
const { countPdfPages, parsePageRange, extractPdfPages } = require("./pdfUtils");
const { getJobFilePath } = require("./fileStorage");

const validatePdfSignature = async (filePath) => {
  const fileHandle = await fs.open(filePath, "r");

  try {
    const buffer = Buffer.alloc(5);
    await fileHandle.read(buffer, 0, 5, 0);

    if (buffer.toString() !== "%PDF-") {
      throw new AppError("Invalid PDF file content", 400);
    }
  } finally {
    await fileHandle.close();
  }
};

const removeUploadedFile = async (filePath) => {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      const relativePath = path.relative(path.join(__dirname, "../../../"), filePath);
      logger.error(error, "Failed to remove uploaded file", { relativePath });
    }
  }
};

const createPrintJob = async ({ sessionId, uploadedFile }) => {
  let job;

  try {
    await validatePdfSignature(uploadedFile.path);

    const session = await getSessionById(sessionId);

    if (!session) {
      throw new AppError("Session not found", 404);
    }

    if (new Date(session.expires_at) < new Date()) {
      throw new AppError("Session has expired", 410);
    }

    const pageCount = await countPdfPages(uploadedFile.path);

    const originalFilename = uploadedFile.originalname;
    const storageKey = `sessions/${sessionId}/${uploadedFile.filename}`;
    const mimeType = uploadedFile.mimetype;
    const fileSizeBytes = uploadedFile.size;

    job = await createJob({
      sessionId,
      originalFilename,
      storageKey,
      mimeType,
      fileSizeBytes,
      pageCount,
    });
  } catch (error) {
    await removeUploadedFile(uploadedFile.path);
    throw error;
  }

  emitJobCreated(job);

  return job;
};

const fileExists = async (filePath) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const printJob = async (jobId, { printerName, copies = 1, pageRange = "all" } = {}) => {
  if (!printerName) {
    throw new AppError("Printer selection is required", 400);
  }

  const copyCount = Number(copies) || 1;
  if (!Number.isInteger(copyCount) || copyCount < 1 || copyCount > 20) {
    throw new AppError("Copies must be an integer between 1 and 20", 400);
  }

  const availablePrinters = await getAvailablePrinters();
  const printerExists = availablePrinters.some((p) => p.name === printerName);
  if (!printerExists) {
    throw new AppError("Selected printer is not available or unknown", 400);
  }

  const existingJob = await findJobById(jobId);
  if (!existingJob) {
    throw new AppError("Job not found", 404);
  }

  if (!["PENDING", "FAILED"].includes(existingJob.status)) {
    throw new AppError("Only pending or failed jobs can be printed", 409);
  }

  const isRetry = existingJob.status === "FAILED";

  if (isRetry) {
    logger.info({
      event: "print_retry_initiated",
      jobId,
      sessionId: existingJob.session_id,
      printerName,
      timestamp: new Date().toISOString(),
    }, "Print retry initiated");
  }

  const filePath = getJobFilePath(existingJob.session_id, existingJob.storage_key);
  const pathExists = await fileExists(filePath);
  if (!pathExists) {
    if (isRetry) {
      logger.error({
        event: "print_retry_failed",
        jobId,
        sessionId: existingJob.session_id,
        printerName,
        error: "Source file is missing",
        timestamp: new Date().toISOString(),
      }, "Print retry failed: source file is missing");
    } else {
      const failedJob = await markJobFailed(jobId, "Source file has been deleted or is missing.");
      emitJobFailed(failedJob);
    }
    throw new AppError("Source file is missing.", 410);
  }

  const pageNumbers = parsePageRange(pageRange, existingJob.page_count);
  let printFilePath = filePath;
  let tempExtractPath = null;

  if (pageNumbers && pageNumbers.length > 0) {
    tempExtractPath = path.join(
      path.dirname(filePath),
      `extract-${Date.now()}-${randomUUID()}.pdf`
    );
    await extractPdfPages(filePath, tempExtractPath, pageNumbers);
    printFilePath = tempExtractPath;
  }

  acquirePrinterLock(printerName);

  const printingJob = await markJobPrinting(jobId);
  if (!printingJob) {
    releasePrinterLock(printerName);
    if (tempExtractPath) await removeUploadedFile(tempExtractPath);
    throw new AppError("Job could not be spooled", 409);
  }
  emitJobPrinting(printingJob);

  try {
    for (let i = 0; i < copyCount; i += 1) {
      await printPdf(printFilePath, printerName);
    }

    const printedJob = await markPendingJobPrinted(jobId);
    if (!printedJob) {
      throw new AppError("Failed to update job status to PRINTED in database", 500);
    }

    if (isRetry) {
      logger.info({
        event: "print_retry_succeeded",
        jobId,
        sessionId: existingJob.session_id,
        printerName,
        timestamp: new Date().toISOString(),
      }, "Print retry succeeded");
    }

    await removeUploadedFile(filePath);
    emitJobPrinted(printedJob);

    return printedJob;
  } catch (error) {
    logger.error({ jobId, error: error.message }, "Error during print execution");

    const failedJob = await markJobFailed(jobId, error.message || "Failed to print document.");
    emitJobFailed(failedJob);

    if (isRetry) {
      logger.error({
        event: "print_retry_failed",
        jobId,
        sessionId: existingJob.session_id,
        printerName,
        error: error.message,
        timestamp: new Date().toISOString(),
      }, "Print retry failed");
    }

    throw error;
  } finally {
    releasePrinterLock(printerName);
    if (tempExtractPath) {
      await removeUploadedFile(tempExtractPath);
    }
  }
};

const deleteJob = async (jobId) => {
  const existingJob = await findJobById(jobId);

  if (!existingJob) {
    throw new AppError("Job not found", 404);
  }

  if (!["PENDING", "PRINTING", "PRINTED", "FAILED"].includes(existingJob.status)) {
    throw new AppError("Job status does not allow deletion", 409);
  }

  const filePath = getJobFilePath(existingJob.session_id, existingJob.storage_key);
  await removeUploadedFile(filePath);

  const deletedJob = await markJobDeleted(jobId);

  if (!deletedJob) {
    throw new AppError("Job could not be deleted", 409);
  }

  emitJobDeleted(deletedJob);

  return deletedJob;
};

const getJobById = async (jobId) => {
  return await findJobById(jobId);
};

const getJobsForSession = async (sessionId) => {
  const { getJobsBySessionId } = require("./jobs.model");
  return await getJobsBySessionId(sessionId);
};

const getJobPreviewPath = async (jobId) => {
  const job = await findJobById(jobId);
  if (!job) {
    throw new AppError("Job not found", 404);
  }

  if (!["PENDING", "PRINTING", "FAILED"].includes(job.status)) {
    throw new AppError("Preview is only available before printing or deletion", 409);
  }

  const filePath = getJobFilePath(job.session_id, job.storage_key);
  const exists = await fileExists(filePath);
  if (!exists) {
    throw new AppError("Preview file is no longer available", 410);
  }

  return { job, filePath };
};

const assertJobShopAccess = async (jobId, shopId) => {
  const job = await findJobWithShopById(jobId);
  if (!job) {
    throw new AppError("Job not found", 404);
  }
  if (job.shop_id !== shopId) {
    throw new AppError("Job does not belong to this shop", 403);
  }
  return job;
};

module.exports = {
  createPrintJob,
  printJob,
  deleteJob,
  getJobById,
  getJobsForSession,
  getJobPreviewPath,
  assertJobShopAccess,
  removeUploadedFile,
};
