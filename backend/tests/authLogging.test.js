const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { childEnvironment } = require("./integration/run");

test("production HTTP logs redact login, logout, request and multiple response credentials", () => {
  const markers = ["fixture-issued-token", "fixture-request-bearer", "fixture-request-cookie", "fixture-extra-cookie"];
  const script = `
    const assert = require('node:assert/strict');
    const http = require('node:http');
    const { once } = require('node:events');
    const [token, bearer, cookie, extra] = JSON.parse(process.argv[1]);
    const auth = require('./src/modules/auth/auth.service');
    auth.login = async () => ({ token, operator: { id: 'fixture' }, shop: null });
    require('./tests/integration/fixtures').loadFakePrinter();
    const app = require('./src/app');
    const server = http.createServer((req, res) => {
      res.setHeader('X-Fixture-Metadata', 'preserved');
      if (req.url === '/api/auth/login') res.setHeader('Set-Cookie', ['fixture_extra=' + extra]);
      app(req, res);
    });
    (async () => {
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const base = 'http://127.0.0.1:' + server.address().port;
        const headers = { Authorization: 'Bearer ' + bearer, Cookie: 'printsafe_token=' + cookie };
        const login = await fetch(base + '/api/auth/login', { method: 'POST', headers });
        assert.equal(login.status, 200);
        assert.equal(login.headers.getSetCookie().length, 2);
        assert.equal((await login.json()).data.token, token);
        const logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers });
        assert.equal(logout.status, 200);
        assert.match(logout.headers.getSetCookie()[0], /^printsafe_token=;/);
        await logout.text();
        const rejected = await fetch(base + '/api/auth/me', { headers });
        assert.equal(rejected.status, 401);
        await rejected.text();
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    })().catch(() => { process.exitCode = 1; });`;

  const started = performance.now();
  const result = spawnSync(process.execPath, ["-e", script, JSON.stringify(markers)], {
    cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 8000,
    env: { ...childEnvironment(process.env), NODE_ENV: "production", LOG_LEVEL: "info", JWT_SECRET: randomBytes(32).toString("hex") },
  });
  const safeField = value => /^[A-Z][A-Z0-9_]{0,39}$/.test(value || "") ? value : "none";
  const elapsed = Math.round(performance.now() - started);
  assert.equal(result.status, 0, "Production-style fixture requests failed " +
    `(spawn error ${safeField(result.error?.code)}, status ${result.status}, signal ${safeField(result.signal)}, elapsed ${elapsed} ms)`);
  for (const marker of markers) assert.ok(!`${result.stdout}${result.stderr}`.includes(marker), "Credential leaked into a log");
  const logs = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  for (const [route, status] of [["login", 200], ["logout", 200], ["me", 401]]) {
    const record = logs.find(entry => entry.req?.url === `/api/auth/${route}` && entry.res?.statusCode === status);
    assert.ok(record, `Expected ${route} response log`);
    assert.equal(record.req.headers.authorization, "[Redacted]");
    assert.equal(record.req.headers.cookie, "[Redacted]");
    assert.equal(record.res.headers["x-fixture-metadata"], "preserved");
    assert.ok(Number.isFinite(record.responseTime));
    if (route !== "me") assert.equal(record.res.headers["set-cookie"], "[Redacted]");
  }
});
