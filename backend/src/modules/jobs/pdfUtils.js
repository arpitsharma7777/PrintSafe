const AppError = require("../../utils/AppError");

const parsePageRange = (rangeInput) => {
  if (rangeInput === "all") return { kind: "all" };
  if (typeof rangeInput !== "string" || !rangeInput.trim()) {
    throw new AppError('pageRange is required. Use "all" or a selection like "1-3,5".', 400);
  }
  if (rangeInput.length > 4096) throw new AppError("pageRange is too long.", 400);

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

module.exports = {
  parsePageRange,
  resolvePageNumbers,
};
