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

const createJob = async ({
  sessionId,
  originalFilename,
  storageKey,
  mimeType,
  fileSizeBytes,
  pageCount,
}, db = pool) => {
  const query = `
    INSERT INTO jobs (
      session_id,
      original_filename,
      storage_key,
      mime_type,
      file_size_bytes,
      page_count
    )
    SELECT $1, $2, $3, $4, $5, $6 FROM sessions
    WHERE id = $1 AND status = 'ACTIVE' AND expires_at > clock_timestamp()
    RETURNING ${JOB_COLUMNS};
  `;

  const values = [
    sessionId,
    originalFilename,
    storageKey,
    mimeType,
    fileSizeBytes,
    pageCount ?? null,
  ];

  const result = await db.query(query, values);
  return result.rows[0];
};

const getActiveQueueJobs = async (shopId) => {
  const values = [];
  let shopFilter = "";

  if (shopId) {
    values.push(shopId);
    shopFilter = "AND sessions.shop_id = $1";
  }

  const query = `
    SELECT
      jobs.id,
      jobs.session_id,
      jobs.original_filename,
      jobs.storage_key,
      jobs.mime_type,
      jobs.file_size_bytes,
      jobs.page_count,
      jobs.status,
      jobs.printed_at,
      jobs.created_at,
      jobs.updated_at,
      sessions.expires_at AS session_expires_at
    FROM jobs
    INNER JOIN sessions
      ON jobs.session_id = sessions.id
    WHERE jobs.status IN ('PENDING', 'PRINTING', 'PRINTED', 'FAILED')
      AND sessions.status = 'ACTIVE'
      AND sessions.expires_at > NOW()
      ${shopFilter}
    ORDER BY jobs.created_at ASC;
  `;

  const result = await pool.query(query, values);
  return result.rows;
};

const getJobsBySessionId = async (sessionId) => {
  const query = `
    SELECT ${JOB_COLUMNS}
    FROM jobs
    WHERE session_id = $1
    ORDER BY created_at ASC;
  `;
  const result = await pool.query(query, [sessionId]);
  return result.rows;
};

const getJobHistory = async ({
  shopId,
  status,
  from,
  to,
  search,
  page = 1,
  limit = 20,
}) => {
  const conditions = ["sessions.shop_id = $1"];
  const values = [shopId];
  let paramIndex = 2;

  if (status) {
    conditions.push(`jobs.status = $${paramIndex}`);
    values.push(status);
    paramIndex += 1;
  }

  if (from) {
    conditions.push(`jobs.created_at >= $${paramIndex}`);
    values.push(from);
    paramIndex += 1;
  }

  if (to) {
    conditions.push(`jobs.created_at <= $${paramIndex}`);
    values.push(to);
    paramIndex += 1;
  }

  if (search) {
    conditions.push(`jobs.original_filename ILIKE $${paramIndex}`);
    values.push(`%${search}%`);
    paramIndex += 1;
  }

  const whereClause = conditions.join(" AND ");
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  const offset = (safePage - 1) * safeLimit;

  const countQuery = `
    SELECT COUNT(*)::int AS total
    FROM jobs
    INNER JOIN sessions ON jobs.session_id = sessions.id
    WHERE ${whereClause};
  `;
  const countResult = await pool.query(countQuery, values);
  const total = countResult.rows[0]?.total || 0;

  const dataQuery = `
    SELECT
      jobs.id,
      jobs.session_id,
      jobs.original_filename,
      jobs.storage_key,
      jobs.mime_type,
      jobs.file_size_bytes,
      jobs.page_count,
      jobs.status,
      jobs.printed_at,
      jobs.deleted_at,
      jobs.failed_at,
      jobs.failure_reason,
      jobs.created_at,
      jobs.updated_at
    FROM jobs
    INNER JOIN sessions ON jobs.session_id = sessions.id
    WHERE ${whereClause}
    ORDER BY jobs.created_at DESC
    LIMIT ${safeLimit} OFFSET ${offset};
  `;

  const dataResult = await pool.query(dataQuery, values);

  return {
    jobs: dataResult.rows,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(Math.ceil(total / safeLimit), 1),
    },
  };
};

const markJobPrinted = async (jobId) => {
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
  return result.rows[0];
};

const markJobDeleted = async (jobId) => {
  const query = `
    UPDATE jobs
    SET
      status = 'DELETED',
      deleted_at = NOW(),
      updated_at = NOW()
    WHERE id = $1
      AND status IN ('PENDING', 'PRINTING', 'PRINTED', 'FAILED')
    RETURNING ${JOB_COLUMNS};
  `;

  const result = await pool.query(query, [jobId]);
  return result.rows[0];
};

module.exports = {
  createJob,
  getActiveQueueJobs,
  getJobsBySessionId,
  getJobHistory,
  markJobPrinted,
  markJobDeleted,
};
