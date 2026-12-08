const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("public route limits run before sign-in, QR session creation, and customer reads", async t => {
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  process.env.SESSION_RATE_LIMIT_MAX = "2";
  const auth = require("../src/modules/auth/auth.service");
  const shop = require("../src/modules/shop/shop.service");
  const session = require("../src/modules/session/session.service");
  const logins = t.mock.method(auth, "login", async () => ({ token: "fixture", operator: {}, shop: {} }));
  t.mock.method(shop, "getShopBySlug", async () => ({ id: "fixture-shop", is_active: true }));
  const sessions = t.mock.method(session, "createSession", async () => ({ id: "fixture-session" }));
  loadFakePrinter();
  const server = http.createServer(require("../src/app"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, path) {
    const response = await fetch(base + path, { method, redirect: "manual", signal: AbortSignal.timeout(5000) });
    await response.arrayBuffer();
    return response;
  }
  for (let i = 0; i < 15; i++) assert.equal((await request("POST", "/api/auth/login")).status, 200);
  const limited = await request("POST", "/api/auth/login");
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal(logins.mock.callCount(), 15);

  assert.equal((await request("GET", "/s/fixture-shop")).status, 302);
  assert.equal((await request("GET", "/api/shops/fixture-shop")).status, 302);
  assert.equal((await request("GET", "/s/fixture-shop")).status, 429);
  assert.equal(sessions.mock.callCount(), 2);
  const image = await request("GET", "/api/shops/fixture-shop/qr");
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("ratelimit-limit"), "30");

  for (const [method, url] of [
    ["GET", "/api/sessions/invalid"], ["PATCH", "/api/sessions/invalid/close"],
    ["GET", "/api/jobs/session/invalid"], ["GET", "/api/jobs?sessionId=invalid"],
    ["GET", "/api/jobs/invalid"], ["GET", "/api/shops/fixture-shop/profile"],
    ["GET", "/api/shops/by-id/invalid/profile"],
  ]) {
    const response = await request(method, url);
    assert.ok(response.status < 500);
    assert.equal(response.headers.get("ratelimit-limit"), "120");
  }
  const operatorQueue = await request("GET", "/api/jobs");
  assert.equal(operatorQueue.status, 401);
  assert.equal(operatorQueue.headers.get("ratelimit-limit"), null);
});
