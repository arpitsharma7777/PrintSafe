const express = require("express");
const pool = require("../../config/db");
const AppError = require("../../utils/AppError");
const { sendSuccess } = require("../../utils/apiResponse");
const { requireAuth } = require("../../middleware/auth.middleware");
const { helperRedeemLimiter, helperOperatorLimiter } = require("../../middleware/rateLimit.middleware");
const { windowsHelperEnabled } = require("../../config/printExecution");
const { assertSessionEligible } = require("../session/session.service");
const { assertRetryable } = require("../jobs/printAttempts.repository");
const { withShopJob } = require("../jobs/browserPrint");
const { getJobPreviewController } = require("../jobs/jobs.controller");
const { parsePageRange } = require("../jobs/pdfUtils");
const { maxPdfBytes, maxPrinters, isKey, digest, supportedPrinter } = require("./windowsHelperProtocol");
const { isValidUuid } = require("../../utils/validators");
const { createCode, redeemCode, revokePairing } = require("./helperPairing");

const router = express.Router();
function requireHelperEnabled(req, res, next) {
  if (!windowsHelperEnabled) return next(new AppError("Direct Windows printing is disabled.", 403));
  res.set("Cache-Control", "private, no-store");
  return next();
}

const operatorRoute = [requireHelperEnabled, requireAuth, helperOperatorLimiter];

router.post("/pairing-code", ...operatorRoute, async (req, res) => {
  return sendSuccess(res, 201, "Pairing code generated", await createCode(req.operator));
});

router.post("/redeem", requireHelperEnabled, helperRedeemLimiter, async (req, res) => {
  const header = req.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return sendSuccess(res, 200, "Windows helper paired", await redeemCode(req.body?.code, token));
});

router.delete("/pair", ...operatorRoute, async (req, res) => {
  await revokePairing(req.operator.id);
  return res.sendStatus(204);
});

async function helperInventory(operatorId, db = pool) {
  const { rows: [helper] } = await db.query(
    `SELECT pairing_digest, printers, COALESCE(last_seen > clock_timestamp() - interval '35 seconds', false) AS online
     FROM windows_print_helpers WHERE operator_id = $1 AND expires_at > clock_timestamp()`, [operatorId]);
  return helper;
}

router.get("/", ...operatorRoute, async (req, res) => {
  const helper = await helperInventory(req.operator.id);
  return sendSuccess(res, 200, "Windows helper status", {
    paired: !!helper, online: helper?.online ?? false, printers: helper?.online ? helper.printers : [],
  });
});

async function queueHelperAttempt(job, operator, options) {
  const { printerName, copies, pageRange, color = "default" } = options ?? {};
  if (!supportedPrinter(printerName)) throw new AppError("Select a printer detected by your helper.", 400);
  if (!Number.isInteger(copies) || copies < 1 || copies > 20) throw new AppError("Choose 1 to 20 copies.", 400);
  if (!["default", "color", "monochrome"].includes(color)) throw new AppError("Choose a valid color setting.", 400);
  const selection = parsePageRange(pageRange);

  // Merge validated, overlapping ranges without expanding a potentially large selection.
  const intervals = [];
  for (const interval of (selection.intervals ?? []).sort((a, b) => a.start - b.start)) {
    const last = intervals.at(-1);
    if (last && interval.start <= last.end + 1) last.end = Math.max(last.end, interval.end);
    else intervals.push(interval);
  }
  const range = selection.kind === "all" ? "all" : intervals.map(({ start, end }) =>
    start === end ? String(start) : start + "-" + end).join(",");

  await withShopJob(job, operator, async (db, session, current) => {
    assertSessionEligible(session);
    if (!["PENDING", "FAILED"].includes(current.status)) throw new AppError("This job cannot be printed.", 409);
    if (current.status === "FAILED") await assertRetryable(current.id, db);
    if (Number(current.file_size_bytes) > maxPdfBytes) throw new AppError("Direct printing supports PDFs up to 2 MiB.", 400);
    if (intervals.length && (!current.page_count || intervals.at(-1).end > current.page_count)) {
      throw new AppError("Choose pages within the PDF page count.", 400);
    }
    const helper = await helperInventory(operator.id, db);
    if (!helper?.online) throw new AppError("The Windows helper is offline.", 409);
    if (!helper.printers.includes(printerName)) throw new AppError("The selected printer is unavailable.", 409);
    const { rowCount } = await db.query(
      `INSERT INTO browser_print_attempts
         (job_id, operator_id, helper_digest, helper_printer, helper_range, helper_copies, helper_state, helper_color)
       VALUES ($1, $2, $3, $4, $5, $6, 'QUEUED', $7)
       ON CONFLICT (job_id) WHERE resolved_at IS NULL DO NOTHING`,
      [job.id, operator.id, helper.pairing_digest, printerName, range, copies, color]);
    if (!rowCount) throw new AppError("This job already has an unresolved print attempt.", 409);
  });
}

async function authenticateHelper(req, res, next) {
  const header = req.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const slug = req.body?.shopSlug;
  if (!isKey(token) || typeof slug !== "string" || !slug.trim() || slug.length > 255) {
    throw new AppError("Windows helper pairing required.", 401);
  }
  req.helperDigest = digest(token);
  const { rows: [operator] } = await pool.query(
    `SELECT o.id, o.shop_id FROM windows_print_helpers h
     JOIN operators o ON o.id = h.operator_id JOIN shops s ON s.id = o.shop_id
     WHERE h.pairing_digest = $1 AND h.expires_at > clock_timestamp() AND o.is_active AND s.is_active AND s.slug = $2`,
    [req.helperDigest, slug]);
  if (!operator) throw new AppError("Windows helper pairing required.", 401);
  req.operator = operator;
  return next();
}

router.post("/disconnect", requireHelperEnabled, authenticateHelper, async (req, res) => {
  await pool.query("DELETE FROM windows_print_helpers WHERE operator_id = $1 AND pairing_digest = $2",
    [req.operator.id, req.helperDigest]);
  return res.sendStatus(204);
});

router.post("/poll", requireHelperEnabled, authenticateHelper, async (req, res, next) => {
  const printers = req.body?.printers;
  if (!Array.isArray(printers) || printers.length > maxPrinters || !printers.every(supportedPrinter)) {
    throw new AppError("Invalid Windows printer inventory.", 400);
  }
  const heartbeat = await pool.query(
    `UPDATE windows_print_helpers SET last_seen = clock_timestamp(), printers = $3,
       expires_at = CASE WHEN expires_at < clock_timestamp() + interval '29 days'
         THEN clock_timestamp() + interval '30 days' ELSE expires_at END
     WHERE operator_id = $1 AND pairing_digest = $2 AND expires_at > clock_timestamp()`,
    [req.operator.id, req.helperDigest, JSON.stringify(printers)]);
  if (!heartbeat.rowCount) return res.sendStatus(401);
  const { rows: [pending] } = await pool.query(
    `SELECT a.id, a.job_id, j.session_id FROM browser_print_attempts a
     JOIN jobs j ON j.id = a.job_id JOIN sessions s ON s.id = j.session_id
     WHERE a.operator_id = $1 AND a.helper_digest = $2 AND s.shop_id = $3 AND a.resolved_at IS NULL
       AND a.helper_state = 'QUEUED' AND a.started_at > clock_timestamp() - interval '45 seconds'
       AND s.status = 'ACTIVE' AND s.expires_at > clock_timestamp() AND j.status IN ('PENDING', 'FAILED')
       AND a.helper_printer = ANY($4::text[])
     ORDER BY a.started_at LIMIT 1`,
    [req.operator.id, req.helperDigest, req.operator.shop_id, printers]);
  if (!pending) return res.sendStatus(204);

  const instructions = await withShopJob({ id: pending.job_id, session_id: pending.session_id }, req.operator,
    async (db, session, job) => {
      if (session.status !== "ACTIVE" || session.deadline_passed || !["PENDING", "FAILED"].includes(job.status)) return null;
      const active = await db.query(
        `SELECT operator_id FROM windows_print_helpers
         WHERE operator_id = $1 AND pairing_digest = $2 AND expires_at > clock_timestamp() FOR UPDATE`,
        [req.operator.id, req.helperDigest]);
      if (!active.rowCount || res.destroyed) return null;
      const { rows: [attempt] } = await db.query(
        `UPDATE browser_print_attempts SET helper_state = 'DISPATCHING', helper_claimed_at = clock_timestamp()
         WHERE id = $1 AND operator_id = $2 AND helper_digest = $3 AND resolved_at IS NULL
           AND helper_state = 'QUEUED' AND started_at > clock_timestamp() - interval '45 seconds'
           AND NOT EXISTS (SELECT 1 FROM browser_print_attempts
             WHERE helper_digest = $3 AND resolved_at IS NULL AND helper_state = 'DISPATCHING')
         RETURNING id, helper_printer AS printer, helper_range AS "pageRange", helper_copies AS copies, helper_color AS color,
           GREATEST(0, LEAST(15000, floor(extract(epoch FROM ($4::timestamptz - clock_timestamp())) * 1000)))::int AS "submitMs"`,
        [pending.id, req.operator.id, req.helperDigest, session.expires_at]);
      return attempt ?? null;
    });
  if (!instructions) return res.sendStatus(204);
  res.set("X-PrintSafe-Dispatch", Buffer.from(JSON.stringify(instructions)).toString("base64url"));
  req.params.jobId = pending.job_id;
  return getJobPreviewController(req, res, next);
});

router.post("/attempts/:attemptId", requireHelperEnabled, authenticateHelper, async (req, res) => {
  const { attemptId } = req.params;
  const { state } = req.body;
  if (!isValidUuid(attemptId) || !["ACCEPTED", "NOT_SUBMITTED", "REVIEW"].includes(state)) {
    throw new AppError("Invalid helper outcome.", 400);
  }
  const { rowCount } = await pool.query(
    `UPDATE browser_print_attempts SET helper_state = $4
     WHERE id = $1 AND helper_digest = $2 AND operator_id = $3 AND resolved_at IS NULL
       AND helper_state IN ('DISPATCHING', $4)`,
    [attemptId, req.helperDigest, req.operator.id, state]);
  if (!rowCount) throw new AppError("The print attempt is no longer owned by this helper.", 409);
  return res.sendStatus(204);
});

module.exports = { router, requireHelperEnabled, queueHelperAttempt };
