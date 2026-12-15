const { openPreview } = require("./fileStorage");
const { pipeline } = require("node:stream/promises");
const AppError = require("../../utils/AppError");
const { sendSuccess } = require("../../utils/apiResponse");
const { isValidUuid } = require("../../utils/validators");
const publicJob = require("./publicJob");
const {
  printJob,
  deleteJob,
  getJobById,
  getJobPreviewPath,
} = require("./jobs.service");

const getJobByIdController = async (req, res, next) => {
  try {
    const { jobId } = req.params;

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const job = await getJobById(jobId);

    if (!job) {
      throw new AppError("Job not found", 404);
    }

    return sendSuccess(res, 200, "Job fetched successfully", {
      job: publicJob(job),
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return next(error);
  }
};

const printJobController = async (req, res, next) => {
  try {
    const { jobId } = req.params;
    const { printerName, copies, pageRange } = req.body ?? {};

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const job = await printJob(jobId, {
      printerName,
      copies,
      pageRange,
      operatorShopId: req.operator.shop_id,
    });

    return sendSuccess(res, 200, "Printer adapter accepted the requested copies", { job });
  } catch (error) {
    return next(error);
  }
};

const deleteJobController = async (req, res, next) => {
  try {
    const { jobId } = req.params;

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const job = await deleteJob(jobId);

    return sendSuccess(res, 200, "Job marked as deleted successfully", { job });
  } catch (error) {
    return next(error);
  }
};

const inlinePdfDisposition = (originalFilename) => {
  const filename = String(originalFilename || "preview.pdf").toWellFormed()
    .replace(/[\u0000-\u001f\u007f]/g, "_");
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(filename)
    .replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

const getJobPreviewController = async (req, res, next, beforeStream) => {
  try {
    const { jobId } = req.params;

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const { job, filePath, objectDocument } = await getJobPreviewPath(jobId);
    const disposition = inlinePdfDisposition(job.original_filename);
    let handle;
    try {
      handle = objectDocument
        ? await require("./objectDocuments").openPreview(job, req.operator.shop_id)
        : await openPreview(filePath);
    } catch (error) {
      if (error.code === "ENOENT") throw new AppError("Preview file is no longer available", 410);
      throw error;
    }

    try {
      await beforeStream?.();
      if (res.destroyed) return;
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", disposition);
      await pipeline(handle.createReadStream(), res);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (res.destroyed || res.headersSent) return;
    return next(error);
  }
};

module.exports = {
  printJobController,
  deleteJobController,
  getJobByIdController,
  getJobPreviewController,
};
