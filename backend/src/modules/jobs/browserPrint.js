const pool = require("../../config/db");
const AppError = require("../../utils/AppError");
const { assertSessionEligible } = require("../session/session.service");
const { withSessionLock } = require("../session/session.repository");
const { enqueueSource, tryPurge } = require("../cleanup/purge.service");
const { emitJobPrinted } = require("../../socket/jobSocket");
const { findJobById, markJobPrinting, markPendingJobPrinted } = require("./jobs.repository");
const { assertRetryable } = require("./printAttempts.repository");

const outcomes = ["OPERATOR_CONFIRMED_PRINTED", "OPERATOR_CONFIRMED_CANCELLED"];

function requireBrowserPrinting(req, res, next) {
  if (!require("../../config/printExecution").browserPrintingEnabled) {
    return next(new AppError("Browser printing is disabled on this service.", 403));
  }
  res.set("Cache-Control", "private, no-store");
  return next();
}

async function pendingAttempt(jobId, operatorId) {
  const { rows } = await pool.query(
    `SELECT id, operator_id = $2 AS can_confirm, helper_state,
       started_at <= clock_timestamp() - interval '45 seconds' AS queue_expired,
       COALESCE(helper_claimed_at <= clock_timestamp() - interval '2 minutes', false) AS claim_stale
     FROM browser_print_attempts
     WHERE job_id = $1 AND resolved_at IS NULL`, [jobId, operatorId]);
  return rows[0] ?? null;
}

async function withShopJob(job, operator, action, afterCommit) {
  return withSessionLock(job.session_id, async (db, session) => {
    if (!session || session.shop_id !== operator.shop_id) throw new AppError("Access denied for this job", 403);
    const current = await findJobById(job.id, db);
    if (!current) throw new AppError("Job not found", 404);
    return action(db, session, current);
  }, afterCommit);
}

async function startAttempt(job, operator) {
  await withShopJob(job, operator, async (db, session, current) => {
    assertSessionEligible(session);
    if (!["PENDING", "FAILED"].includes(current.status)) throw new AppError("This job cannot be printed.", 409);
    if (current.status === "FAILED") await assertRetryable(current.id, db);
    const { rowCount } = await db.query(
      `INSERT INTO browser_print_attempts (job_id, operator_id) VALUES ($1, $2)
       ON CONFLICT (job_id) WHERE resolved_at IS NULL DO NOTHING`, [job.id, operator.id]);
    if (!rowCount) throw new AppError("A browser print attempt is awaiting operator confirmation.", 409);
  });
}

async function resolveAttempt(job, operator, attemptId, outcome) {
  if (!outcomes.includes(outcome)) throw new AppError("An explicit print outcome is required.", 400);
  const { artifact } = await withShopJob(job, operator, async (db, session, current) => {
    const { rows: [attempt] } = await db.query(
      `SELECT operator_id, outcome, helper_state,
        started_at <= clock_timestamp() - interval '45 seconds' AS queue_expired,
        helper_claimed_at <= clock_timestamp() - interval '2 minutes' AS claim_stale
       FROM browser_print_attempts WHERE id = $1 AND job_id = $2 FOR UPDATE`, [attemptId, job.id]);
    if (!attempt || attempt.operator_id !== operator.id) throw new AppError("Print attempt not found", 404);
    if (attempt.outcome === outcome) return {};
    if (attempt.outcome) throw new AppError("The print attempt already has a different outcome.", 409);

    if (attempt.helper_state) {
      const printed = outcome === outcomes[0];
      const allowed = printed
        ? ["ACCEPTED", "REVIEW"].includes(attempt.helper_state) ||
          (attempt.helper_state === "DISPATCHING" && attempt.claim_stale)
        : attempt.helper_state === "NOT_SUBMITTED" || (attempt.helper_state === "QUEUED" && attempt.queue_expired);
      if (!allowed) throw new AppError("The Windows print attempt is not eligible for that outcome.", 409);
    }

    // Record the operator's evidence even when the session has closed. Never reopen it or restore deleted bytes.
    let printed;
    if (outcome === outcomes[0] && session.status === "ACTIVE" && !session.deadline_passed &&
        await markJobPrinting(job.id, current.session_id, db)) {
      printed = await markPendingJobPrinted(job.id, db);
      if (!printed) throw new AppError("Could not record the job outcome.", 409);
    }
    await db.query(
      `UPDATE browser_print_attempts SET outcome = $2, resolved_at = clock_timestamp() WHERE id = $1`, [attemptId, outcome]);
    return { printed, artifact: printed ? await enqueueSource(db, printed) : null };
  }, ({ printed }) => { if (printed) emitJobPrinted(printed); });
  await tryPurge(artifact);
}

async function assertNoPendingBrowserAttempt(db, jobId) {
  const { rowCount } = await db.query(
    "SELECT id FROM browser_print_attempts WHERE job_id = $1 AND resolved_at IS NULL", [jobId]);
  if (rowCount) throw new AppError("A browser print attempt is awaiting operator confirmation.", 409);
}

module.exports = { requireBrowserPrinting, pendingAttempt, startAttempt, resolveAttempt, assertNoPendingBrowserAttempt, withShopJob };
