const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { childEnvironment } = require("./integration/run");

const phases = new Set([
  "bootstrap", "auth-loaded", "app-loaded", "listening", "login-complete",
  "logout-complete", "me-complete", "server-closed",
]);

// The fixture loads the full app, including the Redis client, which takes
// several seconds on Windows. Keep a bounded safety deadline that does not
// fail merely because the parallel suite is loading other test files.
function runFixture(script, args, env, { executable = process.execPath, timeout = 20000 } = {}) {
  return new Promise(resolve => {
    const started = performance.now();
    const child = spawn(executable, ["-e", script, ...args], {
      cwd: path.resolve(__dirname, ".."), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let exitAt;
    let spawnedAt;
    let failure;
    const elapsed = () => Math.round(performance.now() - started);
    const stop = reason => {
      failure ??= reason;
      if (exitAt === undefined) child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => stop("deadline"), timeout);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    function collect(chunk, stream) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 1024 * 1024) return stop("output-limit");
      if (stream === "stdout") stdout += chunk;
      else stderr += chunk;
    }
    child.stdout.on("data", chunk => collect(chunk, "stdout"));
    child.stderr.on("data", chunk => collect(chunk, "stderr"));
    child.once("spawn", () => { spawnedAt = elapsed(); });
    child.once("error", error => {
      failure ??= /^[A-Z][A-Z0-9_]{0,39}$/.test(error.code || "") ? error.code : "child-error";
    });
    child.once("exit", () => { exitAt = elapsed(); });
    child.once("close", (status, signal) => {
      clearTimeout(timer);
      const milestones = stderr.split(/\r?\n/).flatMap(line => {
        const match = /^fixture-phase ([a-z-]+) (\d{1,8})$/.exec(line);
        return match && phases.has(match[1]) ? [`${match[1]}=${match[2]}ms`] : [];
      });
      resolve({ status, signal, stdout, stderr, failure, milestones, spawnedAt, exitAt, closedAt: elapsed() });
    });
  });
}

test("production HTTP logs redact login, logout, request and multiple response credentials", async () => {
  const markers = ["fixture-issued-token", "fixture-request-bearer", "fixture-request-cookie",
    "fixture-extra-cookie", "fixture-cancellation-marker"];
  const script = `
    const mark = phase => require('node:fs').writeSync(2,
      'fixture-phase ' + phase + ' ' + Math.round(process.uptime() * 1000) + '\\n');
    mark('bootstrap');
    const assert = require('node:assert/strict');
    const http = require('node:http');
    const { once } = require('node:events');
    const [token, bearer, cookie, extra, grant] = JSON.parse(process.argv[1]);
    const auth = require('./src/modules/auth/auth.service');
    mark('auth-loaded');
    auth.login = async () => ({ token, operator: { id: 'fixture' }, shop: null });
    // Exercise the production route and limiter while keeping this log-only fixture offline.
    const redis = require('./src/config/redis');
    redis.isRedisActive = () => true;
    redis.getRedisClient = () => ({ sendCommand: async ([command]) =>
      command === 'SCRIPT' ? 'fixture-script' : [1, 900000] });
    require('./tests/integration/fixtures').loadFakePrinter();
    const app = require('./src/app');
    mark('app-loaded');
    const server = http.createServer((req, res) => {
      res.setHeader('X-Fixture-Metadata', 'preserved');
      if (req.url === '/api/auth/login') res.setHeader('Set-Cookie', ['fixture_extra=' + extra]);
      if (req.url === '/api/auth/me') res.setHeader('Location', '/#cancel=' + grant);
      app(req, res);
    });
    (async () => {
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        mark('listening');
        const base = 'http://127.0.0.1:' + server.address().port;
        const headers = {
          Authorization: 'Bearer ' + bearer,
          Cookie: 'printsafe_token=' + cookie,
          Origin: 'http://localhost:5173',
          'X-PrintSafe-Cancel': grant,
        };
        const login = await fetch(base + '/api/auth/login', { method: 'POST', headers });
        assert.equal(login.status, 200);
        assert.equal(login.headers.getSetCookie().length, 2);
        assert.equal((await login.json()).data.token, token);
        mark('login-complete');
        const logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers });
        assert.equal(logout.status, 200);
        assert.match(logout.headers.getSetCookie()[0], /^printsafe_token=;/);
        await logout.text();
        mark('logout-complete');
        const rejected = await fetch(base + '/api/auth/me', { headers });
        assert.equal(rejected.status, 401);
        await rejected.text();
        mark('me-complete');
      } finally {
        await new Promise(resolve => server.close(resolve));
        mark('server-closed');
      }
    })().catch(() => { process.exitCode = 1; });`;

  const result = await runFixture(script, [JSON.stringify(markers)], {
    ...childEnvironment(process.env), NODE_ENV: "production", LOG_LEVEL: "info",
    JWT_SECRET: randomBytes(32).toString("hex"),
  });
  assert.ok(!result.failure && result.status === 0, "Production-style fixture requests failed " +
    `(cause ${result.failure ?? "none"}, status ${result.status}, signal ${result.signal ?? "none"}, ` +
    `spawn ${result.spawnedAt ?? "none"} ms, exit ${result.exitAt ?? "none"} ms, close ${result.closedAt} ms, ` +
    `child milestones ${result.milestones.join(", ") || "none"})`);
  for (const marker of markers) assert.ok(!`${result.stdout}${result.stderr}`.includes(marker), "Credential leaked into a log");
  const logs = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  for (const [route, status] of [["login", 200], ["logout", 200], ["me", 401]]) {
    const record = logs.find(entry => entry.req?.url === `/api/auth/${route}` && entry.res?.statusCode === status);
    assert.ok(record, `Expected ${route} response log`);
    assert.equal(record.req.headers.authorization, "[Redacted]");
    assert.equal(record.req.headers.cookie, "[Redacted]");
    assert.equal(record.req.headers["x-printsafe-cancel"], "[Redacted]");
    if (route === "me") assert.equal(record.res.headers.location, "[Redacted]");
    assert.equal(record.res.headers["x-fixture-metadata"], "preserved");
    assert.ok(Number.isFinite(record.responseTime));
    if (route !== "me") assert.equal(record.res.headers["set-cookie"], "[Redacted]");
  }
});

test("credential fixture supervisor distinguishes spawn failure, drained exit and an owned timeout", async () => {
  const env = childEnvironment(process.env);
  const unavailable = await runFixture("", [], env, {
    executable: path.join(process.execPath, "missing-test-executable"),
  });
  assert.match(unavailable.failure, /^(ENOENT|ENOTDIR)$/);
  assert.equal(unavailable.spawnedAt, undefined);

  const drained = await runFixture(
    "process.stdout.write('final output'); process.stderr.write('fixture-phase bootstrap 1\\n');", [], env,
  );
  assert.equal(drained.status, 0);
  assert.equal(drained.stdout, "final output");
  assert.deepEqual(drained.milestones, ["bootstrap=1ms"]);
  assert.ok(drained.spawnedAt <= drained.exitAt && drained.exitAt <= drained.closedAt);

  const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    env, stdio: "ignore", windowsHide: true,
  });
  const sentinelClosed = new Promise(resolve => sentinel.once("close", resolve));
  try {
    const hung = await runFixture(
      "require('node:fs').writeSync(2, 'fixture-phase listening 1\\n'); setInterval(() => {}, 1000);",
      [], env, { timeout: 2000 },
    );
    assert.equal(hung.failure, "deadline");
    assert.deepEqual(hung.milestones, ["listening=1ms"]);
    assert.ok(hung.exitAt <= hung.closedAt);
    assert.equal(sentinel.exitCode, null);
    assert.equal(sentinel.signalCode, null);
  } finally {
    sentinel.kill("SIGKILL");
    await sentinelClosed;
  }
});
