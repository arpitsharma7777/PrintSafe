const fs = require("fs/promises");
const { PDFDocument } = require("pdf-lib");
const logger = require("../../utils/logger");
const AppError = require("../../utils/AppError");

const loadSourcePdf = async (filePath) =>
  PDFDocument.load(await fs.readFile(filePath), { ignoreEncryption: true });

/**
 * Counts pages in a PDF file.
 * Returns null when the file cannot be parsed (caller may leave page_count NULL).
 * @param {string} filePath
 * @returns {Promise<number|null>}
 */
const countPdfPages = async (filePath) => {
  try {
    const pdfDoc = await loadSourcePdf(filePath);
    return pdfDoc.getPageCount();
  } catch (error) {
    logger.warn(error, "Failed to count PDF pages", { filePath });
    return null;
  }
};

const parsePageRange = (rangeInput) => {
  if (rangeInput === "all") return { kind: "all" };
  if (typeof rangeInput !== "string" || !rangeInput.trim()) {
    throw new AppError('pageRange is required. Use "all" or a selection like "1-3,5".', 400);
  }

  const intervals = rangeInput.split(",").map((part) => {
    const match = /^([0-9]+)(?:\s*-\s*([0-9]+))?$/.exec(part.trim());
    if (!match) {
      throw new AppError('pageRange must use page numbers or ranges like "1-3,5".', 400);
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      throw new AppError("pageRange must use positive, safe page numbers in ascending ranges.", 400);
    }
    return { start, end };
  });
  return { kind: "subset", intervals };
};

const resolvePageNumbers = (intervals, pageCount) => {
  if (intervals.some(({ end }) => end > pageCount)) {
    throw new AppError("pageRange must stay within the PDF page count (" + pageCount + ").", 400);
  }

  const pages = [];
  for (const { start, end } of intervals.slice().sort((a, b) => a.start - b.start)) {
    const nextPage = pages.length ? pages[pages.length - 1] + 1 : 1;
    for (let page = Math.max(start, nextPage); page <= end; page += 1) {
      pages.push(page);
    }
  }
  return pages;
};

/**
 * Extracts selected pages from a source PDF into a temporary PDF file.
 * @param {PDFDocument} sourceDoc
 * @param {string} targetPath
 * @param {number[]} pageNumbers 1-based page numbers
 */
const extractPdfPages = async (sourceDoc, targetPath, pageNumbers) => {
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
  loadSourcePdf,
  parsePageRange,
  resolvePageNumbers,
  extractPdfPages,
};
