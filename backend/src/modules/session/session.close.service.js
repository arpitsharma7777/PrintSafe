const logger = require("../../utils/logger");
const { emitToShop } = require("../../socket/jobSocket");
const SOCKET_EVENTS = require("../../socket/socketEvents");
const { BATCH_SIZE, enqueueSource, tryPurge } = require("../cleanup/purge.service");
const { withSessionLock } = require("./session.repository");
const { invalidateSessionCache } = require("./session.service");

const endSession = async (sessionId, status, shopId) => {
  const { session, artifacts = [] } = await withSessionLock(sessionId, async (client, state) => {
    if (!state || (shopId !== undefined && state.shop_id !== shopId)) {
      return { session: null, jobs: [] };
    }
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
    const artifacts = [];
    for (const job of deleted.rows) artifacts.push(await enqueueSource(client, job));
    return { session: updated.rows[0], jobs: deleted.rows, artifacts };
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
  for (const artifact of artifacts.slice(0, BATCH_SIZE)) await tryPurge(artifact);
  return session;
};

const closeSession = (sessionId, shopId) => endSession(sessionId, "CLOSED", shopId);
const expireSession = (sessionId) => endSession(sessionId, "EXPIRED");

module.exports = { closeSession, expireSession };
