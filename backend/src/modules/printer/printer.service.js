const ptp = require("pdf-to-printer");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");

// In-memory cache variables
let cachedPrinters = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 30000; // 30 seconds caching

// In-memory locks map: printerName -> { acquiredAt: timestamp }
const activeLocks = new Map();
const LOCK_TTL_MS = 300000; // 5 minutes stale lock timeout

/**
 * Retrieves list of available Windows printers.
 * Caches results in memory for CACHE_TTL_MS to avoid repeated OS queries.
 * @returns {Promise<Array<{ name: string, status: string }>>}
 */
const getAvailablePrinters = async () => {
  const now = Date.now();
  if (cachedPrinters && (now - cacheTimestamp < CACHE_TTL_MS)) {
    logger.debug("Returning cached printers list");
    return cachedPrinters;
  }

  try {
    logger.info("Querying system print spooler for available printers...");
    const rawPrinters = await ptp.getPrinters();
    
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
 * Acquires a printer concurrency lock to prevent overlapping print jobs.
 * Clears stale locks older than LOCK_TTL_MS (5 minutes) automatically.
 * @param {string} printerName 
 */
const acquirePrinterLock = (printerName) => {
  const now = Date.now();
  const lock = activeLocks.get(printerName);

  if (lock) {
    const ageMs = now - lock.acquiredAt;
    if (ageMs > LOCK_TTL_MS) {
      logger.warn({ printerName, ageMs }, "Detected stale printer lock. Automatically releasing.");
      activeLocks.delete(printerName);
    } else {
      logger.warn({ printerName, ageMs }, "Print execution rejected: Printer is busy");
      throw new AppError("Printer is busy", 409);
    }
  }

  logger.info({ printerName }, "Acquired print lock");
  activeLocks.set(printerName, { acquiredAt: now });
};

/**
 * Releases a printer concurrency lock.
 * @param {string} printerName 
 */
const releasePrinterLock = (printerName) => {
  if (activeLocks.has(printerName)) {
    logger.info({ printerName }, "Released print lock");
    activeLocks.delete(printerName);
  }
};

/**
 * Prints a PDF file to a target printer.
 * @param {string} filePath 
 * @param {string} printerName 
 * @returns {Promise<any>}
 */
const printPdf = async (filePath, printerName) => {
  logger.info({ filePath, printerName }, "Initiating pdf-to-printer execution...");
  return await ptp.print(filePath, {
    printer: printerName,
    silent: true
  });
};

module.exports = {
  getAvailablePrinters,
  acquirePrinterLock,
  releasePrinterLock,
  printPdf
};
