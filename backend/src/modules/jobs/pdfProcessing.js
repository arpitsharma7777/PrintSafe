const { Worker } = require("node:worker_threads");
const path = require("node:path");
const AppError = require("../../utils/AppError");

const storage = require("../../config/storage").storageConfig();
const MAX_PDF_BYTES = storage.maxPdfBytes ?? 10 * 1024 * 1024;
const MAX_PDF_PAGES = 500;
const PDF_DEADLINE_MS = 10_000;
const IDLE_TIMEOUT_MS = 2_000;
const pdfLibraryPath = require.resolve("pdf-lib");
const slots = new Set();
const processingError = () => new AppError("PDF exceeded processing limits or could not be processed.", 400);

function resultError(result) {
  if (result.error === "missing") return new AppError("Source file is missing.", 410);
  if (result.error === "read") return new AppError("Source PDF could not be read.", 500);
  if (result.error) {
    return new AppError(`Use a readable, unencrypted PDF with 1–${MAX_PDF_PAGES} pages and at most ${Math.floor(MAX_PDF_BYTES / 1024)} KiB.`, 400);
  }
  return null;
}

function createSlot() {
  const worker = new Worker(path.join(__dirname, "pdfProcessing.worker.js"), {
    env: {},
    stdout: true,
    stderr: true,
    workerData: { maxBytes: MAX_PDF_BYTES, maxPages: MAX_PDF_PAGES, pdfLibraryPath },
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  const slot = { worker, task: null, idle: null, retiring: false };
  slot.retire = () => {
    slot.retiring = true;
    worker.terminate().catch(() => slot.task?.reject(processingError()));
  };
  worker.on("message", result => {
    const { task } = slot;
    if (!task || slot.retiring) return;
    clearTimeout(task.deadline);
    slot.task = null;
    const error = resultError(result);
    if (error) task.reject(error);
    else task.resolve(result);
    worker.unref();
    slot.idle = setTimeout(slot.retire, IDLE_TIMEOUT_MS);
    slot.idle.unref();
  });
  worker.once("error", () => { slot.retiring = true; });
  worker.once("exit", () => {
    slots.delete(slot);
    clearTimeout(slot.idle);
    clearTimeout(slot.task?.deadline);
    slot.task?.reject(processingError());
  });
  slots.add(slot);
  return slot;
}

async function inspectPdf(filePath, intervals) {
  let slot = [...slots].find(candidate => !candidate.task && !candidate.retiring);
  if (!slot) {
    if (slots.size >= (storage.pdfWorkers ?? 2)) throw new AppError("PDF processing is busy. Please try again shortly.", 503);
    slot = createSlot();
  }
  clearTimeout(slot.idle);
  slot.worker.ref();
  return new Promise((resolve, reject) => {
    slot.task = { resolve, reject, deadline: setTimeout(slot.retire, PDF_DEADLINE_MS) };
    slot.worker.postMessage({ filePath, intervals });
  });
}

module.exports = { inspectPdf, MAX_PDF_BYTES };
