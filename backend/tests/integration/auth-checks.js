const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Client } = require("pg");
const { io } = require("socket.io-client");
const { identifyTempDirectory } = require("./fixtures");
const { childEnvironment, parsePublishedPort } = require("./run");

const backend = path.resolve(__dirname, "../..");
const operationTimeoutMs = 3000;
const seedTimeoutMs = 5000;

async function track(operation, run, limit) {
  const report = outcome => {
    if (process.connected) process.send({ action: "timing", operation, outcome, limit }, () => {});
  };
  report("started");
  try {
    const result = await run();
    report("completed");
    return result;
  } catch (error) {
    report("failed");
    throw error;
  }
}

function verifyFixtureTarget() {
  assert.equal(process.env.NODE_ENV, "test");
  const pg = new URL(process.env.DATABASE_URL);
  const redis = new URL(process.env.REDIS_URL);
  assert.ok(pg.protocol === "postgresql:" && pg.hostname === "127.0.0.1" && pg.username === "printsafe_test"
    && /^[a-f0-9]{48}$/.test(pg.password) && /^\/printsafe_test_[a-f0-9]{16}$/.test(pg.pathname));
  assert.ok(redis.protocol === "redis:" && redis.hostname === "127.0.0.1" && /^[a-f0-9]{48}$/.test(redis.password));
  assert.notEqual(parsePublishedPort(pg.host), parsePublishedPort(redis.host));
  return pg.pathname.slice(1);
}

function seed(settings) {
  const env = { ...childEnvironment(process.env), DATABASE_URL: process.env.DATABASE_URL };
  return spawnSync(process.execPath, [path.join(backend, "db/seed.js")], {
    cwd: process.cwd(), env: { ...env, ...settings }, encoding: "utf8", timeout: seedTimeoutMs,
  });
}

async function checkSeed(database) {
  const client = new Client({
    connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: operationTimeoutMs,
    statement_timeout: operationTimeoutMs, query_timeout: operationTimeoutMs,
  });
  await track("database-connect", () => client.connect(), operationTimeoutMs);
  try {
    const { rows: [identity] } = await track("database-identity", () =>
      client.query("SELECT current_database() AS db, current_user AS role"), operationTimeoutMs);
    assert.deepEqual(identity, { db: database, role: "printsafe_test" });
    const snapshot = async () => (await client.query(`
      SELECT COALESCE((SELECT jsonb_agg(to_jsonb(shops) ORDER BY id) FROM shops),'[]') AS shops,
             COALESCE((SELECT jsonb_agg(to_jsonb(operators) ORDER BY id) FROM operators),'[]') AS operators
    `)).rows[0];
    assert.deepEqual(await track("database-initial-snapshot", snapshot, operationTimeoutMs), { shops: [], operators: [] });

    const email = `phase01-${randomBytes(6).toString("hex")}@printsafe.test`;
    const password = randomBytes(32).toString("base64url");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const noncanonical = password.slice(0, -1) + alphabet[alphabet.indexOf(password.at(-1)) + 1];
    const optIn = { SEED_DEMO_OPERATOR: "true", OPERATOR_EMAIL: email, OPERATOR_PASSWORD: password };
    const accepted = { ...optIn, NODE_ENV: "test" };
    const rejected = [
      [optIn, "explicit NODE_ENV"],
      [{ ...accepted, NODE_ENV: "production" }, "disabled in production"],
      [{ NODE_ENV: "production" }, "disabled in production"],
      [{ ...accepted, OPERATOR_EMAIL: " " }, "OPERATOR_EMAIL"],
      [{ ...accepted, OPERATOR_EMAIL: "operator@example.com" }, "OPERATOR_EMAIL"],
      [{ NODE_ENV: "test", SEED_DEMO_OPERATOR: "true", OPERATOR_EMAIL: email }, "OPERATOR_PASSWORD"],
      ...["", " ", "replace-me-with-a-password", "change-this-password", "thisisaveryweakpassword",
        "1234567890123456", "weak", "a".repeat(73), `${password}=`, noncanonical,
        Buffer.alloc(32, 0x5a).toString("base64url"),
        Buffer.from(Array.from({ length: 32 }, (_, index) => index)).toString("base64url"),
        Buffer.from("a 32 byte printable placeholder!").toString("base64url")]
        .map(OPERATOR_PASSWORD => [{ ...accepted, OPERATOR_PASSWORD }, "OPERATOR_PASSWORD"]),
    ];
    for (const [index, [settings, expected]] of rejected.entries()) {
      await track(`seed-rejection-${index + 1}`, () => {
        const result = seed(settings);
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(expected));
        assert.ok(!result.stderr.includes(password));
      }, seedTimeoutMs);
      await track(`seed-zero-writes-${index + 1}`, async () => {
        const after = await snapshot();
        assert.ok(after.shops.length === 0 && after.operators.length === 0, "Rejected seed wrote rows");
      }, operationTimeoutMs);
    }
    await track("seed-shop-only", () => {
      assert.equal(seed({ NODE_ENV: "test", OPERATOR_EMAIL: email, OPERATOR_PASSWORD: password }).status, 0);
    }, seedTimeoutMs);
    const shopOnly = await track("seed-shop-only-snapshot", snapshot, operationTimeoutMs);
    assert.equal(shopOnly.shops.length, 1);
    assert.equal(shopOnly.operators.length, 0);
    await track("seed-operator-and-hash", () => assert.equal(seed(accepted).status, 0), seedTimeoutMs);
    const seeded = await track("seed-operator-snapshot", snapshot, operationTimeoutMs);
    assert.equal(seeded.operators.length, 1);
    const operator = seeded.operators[0];
    await track("seed-hash-verify", async () => assert.ok(await bcrypt.compare(password, operator.password_hash)));
    const replacement = randomBytes(32).toString("base64url");
    await track("seed-repeat", () =>
      assert.equal(seed({ ...accepted, OPERATOR_PASSWORD: replacement }).status, 0), seedTimeoutMs);
    await track("seed-preserve-operator-hash", async () => {
      const repeated = await snapshot();
      assert.ok(repeated.operators.length === 1 && repeated.operators[0].id === operator.id
        && repeated.operators[0].shop_id === operator.shop_id && repeated.operators[0].password_hash === operator.password_hash,
      "Repeat seeding changed the existing operator or password hash");
    }, operationTimeoutMs);
    console.log("Seed: rejected configurations wrote zero rows, shop-only seed created no operator, and repeat seed preserved the operator hash.");
    return { email, password, operatorId: operator.id, shopId: operator.shop_id };
  } finally {
    await track("database-disconnect", () => client.end());
  }
}

async function requestFixture(action, mode) {
  const reply = once(process, "message");
  process.send({ action, mode });
  const [response] = await reply;
  return response;
}

async function withServer(mode, run) {
  const { port } = await requestFixture("start", mode);
  assert.ok(Number.isInteger(port) && port > 1024);
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    assert.equal((await requestFixture("stop")).stopped, true);
  }
}

async function socketResult(url, token) {
  const socket = io(url, { auth: { token }, forceNew: true, reconnection: false, transports: ["websocket"], timeout: 2000 });
  try {
    const options = { signal: AbortSignal.timeout(operationTimeoutMs) };
    return await Promise.race([
      once(socket, "shop:joined", options).then(([room]) => ({ shopId: room.shopId })),
      once(socket, "connect_error", options).then(([error]) => ({ rejected: error.message })),
    ]);
  } finally {
    socket.disconnect();
  }
}

async function login(base, fixture, secure) {
  const { data, cookie } = await track("rest-login-and-password-verify", async () => {
    const response = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: fixture.email, password: fixture.password }),
      signal: AbortSignal.timeout(operationTimeoutMs),
    });
    assert.equal(response.status, 200);
    const { data } = await response.json();
    return { data, cookie: response.headers.get("set-cookie") };
  }, operationTimeoutMs);
  await track("jwt-cookie-lifetime", () => {
    const decoded = jwt.decode(data.token, { complete: true });
    assert.equal(decoded.header.alg, "HS256");
    assert.equal(decoded.payload.exp - decoded.payload.iat, 120);
    assert.match(cookie, /; Max-Age=120(?:;|$)/i);
    assert.match(cookie, /; HttpOnly(?:;|$)/i);
    assert.equal(/; Secure(?:;|$)/i.test(cookie), secure);
    assert.match(cookie, secure ? /; SameSite=None(?:;|$)/i : /; SameSite=Lax(?:;|$)/i);
  });
  for (const [operation, headers] of [["rest-bearer", { Authorization: `Bearer ${data.token}` }],
    ["rest-cookie", { Cookie: cookie.split(";")[0] }]]) {
    await track(operation, async () => {
      const current = await fetch(`${base}/api/auth/me`, { headers, signal: AbortSignal.timeout(operationTimeoutMs) });
      assert.equal(current.status, 200);
      assert.equal((await current.json()).data.operator.id, fixture.operatorId);
    }, operationTimeoutMs);
  }
  await track("socket-authenticate", async () =>
    assert.deepEqual(await socketResult(base, data.token), { shopId: fixture.shopId }), operationTimeoutMs);
  return data.token;
}

async function rejectToken(base, token, operation) {
  await track(`rest-reject-${operation}`, async () => {
    const response = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(operationTimeoutMs),
    });
    assert.equal(response.status, 401);
    await response.body.cancel();
  }, operationTimeoutMs);
  await track(`socket-reject-${operation}`, async () =>
    assert.deepEqual(await socketResult(base, token), { rejected: "Invalid or expired token" }), operationTimeoutMs);
}

async function checkRevokedSession(base, token, unaffectedToken, fixture) {
  const headers = { Authorization: `Bearer ${token}` };
  await track("revoked-rest-and-socket", async () => {
    const response = await fetch(`${base}/api/auth/me`, {
      headers, signal: AbortSignal.timeout(operationTimeoutMs),
    });
    assert.equal(response.status, 401);
    await response.body.cancel();
    assert.deepEqual(await socketResult(base, token), { rejected: "Operator not found or inactive" });
  }, operationTimeoutMs);
  await track("other-operator-session-remains-valid", async () => {
    const response = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${unaffectedToken}` },
      signal: AbortSignal.timeout(operationTimeoutMs),
    });
    assert.equal(response.status, 200);
    await response.body.cancel();
    assert.deepEqual(await socketResult(base, unaffectedToken), { shopId: fixture.shopId });
  }, operationTimeoutMs);
}

async function main() {
  const database = await track("verify-disposable-target", async () => {
    await identifyTempDirectory(process.cwd());
    return verifyFixtureTarget();
  });
  const fixture = await checkSeed(database);
  const directory = path.join(process.cwd(), "auth-backend");
  await track("copy-fixture-source", () =>
    fs.cp(path.join(backend, "src"), path.join(directory, "src"), { recursive: true, errorOnExist: true, force: false }));
  const currentKey = process.env.JWT_SECRET;
  const retired = await withServer("test", async base => {
    const valid = await login(base, fixture, false);
    const [header, payload, signature] = valid.split(".");
    const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), sub: "fixture-tampered" })).toString("base64url");
    const claims = { sub: fixture.operatorId };
    const now = Math.floor(Date.now() / 1000);
    const claimFixtures = [{ iat: now }, { exp: now + 120 }, { iat: null, exp: now + 120 },
      { iat: now, exp: null }, { iat: now, exp: "malformed" }, { iat: now, exp: now + 120.5 },
      { iat: now, exp: Number.MAX_SAFE_INTEGER + 1 }, { iat: now, exp: now },
      { iat: now + 60, exp: now + 120 }, { iat: now, exp: now + 7 * 86400 + 1 }];
    const invalid = ["malformed", `${header}.${changed}.${signature}`,
      jwt.sign(claims, Buffer.from(currentKey, "hex"), { algorithm: "HS256", expiresIn: -1 }),
      jwt.sign(claims, randomBytes(32), { algorithm: "HS256", expiresIn: 120 }),
      jwt.sign(claims, Buffer.from(currentKey, "hex"), { algorithm: "HS384", expiresIn: 120 }),
      jwt.sign(claims, null, { algorithm: "none", expiresIn: 120 }),
      ...claimFixtures.map(lifetime => jwt.sign(JSON.stringify({ ...claims, ...lifetime }),
        Buffer.from(currentKey, "hex"), { algorithm: "HS256" }))];
    const operations = ["malformed", "tampered", "expired", "wrong-key", "wrong-algorithm", "unsigned",
      "missing-exp", "missing-iat", "null-iat", "null-exp", "malformed-exp", "fractional-exp",
      "unsafe-exp", "zero-lifetime", "future-iat", "excessive-lifetime"];
    for (const [index, bad] of invalid.entries()) {
      await rejectToken(base, bad, operations[index]);
    }
    const unaffected = await login(base, fixture, false);
    assert.ok(valid !== unaffected, "Distinct sign-ins should issue separate credentials");
    await track("logout-revokes-established-socket", async () => {
      const socket = io(base, {
        auth: { token: valid }, forceNew: true, reconnection: false, transports: ["websocket"], timeout: 2000,
      });
      const options = { signal: AbortSignal.timeout(operationTimeoutMs) };
      try {
        await once(socket, "shop:joined", options);
        const disconnected = once(socket, "disconnect", options);
        disconnected.catch(() => {});
        const response = await fetch(`${base}/api/auth/logout`, {
          method: "POST", headers: { Authorization: `Bearer ${valid}` },
          signal: AbortSignal.timeout(operationTimeoutMs),
        });
        assert.equal(response.status, 200);
        await response.body.cancel();
        assert.equal((await disconnected)[0], "io server disconnect");
      } finally {
        socket.disconnect();
      }
    }, operationTimeoutMs);
    await checkRevokedSession(base, valid, unaffected, fixture);
    return { valid, unaffected };
  });
  await withServer("test", base => checkRevokedSession(base, retired.valid, retired.unaffected, fixture));
  await withServer("production", async base => {
    await rejectToken(base, retired.unaffected, "retired-key");
    await login(base, fixture, true);
  });
  console.log("Auth: REST and Socket.IO, signed-out socket disconnection, restart-persistent revocation, unaffected concurrent sessions, HS256, JWT/cookie expiration and key rotation passed.");
}

if (!process.connected) throw new Error("Auth checks require the disposable integration supervisor");
let finished = false;
process.once("disconnect", () => { if (!finished) process.exit(1); });
main().then(() => { process.exitCode = 0; }, () => { process.exitCode = 1; })
  .finally(() => {
    finished = true;
    if (process.connected) process.disconnect();
  });
