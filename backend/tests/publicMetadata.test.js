const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("public customer responses expose only display fields and operator settings require ownership", async t => {
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  const pool = require("../src/config/db");
  const { signOperatorToken } = require("../src/config/auth");
  const shop = { id: randomUUID(), slug: "fixture-shop", name: "Fixture Shop", is_active: true };
  const fullShop = { ...shop, phone: "internal contact", settings: { preferredPrinter: "internal adapter" } };
  const operator = { id: randomUUID(), shop_id: shop.id, is_active: true };
  const job = {
    id: randomUUID(), session_id: randomUUID(), original_filename: "synthetic.pdf",
    file_size_bytes: 150, page_count: 1, status: "FAILED",
    created_at: "2026-01-01T12:00:00.000Z", updated_at: "2026-01-01T12:00:01.000Z",
  };
  t.mock.method(pool, "query", async sql => {
    if (sql.includes("FROM shops")) return { rows: [fullShop] };
    if (sql.includes("FROM operators")) return { rows: [operator] };
    if (sql.includes("FROM jobs")) return {
      rows: [{ ...job, storage_key: "internal storage key", failure_reason: "internal failure detail" }],
    };
    assert.fail("Unexpected query");
  });
  loadFakePrinter();
  const server = http.createServer(require("../src/app"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function fetchJson(url, status, headers) {
    const result = await fetch(base + url, { headers, signal: AbortSignal.timeout(5000) });
    assert.equal(result.status, status);
    return (await result.json()).data;
  }

  assert.deepEqual((await fetchJson(`/api/jobs/${job.id}`, 200)).job, job);
  assert.deepEqual((await fetchJson(`/api/jobs/session/${job.session_id}`, 200)).jobs, [job]);
  assert.deepEqual((await fetchJson(`/api/jobs?sessionId=${job.session_id}`, 200)).jobs, [job]);
  assert.deepEqual((await fetchJson(`/api/shops/${shop.slug}/profile`, 200)).shop, shop);
  assert.deepEqual((await fetchJson(`/api/shops/by-id/${shop.id}/profile`, 200)).shop, shop);
  const operatorProfile = `/api/shops/${shop.slug}/operator-profile`;
  await fetchJson(operatorProfile, 401);
  assert.deepEqual((await fetchJson(operatorProfile, 200, {
    Authorization: `Bearer ${signOperatorToken(operator.id)}`,
  })).shop, fullShop);
});
