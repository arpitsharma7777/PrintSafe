const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { createTempDirectory, onceAsync } = require("./fixtures");
const { childEnvironment, runIntegration, withSignals } = require("./run");

const conflicting = Object.fromEntries([
  "PGOPTIONS", "PGHOST", "PGHOSTADDR", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSERVICE",
  "PGSERVICEFILE", "PGPASSFILE", "PGSSLMODE", "DATABASE_URL", "REDIS_URL", "NODE_OPTIONS", "COMPOSE_FILE",
  "PRINTSAFE_TEST_DATABASE", "PRINTSAFE_TEST_PG_PASSWORD", "PRINTSAFE_TEST_REDIS_PASSWORD",
].map(key => [key, `synthetic-${key}`]));

const makeResource = digit => digit.repeat(64);
const unrelated = makeResource("9");

function fakeRun({ failAt, interrupts, foreignOwner } = {}) {
  const events = new EventEmitter();
  const operations = [];
  const resources = new Map([[unrelated, { project: "separate-fixture", kind: "container" }]]);
  const checkEnvs = [];
  let directory;
  let project;
  let composeEnv;

  async function exec(file, args, options, operation) {
    operations.push(operation);
    if (operation === "Docker context selection") return "local";
    if (operation === "Docker context inspection") return "npipe:////./pipe/dockerDesktopLinuxEngine";
    if (file === "docker" && args.includes("--project-name")) {
      project = args[args.indexOf("--project-name") + 1];
      composeEnv = options.env;
      directory = options.cwd;
    }
    if (operation === "Compose startup") {
      resources.set(makeResource("1"), { project, kind: "container", component: "postgres" });
      resources.set(makeResource("2"), { project, kind: "container", component: "redis" });
      resources.set(makeResource("3"), { project, kind: "network", component: "default" });
    }
    if (file === process.execPath) checkEnvs.push(options.env);
    if (interrupts?.operation === operation) {
      for (const signal of interrupts.signals) events.emit(signal);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(resources.has(makeResource("1")), "Cleanup must wait for the active command to settle");
    }
    if (failAt === operation) throw new Error("Injected " + operation + " failure");
    if (operation === "Read test PostgreSQL port") return "127.0.0.1:49152";
    if (operation === "Read test Redis port") return "127.0.0.1:49153";
    if (args.includes("ls")) {
      const filter = args.at(-1);
      return [...resources].filter(([, resource]) => args.includes(resource.kind)
        && filter === `label=com.docker.compose.project=${resource.project}`).map(([id]) => id).join("\n");
    }
    if (args.includes("inspect") && operation === "Verify resource ownership") {
      const target = resources.get(args.at(-1));
      return JSON.stringify({
        "com.docker.compose.project": target.project,
        "org.printsafe.test-run": target.component === foreignOwner ? "different-owner" : composeEnv.PRINTSAFE_TEST_OWNER,
        [`com.docker.compose.${target.kind === "container" ? "service" : "network"}`]: target.component,
      });
    }
    if (args.includes("rm")) assert.ok(resources.delete(args.at(-1)));
    return "";
  }

  const log = [];
  const run = () => withSignals(signal => runIntegration(signal, {
    exec, source: { ...conflicting, Path: "synthetic-path", DOCKER_CONFIG: "synthetic-docker-config" },
    log: line => log.push(line),
  }), events);
  return { run, events, operations, resources, checkEnvs, log, env: () => composeEnv, directory: () => directory };
}

test("service subprocesses receive generated configuration and no inherited PostgreSQL settings", async () => {
  const fake = fakeRun();
  assert.equal(await fake.run(), 0);
  assert.equal(fake.checkEnvs.length, 4);
  const [preflight, migrate, verify, redis] = fake.checkEnvs;
  assert.deepEqual(preflight, migrate);
  assert.deepEqual(preflight, verify);
  assert.deepEqual(Object.keys(preflight).sort(), ["DATABASE_URL", "NODE_ENV", "Path"]);
  assert.deepEqual(Object.keys(redis).sort(), ["NODE_ENV", "Path", "REDIS_URL"]);
  assert.match(preflight.DATABASE_URL, /^postgresql:\/\/printsafe_test:[a-f0-9]{48}@127\.0\.0\.1:49152\/printsafe_test_[a-f0-9]{16}$/);
  assert.match(redis.REDIS_URL, /^redis:\/\/:[a-f0-9]{48}@127\.0\.0\.1:49153$/);
  assert.equal(fake.env().DOCKER_CONFIG, "synthetic-docker-config");
  for (const [key, value] of Object.entries(conflicting)) assert.notEqual(fake.env()[key], value);
  const checked = execFileSync(process.execPath, ["-e", `
    const assert = require('node:assert/strict');
    const { Client } = require('pg');
    const config = new Client({connectionString: process.env.DATABASE_URL, ssl: false}).connectionParameters;
    assert.equal(config.options, undefined);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, 49152);
    assert.equal(config.user, 'printsafe_test');
    assert.equal(config.ssl, false);
  `], { cwd: path.resolve(__dirname, "../.."), env: { ...childEnvironment(process.env), ...preflight } });
  assert.equal(checked.length, 0);
});

async function assertClean(fake) {
  assert.deepEqual([...fake.resources.keys()], [unrelated]);
  assert.equal(fake.operations.filter(item => item === "Remove owned test container").length, 2);
  assert.equal(fake.operations.filter(item => item === "Remove owned test network").length, 1);
  await assert.rejects(fs.access(fake.directory()), { code: "ENOENT" });
  assert.equal(fake.events.listenerCount("SIGINT"), 0);
  assert.equal(fake.events.listenerCount("SIGTERM"), 0);
}

test("normal completion removes only the owned project and temporary directory", async () => {
  const sentinel = await createTempDirectory();
  try {
    const fake = fakeRun();
    assert.equal(await fake.run(), 0);
    await assertClean(fake);
    await fs.access(sentinel.directory);
  } finally {
    await sentinel.cleanup();
  }
});

for (const operation of ["Compose startup", "PostgreSQL migrations"]) {
  test(`cleanup follows an injected failure during ${operation}`, async () => {
    const fake = fakeRun({ failAt: operation });
    await assert.rejects(fake.run(), /Injected.*failure/);
    await assertClean(fake);
  });
}

for (const [operation, signals, code, forbidden] of [
  ["Compose startup", ["SIGINT", "SIGTERM"], 130, "Read test PostgreSQL port"],
  ["PostgreSQL preflight", ["SIGTERM", "SIGINT"], 143, "PostgreSQL migrations"],
]) {
  test(`interrupt during ${operation} waits, cleans once, and skips later stages`, async () => {
    const fake = fakeRun({ interrupts: { operation, signals } });
    assert.equal(await fake.run(), code);
    await assertClean(fake);
    assert.ok(!fake.operations.includes(forbidden));
  });
}

test("cleanup refuses a mismatched owner before removing any resource", async () => {
  const fake = fakeRun({ foreignOwner: "redis" });
  const { identifyTempDirectory, removeTempDirectory } = require("./fixtures");
  try {
    await assert.rejects(fake.run(), /Recovery directory/);
    assert.equal(fake.resources.size, 4);
    assert.ok(!fake.operations.some(item => item.startsWith("Remove owned")));
  } finally {
    const directory = fake.directory();
    await removeTempDirectory(directory, await identifyTempDirectory(directory))();
  }
});

test("repeated calls share one cleanup and mismatched directory identity is refused", async () => {
  const { removeTempDirectory } = require("./fixtures");
  const workspace = await createTempDirectory();
  let calls = 0;
  const cleanup = onceAsync(async () => { calls += 1; await workspace.cleanup(); });
  try {
    await assert.rejects(removeTempDirectory(workspace.directory, { ...workspace.identity, inode: "different" })(),
      /ownership changed/);
    await fs.access(workspace.directory);
    await Promise.all([cleanup(), cleanup()]);
    await cleanup();
    assert.equal(calls, 1);
  } finally {
    await workspace.cleanup();
  }
});
