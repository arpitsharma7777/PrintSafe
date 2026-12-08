const { EXPIRY_SWEEP_SIZE, findExpiredActiveSessions } = require("../session/session.repository");
const { expireSession } = require("../session/session.close.service");
const logger = require("../../utils/logger");
const { isDatabaseUnavailable } = require("../../config/databaseAvailability");

let expiryCursor;

const runSessionCleanup = async () => {
  const expiredSessions = await findExpiredActiveSessions(expiryCursor);
  expiryCursor = expiredSessions.length === EXPIRY_SWEEP_SIZE ? expiredSessions.at(-1) : undefined;
  const outcome = {
    discovered: expiredSessions.length,
    completed: 0,
    connectivityFailures: 0,
    unexpectedFailures: 0,
  };
  for (const session of expiredSessions) {
    try {
      await expireSession(session.id);
      outcome.completed += 1;
    } catch (error) {
      if (isDatabaseUnavailable(error)) {
        outcome.connectivityFailures += 1;
      } else {
        outcome.unexpectedFailures += 1;
        logger.error({ err: error, sessionId: session.id }, "Error cleaning up expired session");
      }
    }
  }
  return outcome;
};

module.exports = { runSessionCleanup };
