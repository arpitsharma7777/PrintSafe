const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Client } = require("pg");
const { createClient } = require("redis");
const { adoptLegacyBaseline, guardLegacyBackfill } = require("../../db/migrate");

const migrations = path.resolve(__dirname, "../../db/migrations");

const purgeMigration = "006_document_purges.sql";
const revocationMigration = "007_operator_session_revocations.sql";
const printAttemptMigration = "008_print_attempts.sql";
const queueMigration = "009_queue_indexes.sql";

async function verifyPurgeStates(client) {
  const key = "printsafe-upload-00000000-0000-0000-0000-000000000006.pdf";
  await client.query("INSERT INTO document_purges (artifact_kind, artifact_key) VALUES ('STAGED', $1)", [key]);
  const update = mutation => client.query("UPDATE document_purges SET " + mutation + " WHERE artifact_key = $1", [key]);
  const claim = "state = 'RUNNING', last_outcome = NULL, error_code = NULL, next_attempt_at = NULL, " +
    "lease_token = gen_random_uuid(), lease_expires_at = NOW() - interval '1 second', file_identity = 'synthetic-identity'";
  const settle = "lease_token = NULL, lease_expires_at = NULL";
  for (const [name, mutation] of Object.entries({
    "pending terminal outcome": "last_outcome = 'PERSISTENT_FAILURE'",
    "pending error": "error_code = 'EBUSY'",
    "pending count": "attempt_count = 1, file_identity = 'synthetic-identity'",
    "pending schedule": "next_attempt_at = NULL",
    "running prior outcome": claim.replace("last_outcome = NULL", "last_outcome = 'TEMPORARY_FAILURE'") + ", attempt_count = 1",
    "running prior error": claim.replace("error_code = NULL", "error_code = 'EBUSY'") + ", attempt_count = 1",
    "running incomplete lease": "state = 'RUNNING', next_attempt_at = NULL",
    "running missing count": claim,
    "retry null outcome": "state = 'RETRY', error_code = 'EBUSY'",
    "retry null error": "state = 'RETRY', last_outcome = 'BLOCKED'",
    "retry temporary without attempts": "state = 'RETRY', last_outcome = 'TEMPORARY_FAILURE', error_code = 'EBUSY'",
    "retry temporary at six": "state = 'RETRY', last_outcome = 'TEMPORARY_FAILURE', error_code = 'EBUSY', attempt_count = 6, file_identity = 'synthetic-identity'",
    "completed null outcome": "state = 'COMPLETE', next_attempt_at = NULL, completed_at = NOW()",
    "completed unlink without attempt": "state = 'COMPLETE', next_attempt_at = NULL, completed_at = NOW(), last_outcome = 'REMOVED'",
    "completed missing time": "state = 'COMPLETE', next_attempt_at = NULL, last_outcome = 'ALREADY_ABSENT'",
    "failed null outcome": "state = 'FAILED', next_attempt_at = NULL, error_code = 'EIO'",
    "failed null error": "state = 'FAILED', next_attempt_at = NULL, last_outcome = 'UNCERTAIN'",
    "blocked attempt missing identity": "state = 'RETRY', last_outcome = 'BLOCKED', error_code = 'EBUSY', attempt_count = 1",
    "attempt limit": "attempt_count = 7",
    "outside path": "artifact_key = '../outside.pdf'",
  })) {
    await client.query("SAVEPOINT invalid_purge");
    await assert.rejects(update(mutation), { code: "23514" }, name);
    await client.query("ROLLBACK TO SAVEPOINT invalid_purge");
    await client.query("RELEASE SAVEPOINT invalid_purge");
  }
  const valid = [
    "file_identity = 'synthetic-reconciliation-identity'",
    claim + ", attempt_count = 1",
    settle + ", state = 'RETRY', last_outcome = 'BLOCKED', error_code = 'UNSTARTED_CLAIM', attempt_count = 0, next_attempt_at = NOW()",
    claim + ", attempt_count = 1",
    settle + ", state = 'RETRY', last_outcome = 'TEMPORARY_FAILURE', error_code = 'EBUSY', next_attempt_at = NOW()",
    claim + ", attempt_count = 6",
    settle + ", state = 'RETRY', last_outcome = 'BLOCKED', error_code = 'LIVE_REFERENCE', next_attempt_at = NOW()",
    settle + ", state = 'COMPLETE', last_outcome = 'ALREADY_ABSENT', error_code = NULL, next_attempt_at = NULL, completed_at = NOW()",
    "state = 'PENDING', last_outcome = NULL, completed_at = NULL, attempt_count = 0, next_attempt_at = NOW()",
    "state = 'COMPLETE', last_outcome = 'ALREADY_ABSENT', completed_at = NOW(), next_attempt_at = NULL",
    "state = 'PENDING', last_outcome = NULL, completed_at = NULL, next_attempt_at = NOW()",
    claim + ", attempt_count = 1",
    settle + ", state = 'COMPLETE', last_outcome = 'REMOVED', completed_at = NOW()",
    "state = 'PENDING', last_outcome = NULL, completed_at = NULL, attempt_count = 0, next_attempt_at = NOW()",
    "state = 'FAILED', last_outcome = 'PERSISTENT_FAILURE', error_code = 'UNMANAGED_ARTIFACT', next_attempt_at = NULL",
    claim + ", attempt_count = 6",
    settle + ", state = 'FAILED', last_outcome = 'UNCERTAIN', error_code = 'LEASE_EXHAUSTED'",
  ];
  for (const mutation of valid) assert.equal((await update(mutation)).rowCount, 1);
}

async function verifyPurgeUpgrade(client, filenames) {
  await client.query("BEGIN");
  try {
    await client.query("CREATE SCHEMA printsafe_purge_upgrade");
    await client.query("SET LOCAL search_path TO printsafe_purge_upgrade");
    assert.equal((await client.query("SELECT current_schema() AS name")).rows[0].name, "printsafe_purge_upgrade");
    const purgeIndex = filenames.indexOf(purgeMigration);
    assert.ok(purgeIndex >= 0);
    for (const filename of filenames.slice(0, purgeIndex)) {
      if (filename.startsWith("003_")) {
        await client.query("INSERT INTO shops (name, slug) VALUES ('Verified legacy fixture', 'abc-digital-prints')");
        const { rows: [legacy] } = await client.query(
          "INSERT INTO sessions (expires_at) VALUES (NOW() + interval '15 minutes') RETURNING id");
        await assert.rejects(guardLegacyBackfill(client), /verified legacy shop mapping/);
        await guardLegacyBackfill(client, "abc-digital-prints");
        await client.query(await fs.readFile(path.join(migrations, filename), "utf8"));
        const owner = await client.query(
          "SELECT shops.slug FROM sessions JOIN shops ON shops.id = sessions.shop_id WHERE sessions.id = $1", [legacy.id]);
        assert.equal(owner.rows[0].slug, "abc-digital-prints");
        continue;
      }
      await client.query(await fs.readFile(path.join(migrations, filename), "utf8"));
    }
    const shop = (await client.query("INSERT INTO shops (name, slug) VALUES ('Upgrade fixture', 'purge-upgrade') RETURNING id")).rows[0];
    const session = (await client.query(
      "INSERT INTO sessions (shop_id, expires_at) VALUES ($1, NOW() + interval '15 minutes') RETURNING *",
      [shop.id])).rows[0];
    const job = (await client.query(
      "INSERT INTO jobs (session_id, original_filename, storage_key, mime_type, file_size_bytes) VALUES ($1, 'upgrade.pdf', 'fixture-legacy-key', 'application/pdf', 123) RETURNING *",
      [session.id])).rows[0];
    await client.query(await fs.readFile(path.join(migrations, purgeMigration), "utf8"));
    assert.deepEqual((await client.query("SELECT * FROM sessions WHERE id = $1", [session.id])).rows, [session]);
    assert.deepEqual((await client.query("SELECT * FROM jobs WHERE id = $1", [job.id])).rows, [job]);
    await verifyPurgeStates(client);
    const { rows: [operator] } = await client.query(
      "INSERT INTO operators (shop_id, email, password_hash) VALUES ($1, 'upgrade-fixture@printsafe.test', 'unused') RETURNING id, shop_id, is_active",
      [shop.id]);
    assert.ok(filenames.includes(revocationMigration));
    await client.query(await fs.readFile(path.join(migrations, revocationMigration), "utf8"));
    assert.deepEqual((await client.query("SELECT id, shop_id, is_active FROM operators WHERE id = $1", [operator.id])).rows, [operator]);
    await verifyRevocationSchema(client);
    assert.ok(filenames.includes(printAttemptMigration));
    await client.query(await fs.readFile(path.join(migrations, printAttemptMigration), "utf8"));
    assert.deepEqual((await client.query("SELECT * FROM jobs WHERE id = $1", [job.id])).rows, [job]);
    assert.equal((await client.query("SELECT count(*)::int AS total FROM print_attempts")).rows[0].total, 0);
    await verifyPrintAttemptSchema(client);
    assert.ok(filenames.includes(queueMigration));
    await client.query(await fs.readFile(path.join(migrations, queueMigration), "utf8"));
    await verifyQueueIndexes(client);
    const registrationMigration = filenames.find(file => file.startsWith("010_"));
    assert.ok(registrationMigration);
    const registrationSql = await fs.readFile(path.join(migrations, registrationMigration), "utf8");
    await client.query("SAVEPOINT normalized_email_conflict");
    await client.query("INSERT INTO operators (shop_id, email, password_hash) VALUES ($1, $2, 'legacy')",
      [shop.id, " UPGRADE-FIXTURE@PrintSafe.Test\t"]);
    await assert.rejects(client.query(registrationSql), /Resolve duplicate normalized operator emails/);
    await client.query("ROLLBACK TO SAVEPOINT normalized_email_conflict");
    await client.query(registrationSql);
    const { rows: [preserved] } = await client.query("SELECT email, password_hash FROM operators WHERE id = $1", [operator.id]);
    assert.deepEqual(preserved, { email: "upgrade-fixture@printsafe.test", password_hash: "unused" });
    await client.query("SAVEPOINT unique_normalized_email");
    await assert.rejects(client.query("INSERT INTO operators (shop_id, email, password_hash) VALUES ($1, $2, 'duplicate')",
      [shop.id, " UPGRADE-FIXTURE@PrintSafe.Test\t"]), { code: "23505" });
    await client.query("ROLLBACK TO SAVEPOINT unique_normalized_email");
  } finally {
    await client.query("ROLLBACK");
  }
  process.stdout.write("PostgreSQL: disposable 001 through 005 upgrade preserved synthetic records; both schemas accepted 17 valid row transitions and rejected 20 invalid combinations.\n");
  process.stdout.write("PostgreSQL: disposable 006 to 007 upgrade preserved the synthetic operator and verified revocation schema.\n");
  process.stdout.write("PostgreSQL: disposable 007 to 008 upgrade preserved jobs and verified print attempt constraints.\n");
  process.stdout.write("PostgreSQL: disposable 009 to 010 upgrade preserved credentials, rejected legacy conflicts, and enforced normalized uniqueness.\n");
}

async function verifyPrintAttemptSchema(client) {
  const { rows: [record] } = await client.query(
    "SELECT to_regclass(current_schema() || '.print_attempts_one_printer_owner_idx') IS NOT NULL AS printer_lock, " +
    "to_regclass(current_schema() || '.print_attempts_one_unresolved_job_idx') IS NOT NULL AS unresolved_job");
  assert.deepEqual(record, { printer_lock: true, unresolved_job: true });
}

async function verifyQueueIndexes(client) {
  const { rows: [result] } = await client.query(
    "SELECT to_regclass(current_schema() || '.sessions_active_expiry_scan_idx') IS NOT NULL AS expiry, " +
    "to_regclass(current_schema() || '.sessions_active_shop_expiry_idx') IS NOT NULL AS shop, " +
    "to_regclass(current_schema() || '.jobs_session_created_id_idx') IS NOT NULL AS jobs");
  assert.deepEqual(result, { expiry: true, shop: true, jobs: true });
}

async function measureExpiryScan(client) {
  await client.query("BEGIN");
  try {
    const { rows: [shop] } = await client.query("INSERT INTO shops (name, slug) VALUES ('Scan fixture', 'scan-fixture') RETURNING id");
    await client.query(
      "INSERT INTO sessions (shop_id, expires_at) SELECT $1, NOW() - n * INTERVAL '1 second' FROM generate_series(1, 4000) AS fixture(n)",
      [shop.id]);
    await client.query("ANALYZE sessions");
    const measure = async sql => {
      const { rows: [plan] } = await client.query("EXPLAIN (ANALYZE, FORMAT JSON) " + sql);
      return plan["QUERY PLAN"][0];
    };
    const previous = await measure("SELECT id FROM sessions WHERE status = 'ACTIVE' AND expires_at <= clock_timestamp()");
    const bounded = await measure("SELECT id, expires_at::text FROM sessions WHERE status = 'ACTIVE' AND expires_at <= statement_timestamp() ORDER BY sessions.expires_at, id LIMIT 100");
    assert.equal(previous.Plan["Actual Rows"], 4000);
    assert.equal(bounded.Plan["Actual Rows"], 100);
    const node = bounded.Plan.Plans[0];
    assert.equal(node["Index Name"], "sessions_active_expiry_scan_idx");
    process.stdout.write(`PostgreSQL: expiry scan returned 4000 rows in ${previous["Execution Time"]} ms and bounded scan returned 100 in ${bounded["Execution Time"]} ms using the expiry index.\n`);
  } finally {
    await client.query("ROLLBACK");
  }
}

async function verifyRevocationSchema(client) {
  const { rows: [record] } = await client.query(
    "SELECT to_regclass(current_schema() || '.operator_session_revocations_expiry_idx') IS NOT NULL AS indexed, " +
    "(SELECT count(*)::int FROM operator_session_revocations) AS records");
  assert.deepEqual(record, { indexed: true, records: 0 });
}

async function verifyLegacyAdoption(client) {
  await client.query("BEGIN");
  try {
    await client.query("CREATE TABLE public.sessions (id UUID PRIMARY KEY)");
    await assert.rejects(adoptLegacyBaseline(client), /do not match migration 001/);
  } finally {
    await client.query("ROLLBACK");
  }
  await client.query("BEGIN");
  try {
    const filename = "001_create_sessions_and_jobs.sql";
    await client.query(await fs.readFile(path.join(migrations, filename), "utf8"));
    await client.query("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY)");
    assert.equal(await adoptLegacyBaseline(client), true);
    assert.deepEqual((await client.query("SELECT filename FROM schema_migrations")).rows, [{ filename }]);
  } finally {
    await client.query("ROLLBACK");
  }
}

async function checkPostgres(stage) {
  const connectionString = process.env.DATABASE_URL;
  const url = new URL(connectionString);
  const database = url.pathname.slice(1);
  assert.ok(url.protocol === "postgresql:" && url.hostname === "127.0.0.1"
    && url.username === "printsafe_test" && /^[a-f0-9]{48}$/.test(url.password)
    && /^printsafe_test_[a-f0-9]{16}$/.test(database));

  const client = new Client({ connectionString, ssl: false, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  try {
    await client.connect();
    const { rows: [identity] } = await client.query(`
      SELECT current_database() AS database, current_user AS role,
        to_regclass('public.schema_migrations') IS NULL
        AND to_regclass('public.sessions') IS NULL AS fresh
    `);
    assert.ok(identity.database === database && identity.role === "printsafe_test");
    if (stage === "preflight") {
      assert.ok(identity.fresh, "Expected a fresh PostgreSQL database");
      await verifyLegacyAdoption(client);
      return;
    }
    const expected = (await fs.readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
    const { rows } = await client.query("SELECT filename FROM public.schema_migrations");
    assert.deepEqual(rows.map(row => row.filename).sort(), expected);
    const { rows: [purge] } = await client.query(
      "SELECT to_regclass('public.document_purges') IS NOT NULL AS records, " +
      "to_regclass('public.document_purges_due_idx') IS NOT NULL AS due, " +
      "to_regclass('public.document_purges_lease_idx') IS NOT NULL AS leases, " +
      "to_regclass('public.jobs_storage_key_idx') IS NOT NULL AS storage");
    assert.deepEqual(purge, { records: true, due: true, leases: true, storage: true });
    await verifyRevocationSchema(client);
    await verifyPrintAttemptSchema(client);
    await verifyQueueIndexes(client);
    const { rows: [registration] } = await client.query(
      "SELECT to_regclass('public.shop_registration_invites') IS NOT NULL AS invites, " +
      "to_regclass('public.operators_normalized_email_uidx') IS NOT NULL AS email_index");
    assert.deepEqual(registration, { invites: true, email_index: true });
    await client.query("BEGIN");
    try { await verifyPurgeStates(client); }
    finally { await client.query("ROLLBACK"); }
    await verifyPurgeUpgrade(client, expected);
    await measureExpiryScan(client);
    process.stdout.write(`PostgreSQL: ${expected.length} migrations applied and recorded on the disposable database.\n`);
  } finally {
    await client.end();
  }
}

async function checkRedis() {
  const url = new URL(process.env.REDIS_URL);
  assert.ok(url.protocol === "redis:" && url.hostname === "127.0.0.1" && /^[a-f0-9]{48}$/.test(url.password));
  const client = createClient({ url: url.href, socket: { connectTimeout: 5000, socketTimeout: 5000, reconnectStrategy: false } });
  client.on("error", () => { /* The runner reports a failed check without printing client details. */ });
  try {
    await client.connect();
    assert.equal(await client.ping(), "PONG");
    process.stdout.write("Redis: authenticated PING returned PONG.\n");
  } finally {
    if (client.isOpen) client.destroy();
  }
}

async function main(stage) {
  if (stage === "redis") return checkRedis();
  assert.ok(stage === "preflight" || stage === "verify");
  return checkPostgres(stage);
}

if (require.main === module) {
  main(process.argv[2]).catch(() => { process.exitCode = 1; });
}
