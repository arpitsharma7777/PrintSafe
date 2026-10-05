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

const findJobById = async (jobId) => {
  const query = `
    SELECT ${JOB_COLUMNS}
    FROM jobs
    WHERE id = $1;
  `;

  const result = await pool.query(query, [jobId]);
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

const markPendingJobPrinted = async (jobId) => {
  const query = `
    UPDATE jobs
    SET
      status = 'PRINTED',
      printed_at = NOW(),
      updated_at = NOW()
    WHERE id = $1
      AND status IN ('PENDING', 'PRINTING')
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await pool.query(query, [jobId]);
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

const markJobPrinting = async (jobId) => {
  const query = `
    UPDATE jobs
    SET
      status = 'PRINTING',
      updated_at = NOW()
    WHERE id = $1
      AND status IN ('PENDING', 'FAILED')
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await pool.query(query, [jobId]);
  return result.rows[0] || null;
};

const markJobFailed = async (jobId, failureReason) => {
  const query = `
    UPDATE jobs
    SET
      status = 'FAILED',
      failed_at = NOW(),
      failure_reason = $2,
      updated_at = NOW()
    WHERE id = $1
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await pool.query(query, [jobId, failureReason]);
  return result.rows[0] || null;
};

module.exports = {
  findJobById,
  findJobWithShopById,
  markPendingJobPrinted,
  findNonDeletedJobsBySessionId,
  markJobPrinting,
  markJobFailed,
};
