const assert = require("node:assert/strict");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("expiry cleanup advances past failures and wraps after a short batch", async t => {
  loadFakePrinter();
  const repository = require("../src/modules/session/session.repository");
  const session = require("../src/modules/session/session.close.service");
  const size = repository.EXPIRY_SWEEP_SIZE;
  const full = Array.from({ length: size }, (_, index) => ({ id: "fixture-" + index, expires_at: "synthetic-time" }));
  const tail = [{ id: "fixture-last", expires_at: "another-synthetic-time" }];
  const cursors = [];
  const pages = [full, tail, []];
  t.mock.method(repository, "findExpiredActiveSessions", async cursor => {
    cursors.push(cursor);
    return pages.shift();
  });
  t.mock.method(session, "expireSession", async id => {
    if (id === full[0].id) throw Object.assign(new Error("synthetic interruption"), { code: "ECONNREFUSED" });
  });
  const { runSessionCleanup } = require("../src/modules/cleanup/cleanup.service");
  const first = await runSessionCleanup();
  assert.deepEqual(first, { discovered: size, completed: size - 1, connectivityFailures: 1, unexpectedFailures: 0 });
  assert.equal((await runSessionCleanup()).completed, 1);
  assert.equal((await runSessionCleanup()).discovered, 0);
  assert.deepEqual(cursors, [undefined, full.at(-1), undefined]);
});
