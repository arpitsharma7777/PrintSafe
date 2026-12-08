const { runSessionCleanup } = require("./cleanup.service");
const { runPurgeBatch } = require("./purge.service");
const { reconcileOrphanFiles } = require("./reconciliation.service");
const logger = require("../../utils/logger");
const { isDatabaseUnavailable } = require("../../config/databaseAvailability");

let isRunning = false;
let databaseUnavailable = false;

const markDatabaseUnavailable = (outcome = {}) => {
  if (!databaseUnavailable) {
    logger.warn(outcome, "Session cleanup will retry when PostgreSQL is available");
  }
  databaseUnavailable = true;
};

async function runExpirySweep() {
  try {
    const outcome = await runSessionCleanup();
    if (outcome.connectivityFailures > 0) {
      markDatabaseUnavailable(outcome);
    } else if (databaseUnavailable && outcome.completed > 0 && outcome.unexpectedFailures === 0) {
      databaseUnavailable = false;
      logger.info("Session cleanup resumed after a PostgreSQL outage");
    }
  } catch (error) {
    if (isDatabaseUnavailable(error)) {
      markDatabaseUnavailable();
    } else {
      logger.error(error, "Error in background cleanup worker run");
    }
  }
}

let purgeDatabaseUnavailable = false;
async function runFileMaintenance() {
  let unavailable = false;
  for (const operation of [runPurgeBatch, reconcileOrphanFiles]) {
    try {
      await operation();
    } catch (error) {
      if (isDatabaseUnavailable(error)) {
        if (!purgeDatabaseUnavailable && !unavailable) logger.warn("Document cleanup will retry when PostgreSQL is available");
        unavailable = true;
      } else {
        const code = /^[A-Z0-9_]{1,40}$/.test(error?.code || "") ? error.code : "UNKNOWN";
        logger.error({ code }, "Document cleanup sweep failed");
      }
    }
  }
  purgeDatabaseUnavailable = unavailable;
}

/**
 * Starts the background session cleanup worker.
 * @param {number} intervalMs - Execution period in milliseconds. Defaults to 60,000 (1 minute).
 */
const startCleanupWorker = (intervalMs = 60000) => {
  logger.info({ intervalMs }, "Initialized background cleanup worker");

  setInterval(async () => {
    if (isRunning) return;

    isRunning = true;
    try {
      await runExpirySweep();
      await runFileMaintenance();
    } finally {
      isRunning = false;
    }
  }, intervalMs);
};

module.exports = {
  startCleanupWorker,
};
