const express = require("express");
const { handlePdfUpload, discardStagedUpload } = require("../../middleware/upload.middleware");
const { sendSuccess } = require("../../utils/apiResponse");
const AppError = require("../../utils/AppError");
const { isValidUuid } = require("../../utils/validators");
const jobHistoryFilters = require("../../utils/jobHistoryFilters");
const {
  getActiveQueueJobs,
  getJobsBySessionId,
  getJobHistory,
} = require("./jobs.model");
const {
  printJobController,
  deleteJobController,
  getJobByIdController,
  getJobPreviewController,
} = require("./jobs.controller");
const { createPrintJob } = require("./jobs.service");
const { listPrintAttempts } = require("./printAttempts.repository");
const { requireBrowserPrinting, pendingAttempt, startAttempt, resolveAttempt } = require("./browserPrint");
const { requireHelperEnabled, queueHelperAttempt } = require("../printer/windowsHelper.routes");
const { windowsHelperEnabled } = require("../../config/printExecution");
const publicJob = require("./publicJob");
const { jobRateLimiter, publicReadRateLimiter, browserPrintRateLimiter } = require("../../middleware/rateLimit.middleware");
const {
  requireAuth,
  requireShopHistoryAccess,
  requireJobShopAccess,
} = require("../../middleware/auth.middleware");

const router = express.Router();

router.get("/history", requireAuth, requireShopHistoryAccess, async (req, res, next) => {
  try {
    const shopId = req.operator.shop_id;
    const result = await getJobHistory({
      shopId,
      ...jobHistoryFilters(req.query),
    });

    return sendSuccess(res, 200, "Job history fetched successfully", result);
  } catch (error) {
    return next(error);
  }
});

// Public: list jobs for a customer session (no operator auth)
router.get("/session/:sessionId", publicReadRateLimiter, listCustomerJobs);

// Operator queue (auth required) OR public session file list via ?sessionId=
async function listCustomerJobs(req, res, next) {
  try {
    const sessionId = req.params.sessionId ?? req.query.sessionId;
    if (typeof sessionId !== "string" || !isValidUuid(sessionId)) {
      throw new AppError("Invalid session ID format", 400);
    }
    const jobs = await getJobsBySessionId(sessionId);
    return sendSuccess(res, 200, "Jobs fetched successfully", { jobs: jobs.map(publicJob) });
  } catch (error) {
    return next(error);
  }
}

router.get("/", async (req, res, next) => {
  try {
    const { shopId, sessionId } = req.query;
    if (sessionId) {
      return publicReadRateLimiter(req, res, error => error ? next(error) : listCustomerJobs(req, res, next));
    }
    return requireAuth(req, res, async (err) => {
      if (err) return next(err);

      if (shopId && shopId !== req.operator.shop_id) {
        return next(new AppError("Access denied for this shop", 403));
      }

      const jobs = await getActiveQueueJobs(req.operator.shop_id);
      return sendSuccess(res, 200, "Queue fetched successfully", { jobs });
    });
  } catch (error) {
    return next(error);
  }
});

// Public job status (LiveStatusPage)
router.get("/:jobId", publicReadRateLimiter, getJobByIdController);

router.get("/:jobId/preview", requireAuth, requireJobShopAccess, getJobPreviewController);
const browserRoute = [requireAuth, requireBrowserPrinting, browserPrintRateLimiter, requireJobShopAccess];
router.get("/:jobId/browser-print", ...browserRoute, async (req, res) => {
  const attempt = await pendingAttempt(req.job.id, req.operator.id);
  return sendSuccess(res, 200, "Browser print status fetched", { attempt });
});
router.post("/:jobId/browser-print", ...browserRoute, async (req, res, next) => {
  if (windowsHelperEnabled) throw new AppError("Use the Windows helper in the Preview Dialog.", 409);
  if (Object.keys(req.body ?? {}).length) throw new AppError("Choose print settings in the browser dialog.", 400);
  await startAttempt(req.job, req.operator);
  return getJobPreviewController(req, res, next);
});
router.post("/:jobId/windows-print", ...browserRoute, requireHelperEnabled, async (req, res) => {
  await queueHelperAttempt(req.job, req.operator, req.body);
  return sendSuccess(res, 202, "Waiting for the Windows helper to collect this print request");
});
router.patch("/:jobId/browser-print/:attemptId", ...browserRoute, async (req, res) => {
  if (!isValidUuid(req.params.attemptId)) throw new AppError("Invalid print attempt ID", 400);
  await resolveAttempt(req.job, req.operator, req.params.attemptId, req.body?.outcome);
  return sendSuccess(res, 200, "Operator print outcome recorded");
});
router.get("/:jobId/print-attempts", requireAuth, requireJobShopAccess, async (req, res) => {
  const attempts = await listPrintAttempts(req.params.jobId, req.operator.shop_id);
  return sendSuccess(res, 200, "Print attempt evidence fetched", { attempts });
});

router.post("/", jobRateLimiter, handlePdfUpload, async (req, res, next) => {
  const uploadedFile = req.file;
  let job;
  let failure;
  try {
    const { sessionId } = req.body || {};

    if (sessionId === undefined) {
      throw new AppError("Missing required session ID", 400);
    }

    if (typeof sessionId !== "string" || !isValidUuid(sessionId)) {
      throw new AppError("Invalid session ID format", 400);
    }

    if (!uploadedFile) {
      throw new AppError("PDF file is required", 400);
    }

    if (sessionId.toLowerCase() !== uploadedFile.sessionId) {
      throw new AppError("Upload session does not match", 400);
    }

    job = await createPrintJob({
      sessionId: uploadedFile.sessionId,
      uploadedFile,
      isInterrupted: () => req.aborted || res.destroyed,
    });
  } catch (error) {
    failure = error;
  } finally {
    await discardStagedUpload(uploadedFile);
  }

  if (failure) return next(failure);
  return sendSuccess(res, 201, "Job created successfully", { job: publicJob(job) });
});

router.patch("/:jobId/print", requireAuth, requireJobShopAccess, printJobController);
router.patch("/:jobId/delete", requireAuth, requireJobShopAccess, deleteJobController);

module.exports = router;
