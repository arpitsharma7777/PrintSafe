const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("only the creating client or a shop operator can request session closure", async t => {
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  const shopId = randomUUID();
  const first = { id: randomUUID(), shop_id: shopId };
  const second = { id: randomUUID(), shop_id: shopId };
  const operator = { id: randomUUID(), shop_id: shopId, is_active: true };
  const pool = require("../src/config/db");
  t.mock.method(pool, "query", async sql => {
    assert.match(sql, /FROM operators/);
    return { rows: [operator] };
  });
  const session = require("../src/modules/session/session.service");
  const shop = require("../src/modules/shop/shop.service");
  t.mock.method(shop, "getShopBySlug", async () => ({ id: shopId, is_active: true }));
  t.mock.method(session, "createSession", async () => first);
  t.mock.method(session, "getEligibleSession", async () => first);
  const service = require("../src/modules/session/session.close.service");
  const close = t.mock.method(service, "closeSession", async id => ({ id, status: "CLOSED" }));
  const { signOperatorToken } = require("../src/config/auth");
  loadFakePrinter();
  const server = http.createServer(require("../src/app"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) =>
    fetch(base + path, { ...options, redirect: "manual", signal: AbortSignal.timeout(5000) });
  const create = await request("/api/sessions", {
    method: "POST", body: JSON.stringify({ shopId }), headers: { "Content-Type": "application/json" },
  });
  assert.equal(create.status, 201);
  assert.equal(create.headers.get("cache-control"), "no-store");
  const { data: { cancellationGrant } } = await create.json();
  assert.match(cancellationGrant, /^[0-9a-f]{64}$/);
  const redirect = await request("/s/fixture");
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("cache-control"), "no-store");
  assert.equal(new URL(redirect.headers.get("location")).hash, "#cancel=" + cancellationGrant);
  await redirect.body.cancel();
  const profile = await request(`/api/sessions/${first.id}`);
  assert.equal(Object.hasOwn((await profile.json()).data, "cancellationGrant"), false);

  async function cancel(id, status, headers) {
    const response = await request(`/api/sessions/${id}/close`, { method: "PATCH", headers });
    assert.equal(response.status, status);
    await response.json();
  }
  await cancel(first.id, 401);
  await cancel(first.id, 403, { "X-PrintSafe-Cancel": "invalid" });
  await cancel(second.id, 403, { "X-PrintSafe-Cancel": cancellationGrant });
  assert.equal(close.mock.callCount(), 0);
  await cancel(first.id, 200, { "X-PrintSafe-Cancel": cancellationGrant });
  await cancel(second.id, 200, { Authorization: `Bearer ${signOperatorToken(operator.id)}` });
  assert.deepEqual(close.mock.calls.map(call => call.arguments), [
    [first.id, undefined], [second.id, shopId],
  ]);
});
