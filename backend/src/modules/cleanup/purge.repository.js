const pool = require("../../config/db");
const { win32 } = require("node:path");
const { describeArtifact } = require("../jobs/fileStorage");

async function transaction(client, work) {
  await client.query("BEGIN");
  try {
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { client.purgeConnectionUncertain = true; }
    throw error;
  }
}

async function enqueue(db, { kind, key, sessionId = null, jobId = null, identity = null }) {
  await db.query(
    `INSERT INTO document_purges (artifact_kind, artifact_key, session_id, job_id, file_identity)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (artifact_kind, artifact_key) DO NOTHING`,
    [kind, key, sessionId, jobId, identity]);
}

async function lockArtifact(client, { kind, key, sessionId }) {
  if (sessionId) await client.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [sessionId]);
  const { rows } = await client.query(
    "SELECT * FROM document_purges WHERE artifact_kind = $1 AND artifact_key = $2 FOR UPDATE",
    [kind, key]);
  return rows[0];
}

async function isEligible(client, { kind, key, sessionId, jobId, name }, fileIdentity) {
  if (kind === "STAGED") return true;
  const { rowCount } = await client.query("SELECT id FROM sessions WHERE id = $1", [sessionId]);
  if (!rowCount) {
    if (kind !== "SOURCE" || !fileIdentity) return false;
    // With no session row to lock, fence reference writes in sessions-then-jobs order.
    // NOWAIT lets an in-progress writer finish and the next sweep try again.
    await client.query("LOCK TABLE sessions, jobs IN SHARE MODE NOWAIT");
    const session = await client.query("SELECT id FROM sessions WHERE id = $1", [sessionId]);
    if (session.rowCount) return false;
    const references = await client.query(
      `SELECT 1 FROM jobs
       WHERE status IN ('PENDING', 'PRINTING', 'FAILED') AND
         (session_id = $2 OR lower(replace(storage_key, chr(92), '/')) = lower($1))
       LIMIT 1`,
      [key, sessionId]);
    return references.rowCount === 0;
  }
  const { rows } = await client.query(
    `SELECT id, status, session_id, storage_key FROM jobs
     WHERE storage_key = $1 OR (session_id = $2 AND
       (id = $3 OR status IN ('PENDING', 'PRINTING', 'FAILED') OR
        lower(regexp_replace(replace(storage_key, chr(92), '/'), '^.*/', '')) = lower($4)))`,
    [key, sessionId, jobId, name]);
  if (kind === "SOURCE" && jobId && !fileIdentity && !rows.some(row => row.id === jobId)) return false;
  return rows.every(row => {
    if (kind === "EXTRACT" && row.id === jobId) return row.status !== "PRINTING";
    const terminal = ["PRINTED", "DELETED"].includes(row.status);
    if (kind === "SOURCE" && terminal) return true;
    if (row.storage_key === key || win32.basename(row.storage_key).toLowerCase() === name.toLowerCase()) return false;
    // An unrecognized live key may alias the same path. Preserve the file until ownership is clear.
    return terminal || Boolean(describeArtifact({ kind: "SOURCE", key: row.storage_key, sessionId: row.session_id }));
  });
}

async function claim(client, { kind, key }, token, now, leaseExpires, identity) {
  await client.query(
    `UPDATE document_purges
     SET state = 'RUNNING', last_outcome = NULL, error_code = NULL, next_attempt_at = NULL,
         lease_token = $3, lease_expires_at = $4, updated_at = $5,
         attempt_count = attempt_count + 1, file_identity = $6
     WHERE artifact_kind = $1 AND artifact_key = $2`,
    [kind, key, token, leaseExpires, now, identity]);
}

async function settle(db, { kind, key }, token, result, now) {
  const { state, outcome, code = null, nextAttempt = null, refund = false } = result;
  const { rowCount } = await db.query(
    `UPDATE document_purges
     SET state = $4, last_outcome = $5, error_code = $6, next_attempt_at = $7,
         lease_token = NULL, lease_expires_at = NULL, updated_at = $8,
         completed_at = CASE WHEN $4 = 'COMPLETE' THEN $8::timestamptz ELSE NULL END,
         attempt_count = attempt_count - CASE WHEN $9 THEN 1 ELSE 0 END
     WHERE artifact_kind = $1 AND artifact_key = $2
       AND lease_token IS NOT DISTINCT FROM $3::uuid`,
    [kind, key, token, state, outcome, code, nextAttempt, now, refund]);
  return rowCount === 1;
}

async function findDue(now, limit) {
  const { rows } = await pool.query(
    `SELECT artifact_kind AS kind, artifact_key AS key, session_id AS "sessionId", job_id AS "jobId"
     FROM (
       (SELECT artifact_kind, artifact_key, session_id, job_id, next_attempt_at AS due
        FROM document_purges WHERE state IN ('PENDING', 'RETRY') AND next_attempt_at <= $1
        ORDER BY next_attempt_at LIMIT $2)
       UNION ALL
       (SELECT artifact_kind, artifact_key, session_id, job_id, lease_expires_at AS due
        FROM document_purges WHERE state = 'RUNNING' AND lease_expires_at <= $1
        ORDER BY lease_expires_at LIMIT $2)
     ) AS due_artifacts ORDER BY due, artifact_kind, artifact_key LIMIT $2`,
    [now, limit]);
  return rows;
}

async function findLegacyCandidates(cursor, limit) {
  const { rows } = await pool.query(
    `SELECT page.id, page.session_id, page.storage_key,
       page.status IN ('PRINTED', 'DELETED') AND NOT EXISTS (SELECT 1 FROM document_purges
         WHERE artifact_kind = 'SOURCE' AND artifact_key = page.storage_key) AS candidate
     FROM (SELECT id, session_id, storage_key, status FROM jobs
       WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2) AS page
     ORDER BY page.id`,
    [cursor, limit]);
  return rows;
}

module.exports = { transaction, enqueue, lockArtifact, isEligible, claim, settle, findDue, findLegacyCandidates };
