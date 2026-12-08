const pool = require("../../config/db");

const JOB_COLUMNS = `
  id,
  session_id,
  original_filename,
  storage_key,
  mime_type,
  file_size_bytes,
  page_count,
  status,
  printed_at,
  deleted_at,
  failed_at,
  failure_reason,
  created_at,
  updated_at
`;

const findJobById = async (jobId, db = pool) => {
  const query = `
    SELECT ${JOB_COLUMNS}
    FROM jobs
    WHERE id = $1;
  `;

  const result = await db.query(query, [jobId]);
  return result.rows[0] || null;
};

const findJobWithShopById = async (jobId) => {
  const query = `
    SELECT
      jobs.*,
      sessions.shop_id
    FROM jobs
    INNER JOIN sessions ON jobs.session_id = sessions.id
    WHERE jobs.id = $1;
  `;

  const result = await pool.query(query, [jobId]);
  return result.rows[0] || null;
};

const markPendingJobPrinted = async (jobId, db) => {
  const query = `
    UPDATE jobs
    SET
      status = 'PRINTED',
      printed_at = NOW(),
      updated_at = NOW()
    WHERE id = $1
      AND status = 'PRINTING'
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await db.query(query, [jobId]);
  return result.rows[0] || null;
};

const findNonDeletedJobsBySessionId = async (sessionId) => {
  const query = `
    SELECT ${JOB_COLUMNS}
    FROM jobs
    WHERE session_id = $1
      AND status IN ('PENDING', 'PRINTING', 'PRINTED', 'FAILED');
  `;

  const result = await pool.query(query, [sessionId]);
  return result.rows;
};

const markJobPrinting = async (jobId, sessionId, db) => {
  const query = `
    UPDATE jobs
    SET
      status = 'PRINTING',
      updated_at = NOW()
    WHERE id = $1
      AND session_id = $2
      AND status IN ('PENDING', 'FAILED')
      AND EXISTS (SELECT 1 FROM sessions
                  WHERE id = $2 AND status = 'ACTIVE' AND expires_at > clock_timestamp())
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await db.query(query, [jobId, sessionId]);
  return result.rows[0] || null;
};

const settleFailedPrint = async (jobId, sessionId, failureReason, eligible, db) => {
  const { rows } = await db.query(
    `UPDATE jobs
     SET status = CASE WHEN $4 THEN 'FAILED' ELSE 'DELETED' END,
         failed_at = NOW(),
         failure_reason = $3,
         deleted_at = CASE WHEN $4 THEN deleted_at ELSE NOW() END,
         updated_at = NOW()
     WHERE id = $1 AND session_id = $2 AND status = 'PRINTING'
     RETURNING ${JOB_COLUMNS}`,
    [jobId, sessionId, failureReason, eligible]
  );
  return rows[0] || null;
};

module.exports = {
  findJobById,
  findJobWithShopById,
  markPendingJobPrinted,
  findNonDeletedJobsBySessionId,
  markJobPrinting,
  settleFailedPrint,
};
