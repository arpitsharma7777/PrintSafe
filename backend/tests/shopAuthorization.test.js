const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("shop mutations and history use the authenticated canonical shop", async t => {
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  process.env.JWT_EXPIRES_IN = "2m";
  const own = { id: randomUUID(), slug: randomUUID() };
  process.env.SHOP_PRINTER_ALLOWLIST = JSON.stringify({ [own.id]: ["Fixture adapter"] });
  const pool = require("../src/config/db");
  const { signOperatorToken } = require("../src/config/auth");
  loadFakePrinter();
  const server = http.createServer(require("../src/app"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const foreign = { id: randomUUID(), slug: "fixture-other-shop" };
  const operator = { id: randomUUID(), shop_id: own.id, is_active: true };
  const token = signOperatorToken(operator.id);
  const writes = [];
  const history = [];
  t.mock.method(pool, "query", async (sql, args) => {
    if (sql.includes("FROM operators")) return { rows: [operator] };
    if (sql === "SELECT id FROM shops WHERE slug = $1") {
      return { rows: [own, foreign].filter(shop => shop.slug === args[0]) };
    }
    if (sql.includes("UPDATE shops")) {
      assert.match(sql, /WHERE id = \$1/);
      writes.push(args);
      return { rows: [own] };
    }
    if (sql.includes("INNER JOIN sessions")) {
      assert.match(sql, /WHERE sessions.shop_id = \$1/);
      history.push(args[0]);
      return { rows: sql.includes("COUNT(*)") ? [{ total: 1 }] : [{ id: "fixture-job" }] };
    }
    assert.fail("Unexpected database query");
  });
  async function request(path, options = {}) {
    const response = await fetch(url + path, {
      ...options, signal: AbortSignal.timeout(3000), headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json",
      },
    });
    return { status: response.status, data: await response.json() };
  }

  for (const route of ["profile", "settings"]) {
    const options = {
      method: "PATCH",
      body: JSON.stringify({ name: "Fixture", preferredPrinter: "Fixture adapter", id: foreign.id }),
    };
    assert.equal((await request(`/api/shops/${own.slug}/${route}`, options)).status, 200);
    const absent = await request(`/api/shops/fixture-missing-shop/${route}`, options);
    assert.equal(absent.status, 404);
    assert.deepEqual(await request(`/api/shops/${foreign.slug}/${route}`, options), absent);
    assert.deepEqual(await request(`/api/shops/${own.id}/${route}`, options), absent);
  }
  assert.deepEqual(writes, [
    [own.id, "Fixture", null, null],
    [own.id, JSON.stringify({ preferredPrinter: "Fixture adapter" })],
  ]);
  assert.equal((await request(`/api/shops/${own.slug}/settings`, {
    method: "PATCH", body: JSON.stringify({ preferredPrinter: "Other printer" }),
  })).status, 400);
  assert.equal(writes.length, 2);

  for (const selection of ["", `?shopId=${own.id.toUpperCase()}&shopSlug=${own.slug}`]) {
    const result = await request(`/api/jobs/history${selection}`);
    assert.equal(result.status, 200);
    assert.equal(result.data.data.pagination.total, 1);
    assert.equal(result.data.data.jobs[0].id, "fixture-job");
  }
  assert.equal((await request(`/api/jobs/history?shopId=${foreign.id}`)).status, 403);
  assert.equal((await request(`/api/jobs/history?shopId=${own.id}&shopSlug=${foreign.slug}`)).status, 403);
  for (const selector of ["shopSlug=", "shopId=invalid", "shopSlug=a&shopSlug=b", "shopId%5Bvalue%5D=x"]) {
    assert.equal((await request(`/api/jobs/history?${selector}`)).status, 400);
  }
  assert.deepEqual(history, [own.id, own.id, own.id, own.id]);
});
