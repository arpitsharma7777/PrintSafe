const fs = require("node:fs/promises");
const { workerData, parentPort } = require("node:worker_threads");
const { PDFDocument } = require(workerData.pdfLibraryPath);
const { resolvePageNumbers } = require("./pdfUtils");

async function boundedRead(filePath, limit) {
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) return null;
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length === stat.size ? buffer.subarray(0, length) : null;
  } finally {
    await handle.close();
  }
}

async function processPdf({ filePath, intervals, maxBytes, maxPages }) {
  let bytes;
  try {
    bytes = await boundedRead(filePath, maxBytes);
  } catch (error) {
    return { error: error.code === "ENOENT" ? "missing" : "read" };
  }
  if (!bytes || bytes.subarray(0, 5).toString() !== "%PDF-") return { error: "invalid" };
  const document = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  const pageCount = document.getPageCount();
  if (pageCount < 1 || pageCount > maxPages) return { error: "invalid" };
  if (!intervals || intervals.some(({ end }) => end > pageCount)) return { pageCount };

  const target = await PDFDocument.create();
  const pages = resolvePageNumbers(intervals, pageCount);
  for (const page of await target.copyPages(document, pages.map(number => number - 1))) {
    target.addPage(page);
  }
  const extract = await target.save();
  if (extract.length > maxBytes) return { error: "invalid" };
  return { pageCount, extract };
}

parentPort.on("message", task => {
  processPdf({ ...workerData, ...task }).then(result => {
    parentPort.postMessage(result, result.extract ? [result.extract.buffer] : []);
  }, () => parentPort.postMessage({ error: "invalid" }));
});
