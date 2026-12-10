const assert = require("node:assert/strict");

async function verifyBrowserPrint({ request, json, shop, session, post, pool, pdf, expireSession, lookup,
  owner = undefined }) {
  owner ??= await shop("browser-owner");
  const other = await shop("browser-other");
  const sessionId = await session(owner.id);
  const { job } = await post(sessionId, 201);
  const jobRoute = `/api/jobs/${job.id}`;
  const route = `${jobRoute}/browser-print`;
  const { browserPrintingEnabled, printingEnabled, printers } = await json("/api/printers", 200, { headers: owner.headers });
  assert.equal(browserPrintingEnabled, true);
  assert.equal(printingEnabled, false);
  assert.deepEqual(printers, []);

  const start = { method: "POST", headers: owner.headers };
  const denied = async (url, status, options) => (await request(url, status, options)).arrayBuffer();
  await denied(route, 401, { method: "POST" });
  await denied(route, 403, { method: "POST", headers: other.headers });
  await denied(`${jobRoute}/print`, 403, { method: "PATCH", headers: owner.headers });
  await denied(route, 403, { ...start, headers: { ...owner.headers, Origin: "https://other.fixture.invalid" } });
  assert.equal((await pool.query("SELECT 1 FROM browser_print_attempts")).rowCount, 0);

  async function fetchAttempt() {
    try {
      const response = await request(route, 200, start);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
      return "document";
    } catch (error) {
      if (error.code === "HTTP_STATUS" && error.status === 409) return "conflict";
      throw error;
    }
  }
  const paths = await Promise.all([fetchAttempt(), fetchAttempt()]);
  assert.deepEqual(paths.sort(), ["conflict", "document"]);
  const pending = () => json(route, 200, { headers: owner.headers });
  const outcome = (id, value, status = 200, headers = owner.headers) => denied(`${route}/${id}`, status, {
    method: "PATCH", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ outcome: value }),
  });
  const first = (await pending()).attempt;
  assert.equal(first.can_confirm, true);
  const { assertNoPendingBrowserAttempt } = require("../../src/modules/jobs/browserPrint");
  await assert.rejects(assertNoPendingBrowserAttempt(pool, job.id), /awaiting operator confirmation/);
  assert.equal((await pool.query("SELECT status FROM jobs WHERE id=$1", [job.id])).rows[0].status, "PENDING");
  await outcome(first.id, "OPERATOR_CONFIRMED_PRINTED", 403, other.headers);
  await outcome(first.id, "dialog_closed", 400);
  await denied(route, 409, start);
  await outcome(first.id, "OPERATOR_CONFIRMED_CANCELLED");
  assert.equal((await pending()).attempt, null);
  await assertNoPendingBrowserAttempt(pool, job.id);
  assert.equal(await fetchAttempt(), "document");
  const second = (await pending()).attempt;
  assert.notEqual(second.id, first.id);
  await outcome(second.id, "OPERATOR_CONFIRMED_PRINTED");
  await outcome(second.id, "OPERATOR_CONFIRMED_PRINTED");
  await outcome(second.id, "OPERATOR_CONFIRMED_CANCELLED", 409);
  assert.equal((await pool.query("SELECT status FROM jobs WHERE id=$1", [job.id])).rows[0].status, "PRINTED");
  assert.equal((await lookup(sessionId)).state, "PURGE");
  await denied(route, 409, start);

  const expired = await session(owner.id);
  const { job: expiring } = await post(expired, 201);
  const expiringRoute = `/api/jobs/${expiring.id}/browser-print`;
  await denied(expiringRoute, 200, start);
  const held = (await json(expiringRoute, 200, { headers: owner.headers })).attempt;
  await pool.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expired]);
  await expireSession(expired);
  assert.equal((await lookup(expired)).state, "PURGE");
  await denied(expiringRoute, 410, start);
  await denied(`${expiringRoute}/${held.id}`, 200, {
    method: "PATCH", headers: { ...owner.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ outcome: "OPERATOR_CONFIRMED_PRINTED" }),
  });
  assert.equal((await pool.query("SELECT status FROM jobs WHERE id=$1", [expiring.id])).rows[0].status, "DELETED");
  assert.equal((await pool.query("SELECT 1 FROM print_attempts")).rowCount, 0);
  console.log("Browser printing passed: private authorized PDF, tenant and origin denial, concurrent handoff, durable manual outcomes, cancellation retry, expiry and purge, and zero native attempts.");
}

module.exports = { verifyBrowserPrint };
