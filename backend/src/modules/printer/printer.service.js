const { printingEnabled } = require("../../config/printExecution");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");
const { printerKey, shopPrinterKeys } = require("../../config/shopPrinterPolicy");

// In-memory cache variables
let cachedPrinters = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 30000; // 30 seconds caching

/**
 * Retrieves list of available Windows printers.
 * Caches results in memory for CACHE_TTL_MS to avoid repeated OS queries.
 * @returns {Promise<Array<{ name: string, status: string }>>}
 */
const getAvailablePrinters = async () => {
  if (!printingEnabled) return [];
  const now = Date.now();
  if (cachedPrinters && (now - cacheTimestamp < CACHE_TTL_MS)) {
    logger.debug("Returning cached printers list");
    return cachedPrinters;
  }

  try {
    logger.info("Querying system print spooler for available printers...");
    const rawPrinters = await require("pdf-to-printer").getPrinters();
    
    // Map raw printers to simple structure
    const mappedPrinters = rawPrinters.map(p => ({
      name: p.name,
      status: p.isDefault ? "DEFAULT" : "READY"
    }));

    cachedPrinters = mappedPrinters;
    cacheTimestamp = now;
    return mappedPrinters;
  } catch (error) {
    logger.error(error, "Failed to query system printers. Returning empty list or fallback.");
    // Do not cache error so we can retry on next request
    return [];
  }
};

/**
 * Prints a PDF file to a target printer.
 * @param {string} filePath 
 * @param {string} printerName 
 * @returns {Promise<any>}
 */
const printPdf = async (filePath, printerName, { pages, copies } = {}) => {
  if (!printingEnabled) throw new AppError("Physical printing is disabled on this service.", 403);
  logger.info({ filePath, printerName }, "Initiating pdf-to-printer execution...");
  return await require("pdf-to-printer").print(filePath, {
    printer: printerName,
    silent: true,
    pages,
    copies
  });
};

async function getShopPrinters(shopId) {
  const allowed = shopPrinterKeys(shopId);
  if (!allowed?.size) return [];
  return (await getAvailablePrinters()).filter(printer => allowed.has(printerKey(printer.name)));
}

module.exports = {
  getAvailablePrinters,
  getShopPrinters,
  printPdf
};
