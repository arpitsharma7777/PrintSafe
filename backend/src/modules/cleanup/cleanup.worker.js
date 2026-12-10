const { runSessionCleanup } = require("./cleanup.service");
const { runPurgeBatch } = require("./purge.service");
const { reconcileOrphanFiles } = require("./reconciliation.service");
const logger = require("../../utils/logger");
const { isDatabaseUnavailable } = require("../../config/databaseAvailability");
const cloud = require("../../config/storage").storageConfig().driver === "s3";

let isRunning = false;
let runningTick = null;
let intervalHandle = null;
let started = false;
let stopped = false;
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
  const operations = cloud ? [require("./objectMaintenance").reconcile] : [runPurgeBatch, reconcileOrphanFiles];
  for (const operation of operations) {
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

const runTick = async () => {
  if (isRunning || stopped) return;

  isRunning = true;
  runningTick = (async () => {
    try {
      await runExpirySweep();
      await runFileMaintenance();
    } catch (error) {
      logger.error(error, "Unhandled cleanup tick failure");
    } finally {
      isRunning = false;
      runningTick = null;
    }
  })();
  return runningTick;
};

const stop = () => {
  stopped = true;
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
};

const drain = async () => {
  if (runningTick) await runningTick;
};

const controller = { stop, drain, runTick };

/**
 * Starts the background session cleanup worker. Repeated calls return the
 * same controller and do not schedule another interval.
 * @param {number} intervalMs - Execution period in milliseconds. Defaults to 60,000 (1 minute).
 */
const startCleanupWorker = (intervalMs = 60000) => {
  if (started) return controller;

  started = true;
  stopped = false;
  logger.info({ intervalMs }, "Initialized background cleanup worker");

  intervalHandle = setInterval(runTick, intervalMs);
  if (cloud) void runTick();
  if (intervalHandle && typeof intervalHandle.unref === "function") intervalHandle.unref();
  return controller;
};

module.exports = {
  startCleanupWorker,
  stopCleanupWorker: stop,
  drainCleanupWorker: drain,
};
