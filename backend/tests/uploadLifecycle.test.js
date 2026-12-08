const assert = require("node:assert/strict");
const test = require("node:test");
const { assertSessionEligible, getEligibleSession } = require("../src/modules/session/session.service");

test("session admission requires active status and a future database deadline", () => {
  assert.doesNotThrow(() => assertSessionEligible({ status: "ACTIVE", deadline_passed: false }));
  for (const state of [
    { status: "ACTIVE", deadline_passed: true },
    { status: "CLOSED", deadline_passed: false },
    { status: "EXPIRED", deadline_passed: false },
  ]) {
    assert.throws(() => assertSessionEligible(state), { statusCode: 410 });
  }
  assert.throws(() => assertSessionEligible(null), { statusCode: 404 });
});

test("eligible session metadata comes from the database and preserves its shape", async () => {
  const row = { id: "synthetic-session", status: "ACTIVE", deadline_passed: false };
  const db = {
    async query(sql, values) {
      assert.match(sql, /clock_timestamp\(\)/);
      assert.deepEqual(values, [row.id]);
      return { rows: [row] };
    },
  };
  assert.deepEqual(await getEligibleSession(row.id, db), { id: row.id, status: row.status });
  row.status = "CLOSED";
  await assert.rejects(getEligibleSession(row.id, db), { statusCode: 410 });
});
