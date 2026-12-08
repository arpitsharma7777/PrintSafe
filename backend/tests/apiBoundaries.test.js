const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const errorHandler = require("../src/middleware/errorHandler.middleware");
const AppError = require("../src/utils/AppError");
const jobHistoryFilters = require("../src/utils/jobHistoryFilters");

test("history filters reject invalid and ambiguous values before querying", () => {
  assert.deepEqual(jobHistoryFilters({ page: "2", limit: "10", status: "PENDING", from: "2026-12-01" }), {
    page: 2, limit: 10, status: "PENDING", from: "2026-12-01T00:00:00.000Z", to: undefined, search: undefined,
  });
  for (const filters of [
    { page: ["1", "2"] }, { page: "1.5" }, { limit: "0" }, { limit: "101" }, { status: "unknown" },
    { "from[date]": "2026-01-01" }, { from: "2026-02-30" }, { from: "2026-02-01", to: "2026-01-01" },
    { search: "fixture\0" },
  ]) assert.throws(() => jobHistoryFilters(filters), { statusCode: 400 });
});

test("HTTP errors preserve operational messages and hide parser inputs and internal details", async () => {
  const app = express();
  app.use(express.json({ limit: 128 }));
  app.post("/request", (req, res) => res.json(req.body));
  app.get("/internal", () => { throw Object.assign(new Error("private fixture database details"), { code: "42P01" }); });
  app.get("/expected", () => { throw new AppError("Expected fixture error", 409); });
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const [path, status, message, body] of [
      ["/internal", 500, "Internal Server Error"],
      ["/expected", 409, "Expected fixture error"],
      ["/request", 400, "Invalid JSON request body.", '{"synthetic-invalid-data":'],
      ["/request", 413, "Request body is too large.", JSON.stringify({ text: "x".repeat(200) })],
    ]) {
      const response = await fetch(base + path, {
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body } : {}),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { success: false, message });
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
