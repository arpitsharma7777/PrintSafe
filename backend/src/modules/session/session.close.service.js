const logger = require("../../utils/logger");
const { emitToShop } = require("../../socket/jobSocket");
const SOCKET_EVENTS = require("../../socket/socketEvents");
const { removeUploadedFile } = require("../jobs/jobs.service");
const { getJobFilePath } = require("../jobs/fileStorage");
const { withSessionLock } = require("./session.repository");
const { invalidateSessionCache } = require("./session.service");

const endSession = async (sessionId, status) => {
  const { session, jobs } = await withSessionLock(sessionId, async (client, state) => {
    if (!state) return { session: null, jobs: [] };
    const { deadline_passed, ...session } = state;
    if (session.status !== "ACTIVE" || (status === "EXPIRED" && !deadline_passed)) {
      return { session, jobs: [] };
    }

    const updated = await client.query(
      `UPDATE sessions
       SET status = $2::varchar,
           closed_at = CASE WHEN $2::varchar = 'CLOSED' THEN NOW() ELSE closed_at END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, shop_id, status, expires_at, closed_at, created_at, updated_at`,
      [sessionId, status]
    );
    const deleted = await client.query(
      `UPDATE jobs SET status = 'DELETED', deleted_at = NOW(), updated_at = NOW()
       WHERE session_id = $1 AND status IN ('PENDING', 'PRINTED', 'FAILED')
       RETURNING id, session_id, storage_key, status`,
      [sessionId]
    );
    return { session: updated.rows[0], jobs: deleted.rows };
  }, ({ session, jobs }) => {
    for (const { id, session_id, status } of jobs) {
      try {
        emitToShop(session.shop_id, SOCKET_EVENTS.JOB_DELETED, { job: { id, session_id, status } });
      } catch (error) {
        logger.warn(error, "Failed to emit job:deleted during session transition", { sessionId });
      }
    }
  });

  if (!session) return null;
  await invalidateSessionCache(sessionId);
  for (const job of jobs) {
    await removeUploadedFile(getJobFilePath(job.session_id, job.storage_key));
  }
  return session;
};

const closeSession = (sessionId) => endSession(sessionId, "CLOSED");
const expireSession = (sessionId) => endSession(sessionId, "EXPIRED");

module.exports = { closeSession, expireSession };
