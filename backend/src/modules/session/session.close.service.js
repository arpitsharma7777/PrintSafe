const fs = require("fs/promises");
const path = require("path");
const pool = require("../../config/db");
const logger = require("../../utils/logger");
const { getIo } = require("../../socket/socket");
const SOCKET_EVENTS = require("../../socket/socketEvents");
const { removeUploadedFile } = require("../jobs/jobs.service");
const { getSessionDir } = require("../jobs/fileStorage");

const invalidateSessionCache = async (sessionId) => {
  const { isRedisActive, getRedisClient } = require("../../config/redis");
  const cacheKey = `printsafe:v1:session:${sessionId}`;
  if (isRedisActive()) {
    try {
      await getRedisClient().del(cacheKey);
      logger.info({ event: "cache_invalidation", sessionId }, "Session cache invalidated");
    } catch (error) {
      logger.warn(error, "Failed to invalidate session cache", { sessionId });
    }
  }
};

const closeSession = async (sessionId) => {
  const sessionResult = await pool.query(
    `SELECT id, shop_id, status FROM sessions WHERE id = $1`,
    [sessionId]
  );
  const session = sessionResult.rows[0];
  if (!session) {
    return null;
  }

  if (session.status === "CLOSED" || session.status === "EXPIRED") {
    return session;
  }

  const jobsResult = await pool.query(
    `SELECT id, storage_key FROM jobs
     WHERE session_id = $1 AND status IN ('PENDING', 'PRINTING', 'PRINTED', 'FAILED')`,
    [sessionId]
  );

  for (const job of jobsResult.rows) {
    const filePath = path.join(getSessionDir(sessionId), path.basename(job.storage_key));
    await removeUploadedFile(filePath);

    await pool.query(
      `UPDATE jobs
       SET status = 'DELETED', deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [job.id]
    );

    try {
      const io = getIo();
      io.to(`shop:${session.shop_id}`).emit(SOCKET_EVENTS.JOB_DELETED, {
        job: { id: job.id, session_id: sessionId, status: "DELETED" },
      });
    } catch (error) {
      logger.warn(error, "Failed to emit job:deleted during session close", { sessionId });
    }
  }

  const updated = await pool.query(
    `UPDATE sessions
     SET status = 'CLOSED', closed_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING id, shop_id, status, expires_at, closed_at, created_at, updated_at`,
    [sessionId]
  );

  await invalidateSessionCache(sessionId);

  try {
    const sessionDir = getSessionDir(sessionId);
    await fs.rm(sessionDir, { recursive: true, force: true });
  } catch (error) {
    logger.warn(error, "Failed to remove session directory on close", { sessionId });
  }

  return updated.rows[0];
};

module.exports = {
  closeSession,
};
