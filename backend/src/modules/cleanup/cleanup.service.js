const { findExpiredActiveSessions } = require("../session/session.repository");
const { expireSession } = require("../session/session.close.service");
const logger = require("../../utils/logger");

const runSessionCleanup = async () => {
  const expiredSessions = await findExpiredActiveSessions();
  for (const session of expiredSessions) {
    try {
      await expireSession(session.id);
    } catch (error) {
      logger.error(error, "Error cleaning up expired session", { sessionId: session.id });
    }
  }
};

module.exports = { runSessionCleanup };
