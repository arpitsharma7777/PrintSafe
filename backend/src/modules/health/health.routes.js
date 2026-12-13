const express = require("express");
const pool = require("../../config/db");
const { checkRedisHealth } = require("../../config/redis");

const router = express.Router();

const { readdirSync } = require("node:fs");
const path = require("node:path");
let migrations;
const { verifyPrivateStorage } = require("../jobs/fileStorage");
const profile = require("../../config/storage").storageConfig();
const cloud = profile.driver === "s3";
const { browserPrintingEnabled, windowsHelperEnabled } = require("../../config/printExecution");

async function productionDatabaseReady() {
  migrations ??= readdirSync(path.join(__dirname, "../../../db/migrations")).filter(f => f.endsWith(".sql")).sort();
  const client = await pool.connect();
  let discard = false;
  try {
    // Referencing the columns also checks that the runtime search path and privileges work.
    const { rows } = await client.query({
      text: `WITH schema_probe AS (
        SELECT FROM
          (SELECT id, shop_id, status, expires_at, closed_at, created_at, updated_at FROM sessions) s,
          (SELECT id, session_id, original_filename, storage_key, mime_type, file_size_bytes, page_count,
                  status, printed_at, deleted_at, failed_at, failure_reason, created_at, updated_at FROM jobs) j,
          (SELECT id, name, slug, phone, address, is_active, settings, created_at, updated_at FROM shops) sh,
          (SELECT id, shop_id, email, password_hash, name, is_active, created_at, updated_at FROM operators) o,
          (SELECT artifact_kind, artifact_key, session_id, job_id, state, last_outcome, error_code,
                  attempt_count, file_identity, next_attempt_at, lease_token, lease_expires_at, created_at,
                  updated_at, completed_at FROM document_purges) d,
          (SELECT id, job_id, printer_key, printer_name, requested_copies, page_range, accepted_copies,
                  in_flight_copy, state, started_at, updated_at, released_at FROM print_attempts) p,
          (SELECT token_digest, expires_at FROM operator_session_revocations) r,
          (SELECT id, code_digest, email, created_at, expires_at, revoked_at, redeemed_at FROM shop_registration_invites) i
          ${browserPrintingEnabled ? ", (SELECT id, job_id, operator_id, started_at, resolved_at, outcome FROM browser_print_attempts) b" : ""}
          ${windowsHelperEnabled ? ", (SELECT operator_id, pairing_digest, expires_at, last_seen, printers FROM windows_print_helpers) h, (SELECT helper_digest, helper_state, helper_printer, helper_range, helper_copies, helper_claimed_at, helper_color FROM browser_print_attempts) hp, (SELECT operator_id, shop_id, code_digest, expires_at FROM windows_print_pairing_codes) pc" : ""}
        LIMIT 0
      ) SELECT filename FROM schema_migrations WHERE NOT EXISTS (SELECT FROM schema_probe)
          AND (SELECT count(*) FROM pg_index WHERE indisunique AND indisvalid AND indexrelid IN
               (to_regclass('operators_normalized_email_uidx'), to_regclass('print_attempts_one_unresolved_job_idx'),
                to_regclass('print_attempts_one_printer_owner_idx'))) = 3
          ${browserPrintingEnabled ? `AND EXISTS (SELECT 1 FROM pg_index WHERE indisunique AND indisvalid
            AND indexrelid=to_regclass('browser_print_attempts_one_unresolved_job_idx'))` : ""}
          ${cloud ? `AND EXISTS (
            SELECT 1 FROM document_object_inventory WHERE singleton AND storage_scope=$1 AND quarantine_count=0
              AND last_scan > clock_timestamp() - interval '3 minutes'
          ) AND NOT EXISTS (SELECT 1 FROM jobs WHERE storage_key NOT LIKE 'printsafe/v1/%'
                             AND status IN ('PENDING','PRINTING','FAILED'))` : ""}`,
      query_timeout: 1500,
      ...(cloud && { values: [profile.scope] }),
    });
    const names = rows.map(row => row.filename).sort();
    return names.length === migrations.length && names.every((name, i) => name === migrations[i]);
  } catch {
    discard = true;
    return false;
  } finally {
    client.release(discard);
  }
}

let inFlight;
let lastCheck;
function productionCheck() {
  if (cloud && lastCheck && Date.now() - lastCheck.at < 10_000) return lastCheck.result;
  if (!inFlight) {
    inFlight = Promise.all([
      productionDatabaseReady().catch(() => false),
      checkRedisHealth().then(result => result.status === "UP", () => false),
      (cloud ? require("../jobs/objectStorage").verifyBucket() : verifyPrivateStorage()).then(() => true, () => false),
    ]).then(result => {
      if (cloud) lastCheck = { at: Date.now(), result };
      return result;
    }).finally(() => { inFlight = undefined; });
  }
  return inFlight;
}

router.get("/live", (req, res) => res.sendStatus(200));

router.get("/", async (req, res) => {
  if (process.env.NODE_ENV === "production") {
    let timer;
    try {
      const [database, redis, storage] = await Promise.race([
        productionCheck(),
        new Promise(resolve => { timer = setTimeout(() => resolve([]), 4000); }),
      ]);
      const ready = Boolean(database && redis && storage);
      const status = up => ({ status: up ? "UP" : "DOWN" });
      return res.status(ready ? 200 : 503).set("Cache-Control", "no-store").json({
        success: ready, data: { ...status(ready), database: status(database), redis: status(redis), storage: status(storage) },
      });
    } finally { clearTimeout(timer); }
  }
  let dbStatus = "DOWN";
  let dbLatency = null;

  try {
    const start = Date.now();
    await pool.query("SELECT 1");
    dbLatency = Date.now() - start;
    dbStatus = "UP";
  } catch {
    // Readiness reports the service status without returning connection diagnostics.
  }

  const redisHealth = await checkRedisHealth();

  const isHealthy = dbStatus === "UP" && redisHealth.status === "UP";
  const overallStatus = isHealthy ? "UP" : (dbStatus === "UP" ? "DEGRADED" : "DOWN");

  return res.status(overallStatus === "DOWN" ? 503 : 200).json({
    success: overallStatus !== "DOWN",
    message: overallStatus === "UP" ? "PrintSafe is healthy" : `PrintSafe is ${overallStatus.toLowerCase()}`,
    data: {
      status: overallStatus,
      database: {
        status: dbStatus,
        latencyMs: dbLatency,
        ...(dbStatus === "DOWN" && { error: "Database unavailable" }),
      },
      redis: redisHealth,
    },
  });
});

module.exports = router;
