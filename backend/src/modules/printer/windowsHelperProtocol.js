const { createHash } = require("node:crypto");

const maxPdfBytes = 2 * 1024 * 1024;
const maxPrinters = 64;
const validPrinter = name => typeof name === "string" && name.length <= 255 && !!name.trim() &&
  !name.startsWith("-") && !/["\x00-\x1f\x7f]/.test(name);
const commonVirtualPrinters = new Set([
  "microsoft print to pdf", "microsoft xps document writer", "fax", "onenote", "onenote (desktop)",
]);
const supportedPrinter = name => validPrinter(name) && !commonVirtualPrinters.has(name.trim().toLowerCase());
const isKey = value => typeof value === "string" && value.length === 64 && /^[0-9a-f]+$/.test(value);
const digest = token => createHash("sha256").update(token, "hex").digest("hex");

module.exports = { maxPdfBytes, maxPrinters, supportedPrinter, isKey, digest };
