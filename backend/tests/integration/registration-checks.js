const assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const http = require("node:http");
const { once } = require("node:events");
const bcrypt = require("bcryptjs");
const { identifyTempDirectory, loadFakePrinter } = require("./fixtures");

async function main() {
  await identifyTempDirectory(process.cwd());
  const pg = new URL(process.env.DATABASE_URL);
  const redisUrl = new URL(process.env.REDIS_URL);
  assert.ok(process.env.NODE_ENV === "test" && pg.protocol === "postgresql:" &&
    pg.hostname === "127.0.0.1" && pg.username === "printsafe_test" &&
    /^\/printsafe_test_[0-9a-f]{16}$/.test(pg.pathname) && /^[a-f0-9]{48}$/.test(pg.password));
  assert.ok(redisUrl.protocol === "redis:" && redisUrl.hostname === "127.0.0.1" &&
    /^[a-f0-9]{48}$/.test(redisUrl.password) && pg.port && redisUrl.port && pg.port !== redisUrl.port);
  const server = http.createServer();
  let pool;
  let redis;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    process.env.FRONTEND_URL = origin;
    process.env.PUBLIC_BACKEND_URL = origin;
    process.env.SHOP_REGISTRATION_ENABLED = "true";
    pool = require("../../src/config/db");
    redis = require("../../src/config/redis");
    const { registerShop, createInvitation, listInvitations, revokeInvitation } = require("../../src/modules/auth/registration.service");
    const password = randomBytes(24).toString("base64url");
    assert.equal((await pool.query("SELECT current_database() AS name")).rows[0].name, pg.pathname.slice(1));
    const { rows: [existingShop] } = await pool.query(
      "INSERT INTO shops (name, slug) VALUES ('Existing synthetic shop', 'existing-synthetic') RETURNING id");
    await pool.query("INSERT INTO operators (shop_id, email, password_hash) VALUES ($1, $2, $3)",
      [existingShop.id, "existing@example.test", await bcrypt.hash(password, 10)]);
    const existingHash = (await pool.query("SELECT password_hash FROM operators WHERE email=$1", ["existing@example.test"])).rows[0].password_hash;
    const allowlisted = "PrintSafe test printer";
    process.env.SHOP_PRINTER_ALLOWLIST = JSON.stringify({ [existingShop.id]: [allowlisted] });
    loadFakePrinter();
    await redis.connectRedis();
    server.on("request", require("../../src/app"));

    async function request(path, expected, { method = "GET", data, cookie } = {}) {
      const res = await fetch(origin + "/api" + path, {
        method, headers: { Origin: origin, ...(cookie && { Cookie: cookie }),
          ...(data && { "Content-Type": "application/json" }) }, body: data && JSON.stringify(data),
        signal: AbortSignal.timeout(8000),
      });
      if (expected) assert.equal(res.status, expected, `${method} ${path}`);
      const body = await res.json();
      return { status: res.status, data: body.data, cookie: res.headers.get("set-cookie")?.split(";")[0] };
    }
    async function payload(email, shopName = "Concurrent synthetic shop") {
      const { code, id, expires_at: expires } = await createInvitation(email);
      assert.ok(expires.getTime() > Date.now() + 23 * 3600_000);
      return { id, input: { email, shopName, invitationCode: code, ownerName: "Synthetic Owner", password } };
    }
    const register = input => request("/auth/register", null, { method: "POST", data: input });
    const existing = await request("/auth/login", 200, { method: "POST", data: { email: " EXISTING@example.test ", password } });
    assert.equal(existing.data.shop.id, existingShop.id);
    assert.equal((await request("/printers", 200, { cookie: existing.cookie })).data.printers[0].name, allowlisted);

    const stale = await payload("expired@example.test");
    await pool.query("UPDATE shop_registration_invites SET created_at = NOW()-interval '2 hours', expires_at=NOW()-interval '1 hour' WHERE id=$1", [stale.id]);
    await assert.rejects(registerShop(stale.input, "invite"), { statusCode: 403 });
    const revoked = await payload("revoked@example.test");
    assert.equal(await revokeInvitation(revoked.id), true);
    await assert.rejects(registerShop(revoked.input, "invite"), { statusCode: 403 });
    const first = await payload("  FIRST@example.test ");
    await assert.rejects(registerShop({ ...first.input, email: "mismatch@example.test" }, "invite"), { statusCode: 403 });
    const stored = (await pool.query("SELECT code_digest, email FROM shop_registration_invites WHERE id=$1", [first.id])).rows[0];
    assert.deepEqual(stored.code_digest, createHash("sha256").update(first.input.invitationCode).digest());
    assert.equal(stored.email, "first@example.test");
    assert.ok((await listInvitations()).every(row => !Object.hasOwn(row, "code_digest") && !Object.hasOwn(row, "code")));
    const second = await payload("second@example.test");
    const results = await Promise.all([register(first.input), register(first.input), register(second.input)]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 201, 403]);
    assert.ok(results.every(result => !result.cookie));
    await assert.rejects(registerShop(first.input, "invite"), { statusCode: 403 });
    const { rows: shops } = await pool.query("SELECT id, slug FROM shops WHERE name=$1", [first.input.shopName]);
    assert.equal(shops.length, 2);
    assert.equal(new Set(shops.map(shop => shop.slug)).size, 2);

    const duplicates = await Promise.all([payload("double@example.test", "Duplicate Rollback"), payload(" DOUBLE@example.test ", "Duplicate Rollback")]);
    const attempts = await Promise.all(duplicates.map(({ input }) => register(input)));
    assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
    const duplicateState = await pool.query("SELECT COUNT(*)::int AS redeemed FROM shop_registration_invites WHERE id=ANY($1::uuid[]) AND redeemed_at IS NOT NULL",
      [duplicates.map(invite => invite.id)]);
    assert.equal(duplicateState.rows[0].redeemed, 1);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS shops FROM shops WHERE name='Duplicate Rollback'")).rows[0].shops, 1);
    const duplicateExisting = await payload(" EXISTING@example.test ", "Must Roll Back");
    await assert.rejects(registerShop(duplicateExisting.input, "invite"), { statusCode: 409 });
    assert.equal((await pool.query("SELECT 1 FROM shops WHERE name='Must Roll Back'")).rowCount, 0);
    assert.equal((await pool.query("SELECT redeemed_at FROM shop_registration_invites WHERE id=$1", [duplicateExisting.id])).rows[0].redeemed_at, null);
    assert.equal((await pool.query("SELECT password_hash FROM operators WHERE email='existing@example.test'")).rows[0].password_hash, existingHash);

    const account = (await pool.query("SELECT password_hash FROM operators WHERE email='first@example.test'")).rows[0];
    assert.ok(await bcrypt.compare(password, account.password_hash) && account.password_hash !== password);
    const login = await request("/auth/login", 200, { method: "POST", data: { email: first.input.email, password } });
    const { id, slug, settings } = login.data.shop;
    assert.equal(settings.onboardingPending, true);
    assert.notEqual(id, existingShop.id);
    assert.deepEqual((await request("/printers", 200, { cookie: login.cookie })).data.printers, []);
    await request("/shops/existing-synthetic/settings", 404, { method: "PATCH", data: { completeOnboarding: true }, cookie: login.cookie });
    await request(`/shops/${slug}/settings`, 400, { method: "PATCH", data: { preferredPrinter: allowlisted }, cookie: login.cookie });
    await request(`/shops/${slug}/settings`, 200, { method: "PATCH", data: { completeOnboarding: true }, cookie: login.cookie });
    assert.equal((await request("/auth/me", 200, { cookie: login.cookie })).data.shop.settings.onboardingPending, false);
    const nextLogin = await request("/auth/login", 200, { method: "POST", data: { email: first.input.email, password } });
    assert.equal(nextLogin.data.shop.settings.onboardingPending, false);

    process.env.SHOP_REGISTRATION_MODE = "public";
    assert.equal((await request("/auth/register", 200)).data.mode, "public");
    const beforeInvites = await listInvitations();
    const publicInput = { email: "Public.Owner@another-provider.test", shopName: "Public shop fixture", ownerName: "Public Owner", password };
    const publicAttempts = await Promise.all([register(publicInput), register({ ...publicInput, email: publicInput.email.toLowerCase() })]);
    assert.deepEqual(publicAttempts.map(result => result.status).sort(), [201, 409]);
    assert.ok(publicAttempts.every(result => !result.cookie));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM shops WHERE name=$1", [publicInput.shopName])).rows[0].n, 1);
    assert.equal((await register({ ...publicInput, role: "administrator" })).status, 400);
    assert.equal((await register({ ...publicInput, invitationCode: first.input.invitationCode })).status, 400);
    const registered = await request("/auth/login", 200, { method: "POST", data: { email: publicInput.email, password } });
    const publicHash = (await pool.query("SELECT password_hash FROM operators WHERE email=$1", [publicInput.email.toLowerCase()])).rows[0].password_hash;
    assert.ok(publicHash !== password && await bcrypt.compare(password, publicHash));
    assert.equal(registered.data.shop.settings.onboardingPending, true);
    assert.deepEqual((await request("/printers", 200, { cookie: registered.cookie })).data.printers, []);
    await request("/shops/existing-synthetic/settings", 404, { method: "PATCH", data: { completeOnboarding: true }, cookie: registered.cookie });
    await request(`/shops/${registered.data.shop.slug}/settings`, 400, { method: "PATCH", data: { preferredPrinter: allowlisted }, cookie: registered.cookie });
    const cache = redis.getRedisClient();
    await cache.set("printsafe:v1:rl:public-registration-global:all", "20", { EX: 60 });
    assert.equal((await register({ ...publicInput, email: "global-limit@example.test" })).status, 429);
    await cache.del("printsafe:v1:rl:public-registration-global:all");
    assert.equal((await register({ ...publicInput, email: "ip-limit@example.test" })).status, 429);
    assert.deepEqual(await listInvitations(), beforeInvites);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM operators WHERE email IN ('global-limit@example.test','ip-limit@example.test')")).rows[0].n, 0);
    console.log("Public registration: shared and per-IP limits, duplicate rollback, hashing, new operator login, tenant and printer restrictions, and unchanged invitation metadata passed.");
    console.log("Registration: invitation states, concurrent redemption, slug and normalized-email conflicts, rollback, hashing, both logins, tenant and printer restrictions, and persisted setup passed.");
  } finally {
    if (server.listening) await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await redis?.disconnectRedis();
    await pool?.end();
  }
}

if (!process.connected) throw new Error("Registration checks require the disposable integration supervisor");
process.once("disconnect", () => process.exit(1));
main().catch(error => {
  const frame = /registration-checks\.js:(\d+)/.exec(error.stack)?.[1];
  const operation = `registration-assertion-line-${frame || "unknown"}`;
  process.send({ action: "timing", operation, outcome: "started" }, () => {});
  process.send({ action: "timing", operation, outcome: "failed" }, () => {});
  console.error(`Registration verification failed (${error.code || error.name}, line ${frame || "unknown"}).`);
  process.exitCode = 1;
}).finally(() => {
  process.removeAllListeners("disconnect");
  if (process.connected) process.disconnect();
});
