const assert = require("node:assert/strict");
const test = require("node:test");
const { createServerLifecycle } = require("../src/serverLifecycle");

function harness(overrides = {}) {
  const actions = [];
  const logs = { info: [], error: [] };
  let exitCode = null;

  const fakeServer = {
    once() {},
    off() {},
    listen(port, callback) {
      actions.push("http-listen");
      setImmediate(callback);
    },
    close(callback) {
      actions.push("http-close");
      setImmediate(callback);
    },
    closeIdleConnections() {
      actions.push("http-close-idle");
    },
  };

  const deps = {
    http: {
      createServer: (app) => {
        assert.equal(app, "test-app");
        actions.push("create-server");
        return fakeServer;
      },
    },
    logger: {
      info: (...args) => logs.info.push(args),
      error: (...args) => logs.error.push(args),
    },
    env: { port: 1234 },
    pool: { end: async () => { actions.push("pool-end"); } },
    connectRedis: async () => { actions.push("redis-connect"); },
    disconnectRedis: async () => { actions.push("redis-disconnect"); },
    initSocket: () => { actions.push("socket-init"); },
    closeSocket: async () => { actions.push("socket-close"); },
    startCleanupWorker: () => {
      actions.push("cleanup-start");
      return {
        stop: () => { actions.push("cleanup-stop"); },
        drain: async () => { actions.push("cleanup-drain"); },
      };
    },
    createApp: () => {
      actions.push("create-app");
      return "test-app";
    },
    exit: (code) => {
      exitCode = code;
      actions.push(`exit:${code}`);
    },
    shutdownTimeoutMs: 1000,
    ...overrides,
  };

  return { deps, actions, logs, exitCode: () => exitCode };
}

test("startup connects Redis before loading the app and starting work", async () => {
  const { deps, actions } = harness();
  const lifecycle = createServerLifecycle(deps);

  await lifecycle.start();

  assert.deepEqual(actions, [
    "redis-connect",
    "create-app",
    "create-server",
    "socket-init",
    "cleanup-start",
    "http-listen",
  ]);
});

test("shutdown is idempotent and drains cleanup and HTTP before data clients", async () => {
  const { deps, actions, exitCode } = harness();
  const lifecycle = createServerLifecycle(deps);
  await lifecycle.start();
  actions.length = 0;

  const first = lifecycle.shutdown("SIGTERM");
  const second = lifecycle.shutdown("SIGTERM");
  assert.equal(first, second);

  const code = await first;
  assert.equal(code, 0);
  assert.equal(exitCode(), 0);
  assert.deepEqual(actions, [
    "cleanup-stop",
    "http-close",
    "http-close-idle",
    "socket-close",
    "cleanup-drain",
    "redis-disconnect",
    "pool-end",
    "exit:0",
  ]);
});

test("a signal during startup prevents the app and listener from starting", async () => {
  const { deps, actions } = harness();
  const lifecycle = createServerLifecycle(deps);

  const start = lifecycle.start();
  const code = await lifecycle.shutdown("SIGINT");
  await start;

  assert.equal(code, 0);
  assert.ok(actions.includes("redis-connect"));
  assert.ok(actions.includes("redis-disconnect"));
  assert.ok(actions.includes("pool-end"));
  assert.ok(!actions.includes("create-app"));
  assert.ok(!actions.includes("http-listen"));
});

test("shutdown before startup closes the available data clients", async () => {
  const { deps, actions } = harness();
  const lifecycle = createServerLifecycle(deps);

  const code = await lifecycle.shutdown("SIGTERM");

  assert.equal(code, 0);
  assert.deepEqual(actions, ["socket-close", "redis-disconnect", "pool-end", "exit:0"]);
});

test("a stalled drain is forced to exit without releasing resources", async () => {
  const never = new Promise(() => {});
  const { deps, actions, logs, exitCode } = harness({
    shutdownTimeoutMs: 20,
    startCleanupWorker: () => {
      actions.push("cleanup-start");
      return {
        stop: () => { actions.push("cleanup-stop"); },
        drain: () => never,
      };
    },
  });
  const lifecycle = createServerLifecycle(deps);
  await lifecycle.start();

  const code = await lifecycle.shutdown("SIGTERM");

  assert.equal(code, 1);
  assert.equal(exitCode(), 1);
  assert.ok(actions.includes("socket-close"));
  assert.ok(actions.includes("exit:1"));
  assert.ok(!actions.includes("redis-disconnect"));
  assert.ok(!actions.includes("pool-end"));
  assert.ok(logs.error.some(([message]) => message === "Graceful shutdown timed out. Forcing exit."));
});

test("startup failure is reported and shutdown exits non-zero", async () => {
  const failure = new Error("Synthetic startup failure");
  const { deps, actions, exitCode } = harness({
    createApp: () => { throw failure; },
  });
  const lifecycle = createServerLifecycle(deps);

  await assert.rejects(lifecycle.start(), error => error === failure);
  const code = await lifecycle.shutdown("startup failure", { exitCode: 1 });

  assert.equal(code, 1);
  assert.equal(exitCode(), 1);
  assert.ok(actions.includes("redis-disconnect"));
  assert.ok(actions.includes("pool-end"));
  assert.ok(actions.includes("exit:1"));
});
