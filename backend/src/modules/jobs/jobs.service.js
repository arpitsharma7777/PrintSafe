const fs = require("fs/promises");
const { constants } = require("node:fs");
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
const { assertSessionEligible, getEligibleSession } = require("../session/session.service");
const { withSessionLock } = require("../session/session.repository");
const { createJob, markJobDeleted } = require("./jobs.model");
const {
  findJobById,
  findJobWithShopById,
  markPendingJobPrinted,
  markJobPrinting,
  settleFailedPrint,
} = require("./jobs.repository");
const {
  getShopPrinters,
  printPdf,
} = require("../printer/printer.service");
const { assertRetryable, reserveAttempt, beginCopy, acceptCopy, finishAttempt, preserveForReview } =
  require("./printAttempts.repository");
const { parsePageRange, resolvePageNumbers } = require("./pdfUtils");
const { inspectPdf } = require("./pdfProcessing");
const { getJobFilePath, ensureSessionDirectory } = require("./fileStorage");
const { enqueueSource, tryPurge, handoffArtifact } = require("../cleanup/purge.service");
const { storageConfig, isObjectKey } = require("../../config/storage");

const createPrintJob = async ({ sessionId, uploadedFile, isInterrupted = () => false }) => {
  const storageKey = `sessions/${sessionId}/${uploadedFile.filename}`;
  const finalPath = getJobFilePath(sessionId, storageKey);
  let published = false;
  let inserted;
  const assertConnected = () => {
    if (isInterrupted()) throw new AppError("Upload was interrupted", 400);
  };

  const { pageCount } = await inspectPdf(uploadedFile.path);
  if (storageConfig().driver === "s3") {
    return require("./objectDocuments").upload({ sessionId, uploadedFile, pageCount, isInterrupted });
  }

  try {
    const { job } = await withSessionLock(sessionId, async (client, session) => {
      assertSessionEligible(session);
      assertConnected();
      await ensureSessionDirectory(sessionId);
      await fs.copyFile(uploadedFile.path, finalPath, constants.COPYFILE_EXCL);
      published = true;
      assertConnected();

      inserted = await createJob({
        sessionId,
        originalFilename: uploadedFile.originalname,
        storageKey,
        mimeType: uploadedFile.mimetype,
        fileSizeBytes: uploadedFile.size,
        pageCount,
      }, client);
      if (!inserted) throw new AppError("Session has expired", 410);
      return { job: inserted, shopId: session.shop_id };
    }, ({ job, shopId }) => emitJobCreated(job, shopId));
    return job;
  } catch (error) {
    let canRemove = published && !error.sessionCommitUncertain;
    if (published && error.sessionCommitUncertain) {
      try {
        canRemove = await withSessionLock(sessionId, async client => {
          const { rowCount } = await client.query("SELECT id FROM jobs WHERE id = $1", [inserted.id]);
          return rowCount === 0;
        });
      } catch {
        logger.warn("Could not verify upload commit. Preserving document for reconciliation.");
      }
    }
    if (canRemove) {
      await handoffArtifact({ kind: "SOURCE", key: storageKey, sessionId });
    }
    throw error;
  }
};

const fileExists = async (filePath) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const printJob = async (jobId, { printerName, copies, pageRange, operatorShopId } = {}) => {
  if (!require("../../config/printExecution").printingEnabled) {
    throw new AppError("Physical printing is disabled on this service.", 403);
  }
  if (typeof printerName !== "string" || !printerName.trim() || printerName.length > 255 || printerName.includes("\0")) {
    throw new AppError("Printer selection is required", 400);
  }

  if (!Number.isInteger(copies) || copies < 1 || copies > 20) {
    throw new AppError("Copies must be an integer between 1 and 20", 400);
  }

  const selection = parsePageRange(pageRange);
  const existingJob = await findJobById(jobId);
  if (!existingJob) {
    throw new AppError("Job not found", 404);
  }
  if (isObjectKey(existingJob.storage_key)) throw new AppError("Physical printing is disabled for cloud documents.", 403);

  const eligible = await getEligibleSession(existingJob.session_id);
  if (eligible.shop_id !== operatorShopId) throw new AppError("Access denied for this job", 403);

  if (!["PENDING", "FAILED"].includes(existingJob.status)) {
    throw new AppError("Only pending or failed jobs can be printed", 409);
  }

  const availablePrinters = await getShopPrinters(operatorShopId);
  if (!availablePrinters.some((printer) => printer.name === printerName)) {
    throw new AppError("Selected printer is not available or unknown", 400);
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
  let source;
  let sourceError;
  try {
    source = await inspectPdf(filePath, selection.intervals);
  } catch (error) {
    if (error.statusCode === 503) throw error;
    // Source failures still settle through the claimed print attempt.
    sourceError = error.statusCode === 400
      ? new AppError("Stored PDF could not be processed.", 500)
      : error;
  }
  if (source && selection.kind === "subset" && !source.extract) {
    resolvePageNumbers(selection.intervals, source.pageCount);
    throw new AppError("PDF page extraction did not complete.", 500);
  }

  let tempExtractPath;
  let printingJob;
  let submissionPossible = false;
  const attemptId = randomUUID();
  try {
    printingJob = await withSessionLock(existingJob.session_id, async (client, session) => {
      assertSessionEligible(session);
      if (session.shop_id !== operatorShopId) throw new AppError("Access denied for this job", 403);
      const current = await findJobById(jobId, client);
      if (current?.status === "FAILED") await assertRetryable(jobId, client);
      await require("./browserPrint").assertNoPendingBrowserAttempt(client, jobId);
      const claimed = await markJobPrinting(jobId, existingJob.session_id, client);
      if (!claimed) await getEligibleSession(existingJob.session_id, client);
      if (claimed) await reserveAttempt(client, { id: attemptId, jobId, printerName, copies, pageRange });
      return claimed;
    });
    if (!printingJob) throw new AppError("Job could not be spooled", 409);
    emitJobPrinting(printingJob);

    if (!await fileExists(filePath)) throw new AppError("Source file is missing.", 410);

    if (sourceError) throw sourceError;
    if (selection.kind === "subset") {
      await ensureSessionDirectory(existingJob.session_id);
      const output = path.join(path.dirname(filePath), "extract-" + Date.now() + "-" + randomUUID() + ".pdf");
      const handle = await fs.open(output, "wx", 0o600);
      tempExtractPath = output;
      await handle.close();
      await fs.writeFile(tempExtractPath, source.extract);
    }

    const submissionPath = selection.kind === "all" ? filePath : tempExtractPath;
    for (let copy = 1; copy <= copies; copy += 1) {
      await beginCopy(attemptId, copy);
      submissionPossible = true;
      try {
        await printPdf(submissionPath, printerName);
      } catch (error) {
        // The adapter delegates to execFile. Its first child failing to spawn means it could not submit.
        const launchFailed = error?.code === "ENOENT" && typeof error.path === "string" &&
          error.syscall === "spawn " + error.path && Array.isArray(error.spawnargs);
        if (copy === 1 && launchFailed) submissionPossible = false;
        throw error;
      }
      await acceptCopy(attemptId, copy);
    }

    const { job: printedJob, artifact } = await withSessionLock(existingJob.session_id, async client => {
      const job = await markPendingJobPrinted(jobId, client);
      if (!job) throw new AppError("Failed to update job status to PRINTED in database", 500);
      await finishAttempt(client, attemptId, true);
      return { job, artifact: await enqueueSource(client, job) };
    }, ({ job }) => emitJobPrinted(job));

    if (isRetry) {
      logger.info({
        event: "print_retry_succeeded",
        jobId,
        sessionId: existingJob.session_id,
        printerName,
        timestamp: new Date().toISOString(),
      }, "Print retry succeeded");
    }

    await tryPurge(artifact);

    return printedJob;
  } catch (error) {
    logger.error({ jobId, error: error.message }, "Error during print execution");

    if (printingJob && !submissionPossible) {
      const { settled, artifact } = await withSessionLock(existingJob.session_id, async (client, session) => {
        const settled = await settleFailedPrint(jobId, existingJob.session_id, error.message || "Failed to print document.",
          session?.status === "ACTIVE" && !session.deadline_passed, client);
        if (!settled) throw new AppError("Could not settle the owned job.", 500);
        await finishAttempt(client, attemptId, false);
        return { settled, artifact: settled?.status === "DELETED" ? await enqueueSource(client, settled) : null };
      });
      if (artifact) {
        await tryPurge(artifact);
        emitJobDeleted(settled);
      } else if (settled) {
        emitJobFailed(settled);
      }
    } else if (printingJob) {
      try {
        await preserveForReview(attemptId);
      } catch {
        logger.warn({ attemptId }, "Could not close print attempt ownership. Existing evidence is retained.");
      }
    }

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
    if (tempExtractPath) {
      const sessionId = existingJob.session_id;
      await handoffArtifact({ kind: "EXTRACT", key: "sessions/" + sessionId + "/" + path.basename(tempExtractPath),
        sessionId, jobId });
    }
  }
};

const deleteJob = async (jobId) => {
  const existingJob = await findJobById(jobId);
  if (!existingJob) throw new AppError("Job not found", 404);

  const { job, artifact } = await withSessionLock(existingJob.session_id, async client => {
    const current = await findJobById(jobId, client);
    if (!current) throw new AppError("Job not found", 404);
    if (current.status === "PRINTING") throw new AppError("A printing job cannot be deleted", 409);
    if (!["PENDING", "PRINTED", "FAILED"].includes(current.status)) {
      throw new AppError("Job status does not allow deletion", 409);
    }
    const job = await markJobDeleted(jobId, client);
    if (!job) throw new AppError("Job could not be deleted", 409);
    return { job, artifact: await enqueueSource(client, job) };
  }, ({ job }) => emitJobDeleted(job));
  await tryPurge(artifact);
  return job;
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

  await getEligibleSession(job.session_id);

  if (!["PENDING", "PRINTING", "FAILED"].includes(job.status)) {
    throw new AppError("Preview is only available before printing or deletion", 409);
  }

  if (isObjectKey(job.storage_key)) {
    if (storageConfig().driver !== "s3") throw new AppError("Document storage is unavailable.", 503);
    return { job, objectDocument: true };
  }
  if (storageConfig().driver === "s3") throw new AppError("Document storage is unavailable.", 503);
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
};
