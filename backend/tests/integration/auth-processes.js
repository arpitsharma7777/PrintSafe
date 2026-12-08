const { fork } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { finished } = require("node:stream/promises");
const path = require("node:path");
const { onceAsync } = require("./fixtures");

class AuthProcessCleanupError extends Error {}
const fixtureStartupTimeoutMs = 8000;
// Cold Windows runs took about 30 seconds including 22 isolated seed subprocesses and
// two fixture startups. Keep headroom for that cumulative work while bounding each phase.
const authStageTimeoutMs = 60_000;
const fixtureDiagnostics = new Set([
  "fixture-bootstrap", "fixture-entry-loading-started", "fixture-entry-loading-completed",
  "application-module-loading-started", "application-module-loading-completed",
  "redis-connection-started", "redis-connection-completed", "http-listener-started",
  "http-listening",
]);

function isDiagnosticChannel(message) {
  return message?.type === "fixture-diagnostic";
}

function ownChild(file, args, options, graceMs, capture = false) {
  const child = fork(file, args, {
    ...options, execArgv: [], windowsHide: true, detached: true,
    stdio: ["ignore", capture ? "pipe" : "ignore", "ignore", "ipc"],
  });
  let outcome;
  const exited = new Promise(resolve => {
    const record = (code, signal) => {
      outcome = { code, signal };
      resolve(outcome);
    };
    child.once("exit", record);
    child.on("error", () => {
      if (child.pid === undefined) record(null, null);
    });
  });
  const stop = onceAsync(async () => {
    if (outcome) return outcome;
    if (child.connected) child.disconnect();
    const force = setTimeout(() => {
      if (!outcome && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, graceMs);
    let deadline;
    try {
      return await Promise.race([exited, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new AuthProcessCleanupError("Could not confirm owned auth process exit")), graceMs + 5000);
      })]);
    } finally {
      clearTimeout(force);
      clearTimeout(deadline);
    }
  });
  return { child, exited, stop };
}

async function waitForFixtureReady(fixture, timeoutMs = fixtureStartupTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Auth fixture startup timed out (${timeoutMs} ms)`)), timeoutMs);
  let receive;
  const ready = new Promise(resolve => {
    receive = message => {
      if (!isDiagnosticChannel(message)) resolve(message);
    };
    fixture.child.on("message", receive);
  });
  try {
    const { port } = await Promise.race([
      ready,
      once(controller.signal, "abort").then(() => { throw controller.signal.reason; }),
      fixture.exited.then(() => { throw new Error("Auth fixture exited before listening"); }),
    ]);
    if (!Number.isInteger(port) || port <= 1024 || port > 65535) throw new Error("Invalid fixture port");
    return port;
  } catch (error) {
    throw controller.signal.aborted ? controller.signal.reason : error;
  } finally {
    clearTimeout(timer);
    fixture.child.off("message", receive);
    controller.abort();
  }
}

async function runAuthStage({ cwd, env, signal, onFixture = () => {}, onFixtureStart = () => {},
  log = () => {},
  startupMs = fixtureStartupTimeoutMs, executionMs = 30_000, timeoutMs = authStageTimeoutMs, graceMs = 5500,
  stageFile = path.join(__dirname, "auth-checks.js"), stageArgs = [] }) {
  signal.throwIfAborted();
  const started = performance.now();
  let active = { name: "auth-stage-start", started };
  let last = "none";
  let firstFailure;
  let ready = false;
  let readinessCount = 0;
  let fixtureStarts = 0;
  let fixtureMilestone;
  let reportFixture;
  const elapsed = since => Math.round(performance.now() - since);
  const begin = (name, limit) => {
    active = { name, started: performance.now(), limit };
    log(`Auth +${elapsed(started)} ms: ${name} started${limit ? ` (deadline ${limit} ms)` : ""}.`);
  };
  const end = (name, outcome) => {
    const duration = elapsed(active.started);
    log(`Auth +${elapsed(started)} ms: ${name} ${outcome} (${duration} ms).`);
    if (outcome === "completed") last = name;
    else firstFailure ??= { name, duration, limit: active.limit };
  };
  const state = () => {
    const describe = (name, duration, limit) => `${name} (${duration} ms${limit ? `, deadline ${limit} ms` : ""})`;
    const current = describe(active.name, elapsed(active.started), active.limit);
    const failure = firstFailure ? `, firstFailure=${describe(firstFailure.name, firstFailure.duration, firstFailure.limit)}` : "";
    const progress = fixtureMilestone ? `, lastFixtureMilestone=${fixtureMilestone}` : "";
    return `active=${current}, lastCompleted=${last}, fixtureReady=${ready}, fixturesReady=${readinessCount}${progress}${failure}`;
  };
  begin("auth-stage-start", timeoutMs);
  const stage = ownChild(stageFile, stageArgs, { cwd, env }, graceMs, true);
  let fixture;
  let pending;
  let stopping = false;
  let stdout = "";
  let fail;
  const failed = new Promise((_, reject) => { fail = reject; });
  const overallTimer = setTimeout(() => fail(new Error(`Authentication and demo seed stage exceeded its overall deadline (${timeoutMs} ms)`)), timeoutMs);
  let executionTimer;
  const interrupt = () => fail(signal.reason);
  signal.addEventListener("abort", interrupt, { once: true });
  const outputDrained = finished(stage.child.stdout, { cleanup: true }).then(() => true, () => false);
  stage.child.stdout.setEncoding("utf8");
  stage.child.stdout.on("data", chunk => {
    if (stopping) return;
    stdout += chunk;
    if (stdout.length > 1024 * 1024) fail(new Error("Auth stage output limit exceeded"));
  });

  const reply = message => {
    if (!stopping && stage.child.connected) stage.child.send(message, () => {});
  };

  stage.child.on("message", message => {
    if (stopping) return;
    if (message?.action === "timing") {
      const { operation, outcome, limit } = message;
      if (typeof operation !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(operation) ||
          !["started", "completed", "failed"].includes(outcome) ||
          (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 60_000))) {
        return fail(new Error("Invalid auth timing event"));
      }
      if (outcome === "started") {
        if (active.name === "auth-stage-start") end(active.name, "completed");
        begin(operation, limit);
      } else if (operation === active.name) {
        end(operation, outcome);
      } else {
        return fail(new Error("Out-of-order auth timing event"));
      }
      return;
    }
    if (pending) return fail(new Error("Overlapping auth fixture requests"));
    pending = (async () => {
      if (message?.action === "start" && !fixture && ["test", "production"].includes(message.mode)) {
        ready = false;
        begin(message.mode === "production" ? "fixture-start-production-rotated-key" : "fixture-start-test", startupMs);
        fixture = ownChild(path.join(__dirname, "auth-fixture.js"), [], {
          cwd, env: { ...env, NODE_ENV: message.mode, PORT: "0",
            NODE_PATH: path.resolve(__dirname, "../../node_modules"),
            JWT_SECRET: message.mode === "test" ? env.JWT_SECRET : randomBytes(32).toString("hex") },
        }, graceMs);
        const attempt = ++fixtureStarts;
        const purpose = attempt === 1 ? "initial" : "restart";
        const startTime = active.started;
        const seen = new Set();
        const report = name => {
          if (seen.has(name)) return;
          seen.add(name);
          fixtureMilestone = name;
          log(`Auth +${elapsed(started)} ms: fixture ${attempt} (${purpose}) ${name} (+${elapsed(startTime)} ms since start request).`);
        };
        reportFixture = report;
        fixtureMilestone = undefined;
        fixture.child.once("spawn", () => report("child-spawned"));
        fixture.child.on("message", message => {
          if (isDiagnosticChannel(message) && Object.keys(message).length === 2 && fixtureDiagnostics.has(message.event)) {
            report(message.event);
          }
        });
        fixture.exited.then(() => report("fixture-child-exit-confirmed"));
        const owned = { pid: fixture.child.pid, stagePid: stage.child.pid };
        onFixtureStart(owned);
        const port = await waitForFixtureReady(fixture, startupMs);
        if (!stopping) {
          // The validated message confirms the send before the stage can stop the fixture.
          report("readiness-ipc-sent");
          report("readiness-ipc-received");
          ready = true;
          readinessCount += 1;
          end(active.name, "completed");
          executionTimer = setTimeout(() => {
            report("fixture-execution-timed-out");
            fail(new Error(`Auth fixture execution timed out (${executionMs} ms)`));
          }, executionMs);
          report("fixture-execution-started");
          onFixture({ ...owned, port });
        }
        return { port };
      }
      if (message?.action === "stop" && fixture) {
        clearTimeout(executionTimer);
        reportFixture("fixture-execution-ended");
        reportFixture("fixture-shutdown-started");
        begin("fixture-shutdown", graceMs + 5000);
        const result = await fixture.stop();
        fixture = undefined;
        if (result.code !== 0) {
          end("fixture-shutdown", "failed");
          throw new Error(`Auth fixture did not shut down gracefully (${result.signal || `exit ${result.code}`})`);
        }
        end("fixture-shutdown", "completed");
        return { stopped: true };
      }
      throw new Error("Invalid auth fixture request");
    })().then(reply, fail).finally(() => { pending = undefined; });
  });

  try {
    const result = await Promise.race([stage.exited, failed]);
    if (result.code !== 0) throw new Error(`Authentication and demo seed checks failed (${result.signal || `exit ${result.code}`})`);
    log(`Auth +${elapsed(started)} ms: auth-stage subprocess exited (code 0).`);
    begin("auth-stage-output-drain", Math.max(1, timeoutMs - elapsed(started)));
    if (!await Promise.race([outputDrained, failed])) throw new Error("Could not read auth stage output");
    end("auth-stage-output-drain", "completed");
    signal.throwIfAborted();
    return stdout.trim();
  } catch (error) {
    log(`Auth +${elapsed(started)} ms: stage failed, ${state()}.`);
    // Preserve interruption identity for the integration runner's signal handling.
    if (signal.aborted && error === signal.reason) throw error;
    throw new Error(`${error.message}; ${state()}`);
  } finally {
    stopping = true;
    signal.removeEventListener("abort", interrupt);
    clearTimeout(overallTimer);
    clearTimeout(executionTimer);
    const cleanupStarted = performance.now();
    if (fixture) reportFixture("fixture-shutdown-started");
    const results = await Promise.allSettled([stage.stop(), fixture?.stop(), pending]);
    stage.child.stdout.destroy();
    for (const [index, name] of ["stage", "fixture"].entries()) {
      const result = results[index];
      if (result.status === "rejected" || result.value) {
        const outcome = result.status === "rejected" ? "exit unconfirmed"
          : result.value.signal || `exit ${result.value.code}`;
        log(`Auth +${elapsed(started)} ms: owned ${name} cleanup: ${outcome} (${elapsed(cleanupStarted)} ms).`);
      }
    }
    if (results.some(result => result.status === "rejected")) {
      throw new AuthProcessCleanupError("Could not confirm cleanup of owned auth processes");
    }
  }
}

module.exports = { ownChild, waitForFixtureReady, runAuthStage, AuthProcessCleanupError };
