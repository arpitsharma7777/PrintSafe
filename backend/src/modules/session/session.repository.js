const pool = require("../../config/db");
const logger = require("../../utils/logger");

const notificationTails = new Map();

// Reserve the notification turn while PostgreSQL still orders this session's writers.
const reserveNotification = (sessionId) => {
  const previous = notificationTails.get(sessionId) || Promise.resolve();
  let release;
  const tail = new Promise(resolve => { release = resolve; });
  notificationTails.set(sessionId, tail);
  return async (notify) => {
    await previous;
    try {
      notify?.();
    } catch (error) {
      logger.warn(error, "Failed to emit a committed session job notification");
    } finally {
      release();
      if (notificationTails.get(sessionId) === tail) notificationTails.delete(sessionId);
    }
  };
};

const EXPIRY_SWEEP_SIZE = 100;

const findExpiredActiveSessions = async (after) => {
  const values = after ? [EXPIRY_SWEEP_SIZE, after.expires_at, after.id] : [EXPIRY_SWEEP_SIZE];
  const query = `
    SELECT id, expires_at::text AS expires_at
    FROM sessions
    WHERE status = 'ACTIVE'
      AND expires_at <= statement_timestamp()
      ${after ? "AND (expires_at, id) > ($2::timestamptz, $3::uuid)" : ""}
    ORDER BY sessions.expires_at, id
    LIMIT $1;
  `;
  const result = await pool.query(query, values);
  return result.rows;
};

const readSessionState = async (sessionId, db = pool) => {
  const { rows } = await db.query(
    `SELECT id, shop_id, status, expires_at, closed_at, created_at, updated_at,
            expires_at <= clock_timestamp() AS deadline_passed
     FROM sessions WHERE id = $1`,
    [sessionId]
  );
  return rows[0] || null;
};

const withSessionLock = async (sessionId, operation, afterCommit) => {
  const client = await pool.connect();
  let committing = false;
  let committed = false;
  let discardClient = false;
  let notification;
  let result;
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
    const session = await readSessionState(sessionId, client);
    result = await operation(client, session);
    if (afterCommit && session) notification = reserveNotification(session.id);
    committing = true;
    await client.query("COMMIT");
    committed = true;
    return result;
  } catch (error) {
    if (committing) {
      discardClient = true;
      error.sessionCommitUncertain = true;
    } else {
      try { await client.query("ROLLBACK"); } catch { discardClient = true; }
    }
    throw error;
  } finally {
    client.release(discardClient);
    if (notification) await notification(committed ? () => afterCommit(result) : undefined);
  }
};

module.exports = { EXPIRY_SWEEP_SIZE, findExpiredActiveSessions, readSessionState, withSessionLock };
