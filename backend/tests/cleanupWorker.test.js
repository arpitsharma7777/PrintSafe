const assert = require("node:assert/strict");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

loadFakePrinter();
const repository = require("../src/modules/session/session.repository");
const sessionCleanup = require("../src/modules/session/session.close.service");
const logger = require("../src/utils/logger");
const purge = require("../src/modules/cleanup/purge.service");
const reconciliation = require("../src/modules/cleanup/reconciliation.service");

let discover;
let expire;
repository.findExpiredActiveSessions = () => discover();
sessionCleanup.expireSession = id => expire(id);
const { runSessionCleanup } = require("../src/modules/cleanup/cleanup.service");
const workerPath = require.resolve("../src/modules/cleanup/cleanup.worker");

const unavailable = Object.assign(new Error("Synthetic connection refusal"), { code: "ECONNREFUSED" });
const unexpected = Object.assign(new Error("Synthetic unexpected database error"), { code: "42P01" });
const warning = "Session cleanup will retry when PostgreSQL is available";
const recovery = "Session cleanup resumed after a PostgreSQL outage";

function captureLogs(t) {
  const logs = { info: [], warn: [], error: [] };
  for (const level of Object.keys(logs)) {
    t.mock.method(logger, level, (...args) => logs[level].push(args));
  }
  return logs;
}

function startWorker(t, { runPurge = async () => {}, reconcile = async () => {} } = {}) {
  const logs = captureLogs(t);
  t.mock.method(purge, "runPurgeBatch", runPurge);
  t.mock.method(reconciliation, "reconcileOrphanFiles", reconcile);
  let tick;
  let intervalCalls = 0;
  t.mock.method(global, "setInterval", (callback, interval) => {
    intervalCalls += 1;
    assert.equal(interval, 60_000);
    tick = callback;
  });
  delete require.cache[workerPath];
  const controller = require(workerPath).startCleanupWorker();
  return {
    logs,
    tick,
    controller,
    intervalCalls: () => intervalCalls,
    warningCount: () => logs.warn.filter(([, message]) => message === warning).length,
    recoveryCount: () => logs.info.filter(([message]) => message === recovery).length,
  };
}

function plan(sessions, attempts = []) {
  discover = async () => sessions.map(([id]) => ({ id }));
  const failures = new Map(sessions);
  expire = async id => {
    attempts.push(id);
    if (failures.get(id)) throw failures.get(id);
  };
}

test("cleanup sweep reports mutually exclusive outcomes and attempts sessions after failures", async t => {
  const logs = captureLogs(t);
  const attempts = [];
  plan([["offline", unavailable], ["unexpected", unexpected], ["completed"]], attempts);
  assert.deepEqual(await runSessionCleanup(), {
    discovered: 3, completed: 1, connectivityFailures: 1, unexpectedFailures: 1,
  });
  assert.deepEqual(attempts, ["offline", "unexpected", "completed"]);
  assert.deepEqual(logs.error, [[{ err: unexpected, sessionId: "unexpected" }, "Error cleaning up expired session"]]);
  assert.deepEqual(logs.warn, []);
});

test("empty sweeps return zero counts and discovery failures still propagate", async t => {
  const logs = captureLogs(t);
  const attempts = [];
  plan([], attempts);
  assert.deepEqual(await runSessionCleanup(), {
    discovered: 0, completed: 0, connectivityFailures: 0, unexpectedFailures: 0,
  });
  discover = async () => { throw unavailable; };
  await assert.rejects(runSessionCleanup(), error => error === unavailable);
  assert.deepEqual(attempts, []);
  assert.deepEqual(logs.error, []);
});

test("worker reports recovery only after a clean non-empty sweep and warns again for a new outage", async t => {
  const worker = startWorker(t);
  const attempts = [];
  discover = async () => { throw unavailable; };
  await worker.tick();
  await worker.tick();
  assert.equal(worker.warningCount(), 1);
  assert.equal(worker.recoveryCount(), 0);

  plan([["first", unavailable], ["second", unavailable]], attempts);
  await worker.tick();
  await worker.tick();
  assert.deepEqual(attempts, ["first", "second", "first", "second"]);
  assert.equal(worker.warningCount(), 1);
  assert.equal(worker.recoveryCount(), 0);
  assert.deepEqual(worker.logs.error, []);

  plan([["completed"], ["offline", unavailable]]);
  await worker.tick();
  assert.equal(worker.warningCount(), 1);
  assert.equal(worker.recoveryCount(), 0);

  plan([]);
  await worker.tick();
  assert.equal(worker.recoveryCount(), 0);

  plan([["unexpected", unexpected], ["completed"]]);
  await worker.tick();
  assert.equal(worker.recoveryCount(), 0);
  assert.deepEqual(worker.logs.error, [[{ err: unexpected, sessionId: "unexpected" }, "Error cleaning up expired session"]]);

  plan([["recovered"]]);
  await worker.tick();
  await worker.tick();
  assert.equal(worker.recoveryCount(), 1);

  plan([["offline-again", unavailable]]);
  await worker.tick();
  await worker.tick();
  assert.equal(worker.warningCount(), 2);
  assert.equal(worker.recoveryCount(), 1);
  assert.deepEqual(worker.logs.warn[1], [
    { discovered: 1, completed: 0, connectivityFailures: 1, unexpectedFailures: 0 },
    warning,
  ]);

  plan([["recovered-again"]]);
  await worker.tick();
  await worker.tick();
  assert.equal(worker.recoveryCount(), 2);
});

test("unexpected discovery failures stay visible and do not fabricate an outage", async t => {
  const worker = startWorker(t);
  discover = async () => { throw unexpected; };
  await worker.tick();
  assert.deepEqual(worker.logs.error, [[unexpected, "Error in background cleanup worker run"]]);
  assert.equal(worker.warningCount(), 0);
  plan([["completed"]]);
  await worker.tick();
  assert.equal(worker.recoveryCount(), 0);
});

test("worker skips overlapping ticks and unlocks after completion or failure", async t => {
  const worker = startWorker(t);
  let finish;
  let discoveries = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  discover = () => {
    discoveries += 1;
    return pending;
  };
  const first = worker.tick();
  await worker.tick();
  assert.equal(discoveries, 1);
  finish([]);
  await first;

  discover = async () => {
    discoveries += 1;
    throw unexpected;
  };
  await worker.tick();
  plan([["next"]]);
  const next = discover;
  discover = () => { discoveries += 1; return next(); };
  await worker.tick();
  assert.equal(discoveries, 3);
});

test("file maintenance stays non-overlapping and cannot clear the session outage latch", async t => {
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  let purges = 0;
  let reconciliations = 0;
  const worker = startWorker(t, {
    runPurge: async () => {
      purges += 1;
      if (purges === 1) {
        entered();
        await pending;
        throw unavailable;
      }
    },
    reconcile: async () => { reconciliations += 1; },
  });
  discover = async () => { throw unavailable; };
  const first = worker.tick();
  await started;
  await worker.tick();
  assert.equal(purges, 1);
  assert.equal(reconciliations, 0);
  release();
  await first;
  plan([]);
  await worker.tick();
  assert.equal(purges, 2);
  assert.equal(reconciliations, 2);
  assert.equal(worker.warningCount(), 1);
  assert.equal(worker.recoveryCount(), 0);
  plan([["finished"]]);
  await worker.tick();
  assert.equal(worker.recoveryCount(), 1);
});

test("worker start is idempotent and stop prevents later ticks", async t => {
  const worker = startWorker(t);
  const repeated = require(workerPath).startCleanupWorker();
  assert.equal(repeated, worker.controller);
  assert.equal(worker.intervalCalls(), 1);

  const attempts = [];
  plan([["should-not-run"]], attempts);
  worker.controller.stop();
  await worker.tick();
  assert.deepEqual(attempts, []);
});

test("stop leaves the active sweep intact and drain waits for it", async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const worker = startWorker(t, { runPurge: async () => { await pending; } });
  plan([["completed"]]);

  const tick = worker.tick();
  let drained = false;
  const drain = worker.controller.drain().then(() => { drained = true; });
  worker.controller.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);

  release();
  await tick;
  await drain;
  assert.equal(drained, true);
});
