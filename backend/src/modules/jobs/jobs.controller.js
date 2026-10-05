const fs = require("fs");
const AppError = require("../../utils/AppError");
const { sendSuccess } = require("../../utils/apiResponse");
const { isValidUuid } = require("../../utils/validators");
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
      job,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return next(error);
  }
};

const printJobController = async (req, res, next) => {
  try {
    const { jobId } = req.params;
    const { printerName, copies = 1, pageRange = "all" } = req.body;

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const job = await printJob(jobId, {
      printerName,
      copies,
      pageRange,
    });

    return sendSuccess(res, 200, "Job marked as printed successfully", { job });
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

const getJobPreviewController = async (req, res, next) => {
  try {
    const { jobId } = req.params;

    if (!isValidUuid(jobId)) {
      throw new AppError("Invalid job ID format", 400);
    }

    const { job, filePath } = await getJobPreviewPath(jobId);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      'inline; filename="' + String(job.original_filename || "preview.pdf").replace(/"/g, "") + '"'
    );

    const stream = fs.createReadStream(filePath);
    stream.on("error", (error) => next(error));
    stream.pipe(res);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  printJobController,
  deleteJobController,
  getJobByIdController,
  getJobPreviewController,
};
