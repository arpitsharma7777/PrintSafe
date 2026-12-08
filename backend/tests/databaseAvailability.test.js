const assert = require("node:assert/strict");
const test = require("node:test");
const pool = require("../src/config/db");
const { isDatabaseUnavailable } = require("../src/config/databaseAvailability");
const { login } = require("../src/modules/auth/auth.service");

const refused = Object.assign(new Error("Synthetic connection refusal"), { code: "ECONNREFUSED" });
const unexpected = Object.assign(new Error("Synthetic query failure"), { code: "42P01" });

test("availability errors are distinct from credentials and unexpected SQL errors", () => {
  assert.equal(isDatabaseUnavailable(new AggregateError([refused, refused])), true);
  assert.equal(isDatabaseUnavailable(new AggregateError([refused, unexpected])), false);
  assert.equal(isDatabaseUnavailable(new Error("timeout exceeded when trying to connect")), true);
  assert.equal(isDatabaseUnavailable({ code: "57P01" }), true);
  assert.equal(isDatabaseUnavailable({ code: "28P01" }), false);
  assert.equal(isDatabaseUnavailable(unexpected), false);
});

test("login rejects malformed credentials, sanitizes outages, and propagates unexpected database errors", async t => {
  const query = t.mock.method(pool, "query", async () => { throw new AggregateError([refused, refused]); });
  await assert.rejects(login("fixture@printsafe.test", {}), { statusCode: 400 });
  assert.equal(query.mock.callCount(), 0);
  await assert.rejects(login("fixture@printsafe.test", "synthetic-password"), {
    statusCode: 503,
    message: "Sign-in is temporarily unavailable. Please try again shortly.",
  });
  query.mock.mockImplementation(async () => { throw unexpected; });
  await assert.rejects(login("fixture@printsafe.test", "synthetic-password"), error => error === unexpected);
});
