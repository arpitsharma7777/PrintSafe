const { runSessionCleanup } = require("./cleanup.service");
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
    } finally {
      isRunning = false;
    }
  }, intervalMs);
};

module.exports = {
  startCleanupWorker,
};
