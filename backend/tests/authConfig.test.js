const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const jwt = require("jsonwebtoken");
const { readAuthConfig, signOperatorToken, verifyOperatorToken } = require("../src/config/auth");
const { withTempDirectory } = require("./integration/fixtures");
const { childEnvironment } = require("./integration/run");

test("auth config rejects missing, blank, placeholder, and undersized secrets", () => {
  for (const value of [undefined, "", "   ", "dev-insecure-jwt-secret-change-me", "change-me-to-a-long-random-string",
    "invalid".repeat(10), randomBytes(31).toString("hex"), `${randomBytes(32).toString("hex").slice(1)}\n`]) {
    assert.throws(() => readAuthConfig({ JWT_SECRET: value }), /^Error: JWT_SECRET/);
  }
});

test("auth config rejects repetitive, sequential, and hex-encoded text keys", () => {
  const values = ["01".repeat(32), randomBytes(16).toString("hex").repeat(2),
    Buffer.from(Array.from({ length: 32 }, (_, index) => index)).toString("hex"),
    Buffer.from("a 32 byte printable placeholder!").toString("hex")];
  for (const JWT_SECRET of values) assert.throws(() => readAuthConfig({ JWT_SECRET }), /weak pattern/);
});

test("auth config decodes the provisioned hex key and normalizes expiration to seconds", () => {
  const bytes = randomBytes(32);
  const config = value => readAuthConfig({ JWT_SECRET: bytes.toString("hex"), JWT_EXPIRES_IN: value });
  assert.ok(config().key.export().equals(bytes));
  assert.equal(config().expiresInSeconds, 43200);
  for (const [input, expected] of [["60", 60], ["1s", 1], ["2m", 120], ["3h", 10800], ["7d", 604800]]) {
    assert.equal(config(input).expiresInSeconds, expected);
  }
});

test("auth config rejects invalid, overflowing and over-limit expiration", () => {
  const JWT_SECRET = randomBytes(32).toString("hex");
  for (const value of ["", " ", "0", "-1", "1ms", "1.5h", "1e5", "1hour", "8d", "604801", "9007199254740993h"]) {
    assert.throws(() => readAuthConfig({ JWT_SECRET, JWT_EXPIRES_IN: value }), /JWT_EXPIRES_IN/);
  }
});

test("operator JWTs require bounded integer claims with no clock-skew extension", t => {
  const now = 1_800_000_000;
  const week = 7 * 24 * 60 * 60;
  t.mock.method(Date, "now", () => now * 1000);
  const key = randomBytes(32);
  const original = { JWT_SECRET: process.env.JWT_SECRET, JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN };
  process.env.JWT_SECRET = key.toString("hex");
  process.env.JWT_EXPIRES_IN = "1s";
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const signClaims = claims => jwt.sign(JSON.stringify({ sub: "fixture", ...claims }), key, { algorithm: "HS256" });
  assert.equal(verifyOperatorToken(signOperatorToken("fixture")).exp, now + 1);
  assert.equal(verifyOperatorToken(signClaims({ iat: now, exp: now + week })).exp, now + week);
  for (const claims of [
    { iat: now }, { exp: now + 1 }, { iat: now, exp: null }, { iat: null, exp: now + 1 },
    { iat: now, exp: `${now + 1}` }, { iat: `${now}`, exp: now + 1 },
    { iat: now - 0.5, exp: now + 1 }, { iat: now, exp: now + 0.5 },
    { iat: Number.MAX_SAFE_INTEGER + 1, exp: now + 1 }, { iat: now, exp: Number.MAX_SAFE_INTEGER + 1 },
    { iat: 0, exp: now + 1 }, { iat: now, exp: 0 }, { iat: now, exp: now },
    { iat: now, exp: now - 1 }, { iat: now - 1, exp: now },
    { iat: now + 1, exp: now + 2 }, { iat: now, exp: now + week + 1 },
  ]) assert.throws(() => verifyOperatorToken(signClaims(claims)));
});

test("rejected server startup reaches neither HTTP, Socket.IO, nor the cleanup worker", async () => {
  const entry = path.resolve(__dirname, "../src/server.js");
  const probe = `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (request, parent, ...rest) {
      if (parent?.filename === process.argv[1] && ['http', './app', './socket/socket', './modules/cleanup/cleanup.worker'].includes(request)) {
        process.stderr.write('SERVER SIDE EFFECT REACHED\\n');
        process.exit(42);
      }
      return load.call(this, request, parent, ...rest);
    };
    require(process.argv[1]);`;
  await withTempDirectory(directory => {
    const base = { ...childEnvironment(process.env), NODE_ENV: "test" };
    for (const [settings, key] of [[{}, "JWT_SECRET"], [{ JWT_SECRET: randomBytes(32).toString("hex"), JWT_EXPIRES_IN: "8d" }, "JWT_EXPIRES_IN"]]) {
      const result = spawnSync(process.execPath, ["-e", probe, entry], {
        cwd: directory, env: { ...base, ...settings }, encoding: "utf8", timeout: 5000,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`^Authentication configuration error: ${key}`));
      assert.ok(!result.stderr.includes("SERVER SIDE EFFECT REACHED"));
      if (settings.JWT_SECRET) assert.ok(!result.stderr.includes(settings.JWT_SECRET));
    }
  });
});
