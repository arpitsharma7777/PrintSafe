const bufferedOutput = "fixture-output\n".repeat(10_000).trimEnd();

if (process.argv[2] === "stage") {
  const mode = process.argv[3];
  let starts = 0;
  process.on("message", message => {
    if (message.port && mode === "runtime failure") process.exit(7);
    if (message.port && ["normal", "restart"].includes(mode)) {
      starts++;
      process.send({ action: "stop" });
    }
    if (message.stopped) {
      if (mode === "restart" && starts === 1) return process.send({ action: "start", mode: "test" });
      process.stdout.write(bufferedOutput);
      process.disconnect();
    }
  });
  if (["stall", "stall with timing"].includes(mode)) setInterval(() => {}, 1000);
  if (mode === "stall with timing") {
    process.once("message", message => {
      if (!message.port) return;
      for (const [operation, outcome] of [["completed-probe", "started"], ["completed-probe", "completed"],
        ["stalled-probe", "started"]]) {
        process.send({ action: "timing", operation, outcome, limit: 1000 }, () => {});
      }
    });
  }
  process.send({ action: "start", mode: "test" });
} else if (process.argv[2] === "sentinel") {
  setInterval(() => {}, 1000);
} else {
  const assert = require("node:assert/strict");
  const { fork } = require("node:child_process");
  const { once } = require("node:events");
  const fs = require("node:fs/promises");
  const net = require("node:net");
  const path = require("node:path");
  const test = require("node:test");
  const { ownChild, runAuthStage, waitForFixtureReady } = require("./integration/auth-processes");
  const { withTempDirectory } = require("./integration/fixtures");
  const { childEnvironment } = require("./integration/run");

  const env = childEnvironment(process.env);

  async function writeFixture(directory, kind) {
    const source = path.join(directory, "auth-backend", "src");
    await fs.mkdir(source, { recursive: true });
    const program = kind === "startup failure" ? "process.exit(7);"
      : kind === "never ready" ? `
      process.send({type:"fixture-diagnostic",event:"redis-connection-started"});
      setInterval(() => {
        process.send({type:"fixture-diagnostic",event:"redis-connection-started"});
        process.send({type:"fixture-diagnostic",event:"synthetic-do-not-log",detail:"synthetic-do-not-log"});
        process.send({type:"fixture-diagnostic",event:"http-listening",port:32123});
      }, 20);` : `
      const server = require('node:http').createServer((req, res) => res.end('fixture'));
      process.on('SIGTERM', () => ${kind === "unresponsive" ? "{ while (true) {} }" : "server.close()"});
      server.listen(0);`;
    await fs.writeFile(path.join(source, "server.js"), program);
  }

  function assertPidsGone({ pid, stagePid }) {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    if (stagePid) assert.throws(() => process.kill(stagePid, 0), { code: "ESRCH" });
  }

  async function assertGone(owned) {
    assertPidsGone(owned);
    const connection = net.connect({ host: "127.0.0.1", port: owned.port });
    try {
      await assert.rejects(once(connection, "connect", { signal: AbortSignal.timeout(1500) }), { code: "ECONNREFUSED" });
    } finally {
      connection.destroy();
    }
  }

  function stageOptions(directory, controller, options = {}) {
    return { cwd: directory, signal: controller.signal, env, stageFile: __filename,
      stageArgs: ["stage", "normal"], graceMs: 300, ...options };
  }

  test("supervised fixture exits normally and releases its port", async () => withTempDirectory(async directory => {
    await writeFixture(directory, "normal");
    let owned;
    const result = await runAuthStage(stageOptions(directory, new AbortController(), { onFixture: info => { owned = info; } }));
    assert.ok(result === bufferedOutput, "Buffered auth-stage output was truncated");
    assert.ok(owned);
    await assertGone(owned);
  }));

  async function withOwnedFixture(directory, run) {
    await writeFixture(directory, "normal");
    const fixture = ownChild(path.join(__dirname, "integration", "auth-fixture.js"), [], { cwd: directory, env }, 300);
    try {
      const port = await waitForFixtureReady(fixture);
      await run(fixture);
      await assertGone({ pid: fixture.child.pid, port });
    } finally {
      await fixture.stop();
    }
  }

  test("fixture exits on parent IPC disconnect", async () => withTempDirectory(directory =>
    withOwnedFixture(directory, async fixture => {
      fixture.child.disconnect();
      assert.deepEqual(await fixture.stop(), { code: 0, signal: null });
    })));

  test("fixture startup failure and auth-stage runtime failure exit without an open fixture", async () => {
    await withTempDirectory(async directory => {
      await writeFixture(directory, "startup failure");
      let owned;
      await assert.rejects(runAuthStage(stageOptions(directory, new AbortController(), {
        onFixtureStart: info => { owned = info; },
        onFixture: () => assert.fail("Failed fixture became ready"),
      })), /exited before listening/);
      assert.ok(owned);
      assertPidsGone(owned);
    });
    await withTempDirectory(async directory => {
      await writeFixture(directory, "normal");
      let owned;
      await assert.rejects(runAuthStage(stageOptions(directory, new AbortController(), {
        stageArgs: ["stage", "runtime failure"], onFixture: info => { owned = info; },
      })), /failed \(exit 7\)/);
      assert.ok(owned);
      await assertGone(owned);
    });
  });

  test("fixture startup timeout reaps both processes before readiness", async () => withTempDirectory(async directory => {
    await writeFixture(directory, "never ready");
    let owned;
    const lines = [];
    await assert.rejects(runAuthStage(stageOptions(directory, new AbortController(), {
      stageArgs: ["stage", "stall"], startupMs: 350, log: line => lines.push(line),
      onFixtureStart: info => { owned = info; },
      onFixture: () => assert.fail("Stalled fixture became ready"),
    })), /Auth fixture startup timed out \(350 ms\)/);
    assert.doesNotMatch(lines.join("\n"), /synthetic-do-not-log|readiness-ipc-received/);
    assert.match(lines.join("\n"), /fixture-child-exit-confirmed/);
    assert.ok(owned);
    assertPidsGone(owned);
  }));

  test("fixture readiness, controlled restart, child exit and output drain are reported", async () => withTempDirectory(async directory => {
    await writeFixture(directory, "normal");
    const lines = [];
    const owned = [];
    const result = await runAuthStage(stageOptions(directory, new AbortController(), {
      stageArgs: ["stage", "restart"], log: line => lines.push(line), onFixture: info => owned.push(info),
    }));
    assert.equal(result, bufferedOutput);
    assert.equal(owned.length, 2);
    for (const [number, purpose] of [[1, "initial"], [2, "restart"]]) {
      for (const event of ["child-spawned", "fixture-bootstrap", "fixture-entry-loading-started",
        "fixture-entry-loading-completed", "http-listener-started", "http-listening",
        "readiness-ipc-sent", "readiness-ipc-received", "fixture-execution-started",
        "fixture-shutdown-started", "fixture-child-exit-confirmed"]) {
        assert.ok(lines.some(line => line.includes(`fixture ${number} (${purpose}) ${event} (`)), event);
      }
      const milestone = name => lines.findIndex(line => line.includes(`fixture ${number} (${purpose}) ${name} (`));
      assert.ok(milestone("readiness-ipc-sent") < milestone("readiness-ipc-received"));
      assert.ok(milestone("readiness-ipc-received") < milestone("fixture-shutdown-started"));
    }
    assert.ok(lines.some(line => line.includes("auth-stage-output-drain completed")));
    for (const info of owned) await assertGone(info);
  }));

  test("auth timeout reaps unresponsive owned processes", async () => withTempDirectory(async directory => {
    await writeFixture(directory, "unresponsive");
    let owned;
    const lines = [];
    await assert.rejects(runAuthStage(stageOptions(directory, new AbortController(), {
      stageArgs: ["stage", "stall with timing"], executionMs: 350,
      onFixture: info => { owned = info; }, log: line => lines.push(line),
    })), /Auth fixture execution timed out \(350 ms\); active=stalled-probe \(\d+ ms, deadline 1000 ms\), lastCompleted=completed-probe, fixtureReady=true/);
    assert.match(lines.join("\n"), /owned stage cleanup: /);
    assert.match(lines.join("\n"), /owned fixture cleanup: /);
    assert.match(lines.join("\n"), /fixture-execution-timed-out/);
    assert.ok(owned);
    await assertGone(owned);
  }));

  test("interruption while verifying authentication reaps the fixture before rejecting", async () => withTempDirectory(async directory => {
    await writeFixture(directory, "normal");
    const controller = new AbortController();
    let owned;
    await assert.rejects(runAuthStage(stageOptions(directory, controller, {
      stageArgs: ["stage", "stall"], onFixture: info => { owned = info; controller.abort(new Error("SIGINT")); },
    })), /SIGINT/);
    assert.ok(owned);
    await assertGone(owned);
  }));

  test("repeated cleanup shares the exit result even after the fixture exits", async () => withTempDirectory(directory =>
    withOwnedFixture(directory, async fixture => {
      const result = fixture.stop();
      assert.equal(fixture.stop(), result);
      assert.deepEqual(await result, { code: 0, signal: null });
      assert.equal(fixture.stop(), result);
    })));

  test("owned shutdown preserves an unrelated sentinel process", async () => {
    const sentinel = fork(__filename, ["sentinel"], {
      env, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const exited = once(sentinel, "exit");
    try {
      await withTempDirectory(async directory => {
        await writeFixture(directory, "normal");
        let owned;
        await runAuthStage(stageOptions(directory, new AbortController(), { onFixture: info => { owned = info; } }));
        await assertGone(owned);
        assert.doesNotThrow(() => process.kill(sentinel.pid, 0));
      });
    } finally {
      sentinel.kill("SIGKILL");
      await exited;
    }
  });
}
