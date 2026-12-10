const fs = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const path = require("path");
const multer = require("multer");
const { randomUUID } = require("crypto");

const AppError = require("../utils/AppError");
const { isValidUuid, isPdfMimeType } = require("../utils/validators");

const { getEligibleSession } = require("../modules/session/session.service");
const { newUploadStagingPath, STAGING_ROOT } = require("../modules/jobs/fileStorage");
const { handoffArtifact } = require("../modules/cleanup/purge.service");
const logger = require("../utils/logger");

const { MAX_PDF_BYTES } = require("../modules/jobs/pdfProcessing");
const { storageConfig } = require("../config/storage");
const storageProfile = storageConfig();
const cloud = storageProfile.driver === "s3";
const cloudScratch = require("../modules/jobs/cloudScratch");

const sanitizeFilename = (filename) => {
  const baseName = path.basename(filename);
  const ext = path.extname(baseName).toLowerCase();
  const nameWithoutExt = path.basename(baseName, ext);

  const safeName = nameWithoutExt
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80);

  return `${safeName || "document"}.pdf`;
};

const discardStagedUpload = async (file) => {
  if (!file?.path) return;
  if (cloud) {
    try { await cloudScratch.release(file.path); } catch {
      logger.error("Cloud scratch cleanup failed. Upload admission remains closed.");
    }
    return;
  }
  if (path.relative(STAGING_ROOT, path.dirname(file.path)) !== "") {
    logger.error("Staged upload path could not be verified. Preserving it for review.");
    return;
  }
  await handoffArtifact({ kind: "STAGED", key: path.basename(file.path) });
};

const stageUpload = async (req, file) => {
  const { sessionId } = req.body;
  if (typeof sessionId !== "string" || !isValidUuid(sessionId)) {
    throw new AppError("A valid session ID is required before the file", 400);
  }

  const session = await getEligibleSession(sessionId);
  if (req.aborted || file.stream.destroyed) throw new AppError("Upload was interrupted", 400);

  const stagingPath = cloud ? await cloudScratch.allocate() : await newUploadStagingPath();
  try {
    const handle = await fs.open(stagingPath, "wx", 0o600);
    const stream = handle.createWriteStream();
    if (cloud) await pipeline(file.stream, stream, { signal: AbortSignal.timeout(15000) });
    else await pipeline(file.stream, stream);
    if (req.aborted) throw new AppError("Upload was interrupted", 400);
    return {
      sessionId: session.id,
      filename: `${Date.now()}-${randomUUID()}-${sanitizeFilename(file.originalname)}`,
      path: stagingPath,
      size: stream.bytesWritten,
    };
  } catch (error) {
    await discardStagedUpload({ path: stagingPath });
    throw error;
  }
};

const storage = {
  _handleFile(req, file, cb) {
    stageUpload(req, file).then(info => cb(null, info), cb);
  },
  _removeFile(req, file, cb) {
    discardStagedUpload(file).then(() => cb(null), cb);
  },
};

const fileFilter = (req, file, cb) => {
  if (!isPdfMimeType(file.mimetype)) {
    return cb(new AppError("Invalid file type. Only PDF files are allowed.", 400));
  }

  return cb(null, true);
};

const uploadPdf = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
    fields: 2,
    fieldSize: 1024,
    parts: 3,
  },
}).single("file");

let activeUploads = 0;
const handlePdfUpload = (req, res, next) => {
  if (cloud && !storageProfile.admissionsEnabled) {
    return next(new AppError("Synthetic document uploads are paused.", 503));
  }
  if (process.env.NODE_ENV === "production") {
    if (activeUploads >= (storageProfile.maxConcurrentUploads ?? 4)) {
      return next(new AppError("Document uploads are busy. Try again shortly.", 503));
    }
    activeUploads++;
    const release = () => {
      res.off("finish", release);
      res.off("close", release);
      activeUploads--;
    };
    res.once("finish", release);
    res.once("close", release);
  }
  uploadPdf(req, res, (error) => {
    if (!error) {
      return next();
    }

    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        return next(new AppError(`File too large. Maximum PDF size is ${Math.floor(MAX_PDF_BYTES / 1024)} KiB.`, 400));
      }

      if (error.code === "LIMIT_FILE_COUNT") {
        return next(new AppError("Only one PDF file can be uploaded.", 400));
      }

      return next(new AppError(error.message, 400));
    }

    return next(error);
  });
};

module.exports = {
  handlePdfUpload,
  discardStagedUpload,
};
