const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Client } = require("pg");
const { createClient } = require("redis");

const migrations = path.resolve(__dirname, "../../db/migrations");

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
      return;
    }
    const expected = (await fs.readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
    const { rows } = await client.query("SELECT filename FROM public.schema_migrations");
    assert.deepEqual(rows.map(row => row.filename).sort(), expected);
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
