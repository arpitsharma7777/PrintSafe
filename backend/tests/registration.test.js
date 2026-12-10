const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const bcrypt = require("bcryptjs");
const { loadFakePrinter } = require("./integration/fixtures");

test("registration configuration defaults closed and explicit mode overrides the legacy flag", () => {
  const { registrationMode } = require("../src/modules/auth/registration.service");
  assert.equal(registrationMode({}), "disabled");
  assert.equal(registrationMode({ SHOP_REGISTRATION_ENABLED: "true" }), "invite");
  for (const mode of ["disabled", "invite", "public", "typo", ""]) {
    assert.equal(registrationMode({ SHOP_REGISTRATION_ENABLED: "true", SHOP_REGISTRATION_MODE: mode, NODE_ENV: "development" }),
      ["invite", "public"].includes(mode) ? mode : "disabled");
  }
  for (const env of ["production", "staging", undefined]) {
    assert.equal(registrationMode({ SHOP_REGISTRATION_MODE: "public", SHOP_REGISTRATION_ENABLED: "true", NODE_ENV: env }), "disabled");
  }
});

test("registration's flag, field validation and rate limit protect the password hash step", async t => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  delete process.env.SHOP_REGISTRATION_ENABLED;
  delete process.env.SHOP_REGISTRATION_MODE;
  loadFakePrinter();
  const pool = require("../src/config/db");
  const dbReads = t.mock.method(pool, "query", async () => ({ rowCount: 0 }));
  const hashes = t.mock.method(bcrypt, "hash", async () => assert.fail("Unexpected password hash"));
  const server = http.createServer(require("../src/app"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/auth/register`;
  const good = {
    invitationCode: randomBytes(32).toString("base64url"),
    ownerName: "Synthetic Owner",
    shopName: "Synthetic Shop",
    email: "owner@example.test",
    password: "é".repeat(36),
  };
  const submit = async body => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await response.body.cancel();
    return response.status;
  };
  assert.equal((await fetch(url, { method: "HEAD" })).status, 404);
  assert.equal(await submit(good), 404);
  process.env.SHOP_REGISTRATION_ENABLED = "true";
  assert.equal((await fetch(url, { method: "HEAD" })).status, 204);
  assert.equal(await submit({ ...good, role: "admin" }), 400);
  assert.equal(await submit({ ...good, shopId: "foreign" }), 400);
  assert.equal(await submit({ ...good, password: "é".repeat(37) }), 400);
  assert.equal(await submit({ ...good, email: "bad" }), 400);
  assert.equal(await submit(good), 403);
  assert.equal(await submit(good), 429);
  process.env.SHOP_REGISTRATION_MODE = "disabled";
  assert.equal(await submit(good), 404);
  process.env.SHOP_REGISTRATION_MODE = "public";
  const capability = await fetch(url);
  assert.equal(capability.headers.get("cache-control"), "no-store");
  assert.equal((await capability.json()).data.mode, "public");
  const { invitationCode, ...withoutInvitation } = good;
  assert.ok(invitationCode);
  assert.equal(await submit(withoutInvitation), 503);
  assert.equal(dbReads.mock.callCount(), 1);
  assert.equal(hashes.mock.callCount(), 0);
});
