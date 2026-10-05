const fs = require("fs/promises");
const { PDFDocument } = require("pdf-lib");
const logger = require("../../utils/logger");

/**
 * Counts pages in a PDF file.
 * Returns null when the file cannot be parsed (caller may leave page_count NULL).
 * @param {string} filePath
 * @returns {Promise<number|null>}
 */
const countPdfPages = async (filePath) => {
  try {
    const buffer = await fs.readFile(filePath);
    const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    return pdfDoc.getPageCount();
  } catch (error) {
    logger.warn(error, "Failed to count PDF pages", { filePath });
    return null;
  }
};

/**
 * Parses a page range string like "all", "3", or "1-3,5".
 * Returns null when invalid for the given page count.
 * @param {string} rangeInput
 * @param {number|null} pageCount
 * @returns {number[]|null} sorted unique 1-based page numbers
 */
const parsePageRange = (rangeInput, pageCount) => {
  if (!rangeInput || rangeInput === "all") {
    return null; // means full document
  }

  const maxPage = pageCount && pageCount > 0 ? pageCount : Number.MAX_SAFE_INTEGER;
  const pages = new Set();
  const parts = String(rangeInput).split(",").map((p) => p.trim()).filter(Boolean);

  if (parts.length === 0) return null;

  for (const part of parts) {
    if (part.includes("-")) {
      const [startStr, endStr] = part.split("-");
      const start = Number(startStr);
      const end = Number(endStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
        return null;
      }
      if (start > maxPage) return null;
      for (let i = start; i <= Math.min(end, maxPage); i += 1) {
        pages.add(i);
      }
    } else {
      const page = Number(part);
      if (!Number.isInteger(page) || page < 1 || page > maxPage) return null;
      pages.add(page);
    }
  }

  if (pages.size === 0) return null;
  return Array.from(pages).sort((a, b) => a - b);
};

/**
 * Extracts selected pages from a source PDF into a temporary PDF file.
 * @param {string} sourcePath
 * @param {string} targetPath
 * @param {number[]} pageNumbers 1-based page numbers
 */
const extractPdfPages = async (sourcePath, targetPath, pageNumbers) => {
  const sourceBuffer = await fs.readFile(sourcePath);
  const sourceDoc = await PDFDocument.load(sourceBuffer, { ignoreEncryption: true });
  const targetDoc = await PDFDocument.create();

  for (const pageNumber of pageNumbers) {
    const [copiedPage] = await targetDoc.copyPages(sourceDoc, [pageNumber - 1]);
    targetDoc.addPage(copiedPage);
  }

  const targetBytes = await targetDoc.save();
  await fs.writeFile(targetPath, targetBytes);
};

module.exports = {
  countPdfPages,
  parsePageRange,
  extractPdfPages,
};
