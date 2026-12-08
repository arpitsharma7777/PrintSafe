const pool = require("../../config/db");
const AppError = require("../../utils/AppError");
const { printerKey } = require("../../config/shopPrinterPolicy");

async function assertRetryable(jobId, db) {
  const { rows } = await db.query(
    "SELECT state FROM print_attempts WHERE job_id = $1 ORDER BY started_at DESC, id DESC LIMIT 1", [jobId]);
  if (rows[0]?.state !== "NOT_SUBMITTED") {
    throw new AppError("The previous print attempt requires operator review before printing again.", 409);
  }
}

async function reserveAttempt(db, { id, jobId, printerName, copies, pageRange }) {
  const { rowCount } = await db.query(
    `INSERT INTO print_attempts (id, job_id, printer_key, printer_name, requested_copies, page_range)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [id, jobId, printerKey(printerName), printerName, copies, pageRange],
  );
  if (!rowCount) throw new AppError("Printer is busy or the job already has an unresolved attempt.", 409);
}

async function beginCopy(id, copy) {
  const { rowCount } = await pool.query(
    `UPDATE print_attempts SET state = 'DISPATCHING', in_flight_copy = $2, updated_at = clock_timestamp()
     WHERE id = $1 AND state = 'PREPARING' AND released_at IS NULL AND accepted_copies = $2 - 1`, [id, copy]);
  if (!rowCount) throw new AppError("Print attempt no longer owns the next copy.", 409);
}

async function acceptCopy(id, copy) {
  const { rowCount } = await pool.query(
    `UPDATE print_attempts SET state = 'PREPARING', accepted_copies = in_flight_copy,
       in_flight_copy = NULL, updated_at = clock_timestamp()
     WHERE id = $1 AND state = 'DISPATCHING' AND released_at IS NULL AND in_flight_copy = $2`, [id, copy]);
  if (!rowCount) throw new AppError("Could not record adapter acceptance.", 500);
}

async function finishAttempt(db, id, accepted) {
  const { rowCount } = await db.query(
    `UPDATE print_attempts SET state = $2, in_flight_copy = NULL,
       updated_at = clock_timestamp(), released_at = clock_timestamp()
     WHERE id = $1 AND released_at IS NULL AND
       (($2 = 'ACCEPTED' AND state = 'PREPARING' AND accepted_copies = requested_copies) OR
        ($2 = 'NOT_SUBMITTED' AND state IN ('PREPARING', 'DISPATCHING') AND accepted_copies = 0))`,
    [id, accepted ? "ACCEPTED" : "NOT_SUBMITTED"],
  );
  if (!rowCount) throw new AppError("Could not settle the owned print attempt.", 500);
}

async function preserveForReview(id) {
  await pool.query(
    `UPDATE print_attempts SET state = 'REVIEW', updated_at = clock_timestamp(), released_at = clock_timestamp()
     WHERE id = $1 AND released_at IS NULL AND state IN ('PREPARING', 'DISPATCHING')`, [id]);
}

async function listPrintAttempts(jobId, shopId) {
  const { rows } = await pool.query(
    `SELECT a.id, a.printer_name, a.page_range, a.requested_copies, a.accepted_copies,
       a.in_flight_copy, a.state, a.started_at, a.updated_at, a.released_at
     FROM print_attempts a JOIN jobs j ON j.id = a.job_id JOIN sessions s ON s.id = j.session_id
     WHERE a.job_id = $1 AND s.shop_id = $2 ORDER BY a.started_at DESC, a.id DESC LIMIT 50`, [jobId, shopId]);
  return rows;
}

module.exports = { assertRetryable, reserveAttempt, beginCopy, acceptCopy, finishAttempt, preserveForReview, listPrintAttempts };
