require("dotenv").config({ quiet: true });
const fs = require("node:fs/promises");
const path = require("node:path");
const pool = require("../src/config/db");
const logger = require("../src/utils/logger");

const baseline = "001_create_sessions_and_jobs.sql";
const shopBackfill = "003_add_shop_id_to_sessions.sql";
const migrationsDir = path.join(__dirname, "migrations");
const baselineColumns = {
  sessions: {
    id: "uuid", status: "character varying", expires_at: "timestamp with time zone",
    closed_at: "timestamp with time zone", created_at: "timestamp with time zone", updated_at: "timestamp with time zone",
  },
  jobs: {
    id: "uuid", session_id: "uuid", original_filename: "character varying", storage_key: "text",
    mime_type: "character varying", file_size_bytes: "bigint", status: "character varying",
    printed_at: "timestamp with time zone", deleted_at: "timestamp with time zone", failed_at: "timestamp with time zone",
    failure_reason: "text", created_at: "timestamp with time zone", updated_at: "timestamp with time zone",
  },
};

async function transaction(client, action) {
  await client.query("BEGIN");
  try {
    await action();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function adoptLegacyBaseline(client) {
  const { rows: [tables] } = await client.query(
    "SELECT to_regclass('public.sessions') IS NOT NULL AS sessions, to_regclass('public.jobs') IS NOT NULL AS jobs");
  if (!tables.sessions && !tables.jobs) return false;
  if (tables.sessions && tables.jobs) {
    const { rows: columns } = await client.query(
      `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('sessions', 'jobs')`);
    const { rows: constraints } = await client.query(
      `SELECT conname, contype, convalidated, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint WHERE conrelid IN ('public.sessions'::regclass, 'public.jobs'::regclass)`);
    const hasConstraint = (name, type, pattern) => constraints.some(row =>
      row.conname === name && row.contype === type && row.convalidated && pattern.test(row.definition));
    const validColumns = Object.entries(baselineColumns).every(([table, types]) =>
      Object.entries(types).every(([name, type]) => columns.some(row =>
        row.table_name === table && row.column_name === name && row.data_type === type &&
        (/^(?:closed_at|printed_at|deleted_at|failed_at|failure_reason)$/.test(name) || row.is_nullable === "NO"))));
    if (validColumns &&
        hasConstraint("sessions_pkey", "p", /PRIMARY KEY \(id\)/) &&
        hasConstraint("jobs_pkey", "p", /PRIMARY KEY \(id\)/) &&
        hasConstraint("sessions_status_check", "c", /status.*ACTIVE.*EXPIRED.*CLOSED/) &&
        hasConstraint("jobs_status_check", "c", /status.*PENDING.*PRINTING.*PRINTED.*DELETED.*FAILED/) &&
        hasConstraint("jobs_file_size_positive_check", "c", /file_size_bytes\s*>\s*0/) &&
        hasConstraint("jobs_session_id_fk", "f", /FOREIGN KEY \(session_id\) REFERENCES (?:public\.)?sessions\(id\) ON DELETE CASCADE/)) {
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [baseline]);
      return true;
    }
  }
  throw new Error("Legacy sessions and jobs do not match migration 001. Reconcile the schema before migration.");
}

async function guardLegacyBackfill(client, approvedSlug) {
  await client.query("LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE");
  const { rows: [state] } = await client.query(
    `SELECT EXISTS (SELECT 1 FROM sessions) AS populated,
       EXISTS (SELECT 1 FROM shops WHERE slug = 'abc-digital-prints') AS has_legacy_shop`);
  if (state.populated && (!state.has_legacy_shop || approvedSlug !== "abc-digital-prints")) {
    throw new Error("Migration 003 requires a verified legacy shop mapping. Review existing session ownership.");
  }
}

async function migrate(client, approvedSlug) {
  await client.query("SET search_path TO public");
  await client.query("SET lock_timeout TO '5s'");
  await client.query("SELECT pg_advisory_lock(1300319021, 1)");
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename VARCHAR(255) PRIMARY KEY,
    executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const files = (await fs.readdir(migrationsDir)).filter(file => file.endsWith(".sql")).sort();
  const { rows } = await client.query("SELECT filename FROM schema_migrations");
  const applied = new Set(rows.map(row => row.filename));
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
    await transaction(client, async () => {
      if (file === baseline && await adoptLegacyBaseline(client)) return;
      if (file === shopBackfill) await guardLegacyBackfill(client, approvedSlug);
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
    });
    logger.info({ migration: file }, "Migration recorded");
  }
}

async function main() {
  let client;
  try {
    client = await pool.connect();
    await migrate(client, process.env.PRINTSAFE_APPROVE_LEGACY_SHOP_BACKFILL);
  } catch (error) {
    logger.error({ code: error.code, message: error.code ? "Database rejected migration" : error.message }, "Database migration failed");
    process.exitCode = 1;
  } finally {
    // Destroying the dedicated connection also releases its session-level advisory lock.
    client?.release(true);
    await pool.end();
  }
}

if (require.main === module) void main();

module.exports = { migrate, adoptLegacyBaseline, guardLegacyBackfill };
