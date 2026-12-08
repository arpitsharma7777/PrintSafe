const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: pause } = require("node:timers/promises");
const { Client } = require("pg");
const { PDFDocument } = require("pdf-lib");
const { identifyTempDirectory, loadFakePrinter, writeSyntheticPdf } = require("./fixtures");
const { parsePublishedPort } = require("./run");

const directory = process.cwd();
const fixtureRoot = path.join(directory, "auth-backend");
const uploads = path.join(fixtureRoot, "uploads");
const staging = path.join(uploads, ".staging");
const fixtureSource = (file) => require(path.join(fixtureRoot, "src", file));
const fakePrinterName = "PrintSafe test printer";
const fixtureShopId = "84a119fd-74b0-4ce8-b4d5-c9b2a70e27e7";

async function verifyTarget() {
  await identifyTempDirectory(directory);
  const pg = new URL(process.env.DATABASE_URL);
  const redis = new URL(process.env.REDIS_URL);
  assert.ok(pg.protocol === "postgresql:" && pg.hostname === "127.0.0.1" && pg.username === "printsafe_test"
    && /^\/printsafe_test_[0-9a-f]{16}$/.test(pg.pathname)
    && /^[a-f0-9]{48}$/.test(pg.password));
  assert.ok(redis.protocol === "redis:" && redis.hostname === "127.0.0.1" && /^[a-f0-9]{48}$/.test(redis.password));
  assert.notEqual(parsePublishedPort(pg.host), parsePublishedPort(redis.host));
  assert.equal(process.env.NODE_ENV, "test");
  return pg.pathname.slice(1);
}

function gate() {
  let release;
  let entered = false;
  const pending = new Promise(resolve => { release = resolve; });
  return {
    enter() { entered = true; return pending; },
    get entered() { return entered; },
    release,
  };
}

function fixtureDiagnostic(event) {
  if (process.connected) process.send({ type: "fixture-diagnostic", event }, () => {});
}

async function startFixture() {
  await verifyTarget();
  // The complete lifecycle matrix uses one loopback client in one rate-limit window.
  process.env.JOB_RATE_LIMIT_MAX = "80";
  process.env.SESSION_RATE_LIMIT_MAX = "80";
  process.env.SHOP_PRINTER_ALLOWLIST = JSON.stringify({ [fixtureShopId]: [fakePrinterName] });
  fixtureDiagnostic("application-module-loading-started");
  const fake = loadFakePrinter();
  const driver = require("pdf-to-printer");
  let copyGate;
  let printGate;
  let inventoryGate;
  let commitGate;
  let failCreationNotification = false;
  let failNextPrint = false;
  let ambiguousDispatch = 0;
  let settlementFault;
  let failOwnerRead;
  let unlinkGate;
  let gatedUnlinkName;
  const settlementClients = new WeakSet();
  let readGate;
  let extractWrites = 0;
  const printEvents = [];
  const submissions = [];
  const copyFile = fs.copyFile;
  const print = driver.print;
  fs.copyFile = async (source, ...args) => {
    if (copyGate && path.dirname(source) === staging) await copyGate.enter();
    return copyFile(source, ...args);
  };
  const readFile = fs.readFile;
  const pdfProcessing = fixtureSource("modules/jobs/pdfProcessing.js");
  const inspectPdf = pdfProcessing.inspectPdf;
  pdfProcessing.inspectPdf = async (file, intervals) => {
    const result = await inspectPdf(file, intervals);
    if (readGate && file.startsWith(uploads + path.sep)) {
      await readGate.enter();
    }
    return result;
  };
  const writeFile = fs.writeFile;
  fs.writeFile = async (file, ...args) => {
    if (typeof file === "string" && file.startsWith(uploads + path.sep) &&
        path.basename(file).startsWith("extract-")) {
      extractWrites += 1;
    }
    return writeFile(file, ...args);
  };
  driver.print = async (file, options) => {
    if (printGate) await printGate.enter();
    const document = await PDFDocument.load(await readFile(file));
    submissions.push(document.getPages().map(page => page.getWidth()));
    if (failNextPrint) {
      failNextPrint = false;
      // This fault precedes the fake spool call. Model the adapter's definite execFile launch failure.
      const executable = "synthetic-printer.exe";
      throw Object.assign(new Error("Synthetic printer launch failure"), {
        code: "ENOENT", path: executable, syscall: "spawn " + executable, spawnargs: [],
      });
    }
    if (ambiguousDispatch > 0 && --ambiguousDispatch === 0) {
      // ENOENT alone does not establish that the executable never ran.
      throw Object.assign(new Error("Synthetic ambiguous adapter failure"), { code: "ENOENT" });
    }
    return print(file, options);
  };
  const pool = fixtureSource("config/db.js");
  let removalFailure = false;
  let failOutcome = false;
  let failEnqueue = false;
  let failDiscovery = false;
  let failBeforeUnlink = false;
  let claimRecorded = false;
  let failTemporaryKind;
  const poolQuery = pool.query;
  pool.query = function (sql, ...args) {
    if (failDiscovery && typeof sql === "string" && sql.includes("NOT EXISTS (SELECT 1 FROM document_purges")) {
      failDiscovery = false;
      return Promise.reject(Object.assign(new Error("Synthetic reconciliation outage"), { code: "ECONNREFUSED" }));
    }
    return poolQuery.call(this, sql, ...args);
  };
  const unlinkCounts = new Map();
  const unlink = fs.unlink;
  fs.unlink = async file => {
    if (file.startsWith(uploads + path.sep) && file.endsWith(".pdf")) {
      const name = path.basename(file);
      if (unlinkGate && name === gatedUnlinkName) await unlinkGate.enter();
      unlinkCounts.set(name, (unlinkCounts.get(name) || 0) + 1);
      if (removalFailure && /-purge-busy[.]pdf$/.test(name)) {
        throw Object.assign(new Error("Synthetic sharing violation"), { code: "EBUSY" });
      }
      if ((failTemporaryKind === "STAGED" && path.dirname(file) === staging) ||
          (failTemporaryKind === "EXTRACT" && name.startsWith("extract-"))) {
        failTemporaryKind = undefined;
        throw Object.assign(new Error("Synthetic temporary artifact sharing violation"), { code: "EBUSY" });
      }
    }
    return unlink(file);
  };
  const query = pool.Client.prototype.query;
  pool.Client.prototype.query = function (sql, ...args) {
    if (failOwnerRead && sql === "SELECT id FROM sessions WHERE id = $1" && args[0]?.[0] === failOwnerRead) {
      failOwnerRead = undefined;
      throw Object.assign(new Error("Synthetic owner eligibility outage"), { code: "ECONNRESET" });
    }
    if (settlementFault && /UPDATE jobs\s+SET\s+status = 'PRINTED'/.test(sql)) {
      if (settlementFault === "write") {
        settlementFault = undefined;
        throw Object.assign(new Error("Synthetic settlement write outage"), { code: "ECONNRESET" });
      }
      settlementClients.add(this);
    }
    if (sql === "COMMIT" && settlementClients.delete(this)) {
      const fault = settlementFault;
      settlementFault = undefined;
      const lost = Object.assign(new Error("Synthetic settlement acknowledgement lost"), { code: "ECONNRESET" });
      if (fault === "before-commit") return query.call(this, "ROLLBACK").then(() => { throw lost; });
      if (fault === "after-commit") return query.call(this, sql, ...args).then(() => { throw lost; });
    }
    if (failBeforeUnlink && /^UPDATE document_purges/.test(sql) && sql.includes("attempt_count + 1")) {
      claimRecorded = true;
    }
    if (failBeforeUnlink && claimRecorded && sql === "BEGIN") {
      throw Object.assign(new Error("Synthetic database outage before unlink"), { code: "ECONNRESET" });
    }
    if (failBeforeUnlink && claimRecorded && /^UPDATE document_purges/.test(sql) && args[0]?.[8] === true) {
      failBeforeUnlink = false;
      throw Object.assign(new Error("Synthetic cancellation write outage"), { code: "ECONNRESET" });
    }
    if (failEnqueue && /^INSERT INTO document_purges/.test(sql) && args[0]?.[0] === "SOURCE") {
      failEnqueue = false;
      throw Object.assign(new Error("Synthetic purge write outage"), { code: "ECONNREFUSED" });
    }
    if (failOutcome && /^UPDATE document_purges/.test(sql) && args[0]?.[4] === "REMOVED") {
      failOutcome = false;
      throw Object.assign(new Error("Synthetic outcome write outage"), { code: "ECONNRESET" });
    }
    const hold = sql === "COMMIT" && commitGate && !commitGate.claimed ? commitGate : null;
    if (!hold) return query.call(this, sql, ...args);
    hold.claimed = true;
    return query.call(this, sql, ...args).then(async result => {
      await hold.enter();
      return result;
    });
  };
  const redis = fixtureSource("config/redis.js");
  fixtureDiagnostic("redis-connection-started");
  await redis.connectRedis();
  assert.ok(redis.isRedisActive());
  fixtureDiagnostic("redis-connection-completed");
  const printerService = fixtureSource("modules/printer/printer.service.js");
  const getShopPrinters = printerService.getShopPrinters;
  printerService.getShopPrinters = async shopId => {
    if (inventoryGate) await inventoryGate.enter();
    return getShopPrinters(shopId);
  };
  const jobSocket = fixtureSource("socket/jobSocket.js");
  for (const event of ["emitJobPrinting", "emitJobPrinted", "emitJobFailed", "emitJobDeleted"]) {
    const emit = jobSocket[event];
    jobSocket[event] = (job, ...args) => {
      printEvents.push({ event, jobId: job.id });
      return emit(job, ...args);
    };
  }
  const app = fixtureSource("app.js");
  const { initSocket, getIo, closeSocket } = fixtureSource("socket/socket.js");
  const { runSessionCleanup } = fixtureSource("modules/cleanup/cleanup.service.js");
  const { runPurgeBatch } = fixtureSource("modules/cleanup/purge.service.js");
  const { reconcileOrphanFiles } = fixtureSource("modules/cleanup/reconciliation.service.js");
  fixtureDiagnostic("application-module-loading-completed");
  const controls = {
    "/__lifecycle/purge-enable-failure": () => { removalFailure = true; },
    "/__lifecycle/purge-disable-failure": () => { removalFailure = false; },
    "/__lifecycle/purge-fail-outcome": () => { failOutcome = true; },
    "/__lifecycle/purge-fail-enqueue": () => { failEnqueue = true; },
    "/__lifecycle/purge-fail-discovery": () => { failDiscovery = true; },
    "/__lifecycle/purge-fail-before-unlink": () => { claimRecorded = false; failBeforeUnlink = true; },
    "/__lifecycle/purge-fail-staging": () => { failTemporaryKind = "STAGED"; },
    "/__lifecycle/purge-fail-extract": () => { failTemporaryKind = "EXTRACT"; },
    "/__lifecycle/purge-attempts": () => Object.fromEntries(unlinkCounts),
    "/__lifecycle/purge-unlink-pause": url => {
      const name = url.searchParams.get("name");
      assert.match(name, /^[A-Za-z0-9_.-]+[.]pdf$/);
      gatedUnlinkName = name;
      unlinkGate = gate();
    },
    "/__lifecycle/purge-unlink-entered": () => unlinkGate?.entered,
    "/__lifecycle/purge-unlink-release": () => { unlinkGate.release(); unlinkGate = undefined; },
    "/__lifecycle/purge-tick": async url => {
      const at = Number(url.searchParams.get("at"));
      assert.ok(Number.isSafeInteger(at) && at > 0);
      await runPurgeBatch({ now: () => new Date(at) });
    },
    "/__lifecycle/reconcile": () => reconcileOrphanFiles(),
    "/__lifecycle/copy-pause": () => { copyGate = gate(); },
    "/__lifecycle/copy-entered": () => copyGate?.entered,
    "/__lifecycle/copy-release": () => { copyGate.release(); copyGate = undefined; },
    "/__lifecycle/print-pause": () => { printGate = gate(); },
    "/__lifecycle/print-entered": () => printGate?.entered,
    "/__lifecycle/print-release": () => { printGate.release(); printGate = undefined; },
    "/__lifecycle/inventory-pause": () => { inventoryGate = gate(); },
    "/__lifecycle/inventory-entered": () => inventoryGate?.entered,
    "/__lifecycle/inventory-release": () => { inventoryGate.release(); inventoryGate = undefined; },
    "/__lifecycle/expiry": runSessionCleanup,
    "/__lifecycle/calls": () => fake.calls.length,
    "/__lifecycle/print-evidence": () => ({ submissions, extractWrites, printEvents }),
    "/__lifecycle/fail-print": () => { failNextPrint = true; },
    "/__lifecycle/ambiguous-print": url => {
      const copy = Number(url.searchParams.get("copy"));
      assert.ok(copy === 1 || copy === 2);
      ambiguousDispatch = copy;
    },
    "/__lifecycle/fail-settlement": url => {
      const fault = url.searchParams.get("fault");
      assert.ok(["write", "before-commit", "after-commit"].includes(fault));
      settlementFault = fault;
    },
    "/__lifecycle/fail-owner-read": url => {
      const id = url.searchParams.get("session");
      assert.match(id, /^[a-f0-9-]{36}$/);
      failOwnerRead = id;
    },
    "/__lifecycle/read-pause": () => { readGate = gate(); },
    "/__lifecycle/read-entered": () => readGate?.entered,
    "/__lifecycle/read-release": () => { readGate.release(); readGate = undefined; },
    "/__lifecycle/commit-pause": () => { commitGate = gate(); },
    "/__lifecycle/commit-entered": () => commitGate?.entered,
    "/__lifecycle/commit-release": () => { commitGate.release(); commitGate = undefined; },
    "/__lifecycle/event-barrier": () => { getIo().emit("lifecycle:event-barrier"); },
    "/__lifecycle/fail-creation-event": () => { failCreationNotification = true; },
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const control = Object.hasOwn(controls, url.pathname) && controls[url.pathname];
    if (!control) return app(req, res);
    try {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ value: await control(url) }));
    } catch {
      res.statusCode = 500;
      res.end(JSON.stringify({ message: "Synthetic fixture control failed" }));
    }
  });
  initSocket(server);
  const io = getIo();
  const to = io.to.bind(io);
  io.to = (...rooms) => {
    const broadcast = to(...rooms);
    const emit = broadcast.emit.bind(broadcast);
    broadcast.emit = (event, ...args) => {
      if (failCreationNotification && event === "job:created") {
        failCreationNotification = false;
        throw new Error("Synthetic notification failure");
      }
      return emit(event, ...args);
    };
    return broadcast;
  };
  process.once("SIGTERM", async () => {
    copyGate?.release();
    printGate?.release();
    readGate?.release();
    inventoryGate?.release();
    commitGate?.release();
    unlinkGate?.release();
    server.closeAllConnections();
    await closeSocket();
    await redis.disconnectRedis();
    await pool.end();
    process.exit(0);
  });
  server.listen(0, "127.0.0.1");
}

function step(operation, outcome) {
  if (process.connected) process.send({ action: "timing", operation, outcome }, () => {});
}

async function check(operation, run) {
  step(operation, "started");
  try {
    await run();
    step(operation, "completed");
  } catch (error) {
    step(operation, "failed");
    if (error.purgeState) {
      step(error.purgeState, "started");
      step(error.purgeState, "completed");
    }
    const line = /upload-lifecycle-checks\.js:(\d+):/.exec(error.stack)?.[1];
    if (line) {
      step("assertion-line-" + line, "started");
      step("assertion-line-" + line, "completed");
    }
    console.log("Lifecycle assertion failed in " + operation + " (" + error.name + ")"
      + (Number.isInteger(error.actual) && Number.isInteger(error.expected)
        ? ": actual " + error.actual + ", expected " + error.expected : ""));
    throw error;
  }
}

async function until(predicate) {
  const deadline = performance.now() + 4500;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await pause(20);
  }
  throw new Error("Lifecycle barrier deadline exceeded");
}

async function verifyLifecycle(base, db, pdf) {
  // Use the same isolated Redis connection as the fixture for the stale-cache check.
  const redis = require("redis").createClient({ url: process.env.REDIS_URL, socket: { reconnectStrategy: false } });
  await redis.connect();
  const { rows: [shop] } = await db.query(
    "INSERT INTO shops (id, name, slug) VALUES ($1, 'Lifecycle fixture','lifecycle') RETURNING id", [fixtureShopId]);
  const { rows: [operator] } = await db.query(`
    INSERT INTO operators (shop_id,email,password_hash) VALUES ($1,'lifecycle@printsafe.test','unused-fixture') RETURNING id`, [shop.id]);
  const { signOperatorToken } = require("../../src/config/auth");
  const headers = { Authorization: "Bearer " + signOperatorToken(operator.id) };
  let unresolvedAttempt;

  async function request(endpoint, expected, options = {}) {
    const response = await fetch(base + endpoint, { ...options, signal: AbortSignal.timeout(7000) });
    if (response.status !== expected) {
      const detail = await response.json().catch(() => ({}));
      const message = String(detail.message || "");
      const category = /inconsistent types|is of type|operator does not exist|could not determine data type|could not be spooled|invalid input syntax/i.exec(message);
      console.log("Unexpected status for " + endpoint.replace(/[0-9a-f-]{36}/g, ":fixture-id") +
        ": expected " + expected + ", observed " + response.status + (category ? " (" + category[0] + ")" : ""));
    }
    if (response.status !== expected) {
      const error = new assert.AssertionError({ actual: response.status, expected, operator: "strictEqual" });
      error.purgeState = "http-status-" + response.status + "-expected-" + expected;
      throw error;
    }
    if (response.headers.get("content-type")?.startsWith("application/pdf")) return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  const control = async name => (await request("/__lifecycle/" + name, 200)).value;
  const json = (method, body) => ({ method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const cancellationGrants = new Map();
  const createSession = async (shopId = shop.id) => {
    const { data } = await request("/api/sessions", 201, json("POST", { shopId }));
    assert.match(data.cancellationGrant, /^[0-9a-f]{64}$/);
    cancellationGrants.set(data.session.id, data.cancellationGrant);
    return data.session.id;
  };
  const close = id => request("/api/sessions/" + id + "/close", 200, {
    method: "PATCH", headers: { "X-PrintSafe-Cancel": cancellationGrants.get(id) },
  });
  const print = (id, status, settings = { copies: 1, pageRange: "all" }) =>
    request("/api/jobs/" + id + "/print", status, json("PATCH", { printerName: fakePrinterName, ...settings }));
  const preview = (id, status) => request("/api/jobs/" + id + "/preview", status, { headers });
  const stageNames = () => fs.readdir(staging);
  const jobRows = async id => (await db.query("SELECT id, status, storage_key FROM jobs WHERE session_id = $1", [id])).rows;
  const files = async id => fs.readdir(path.join(uploads, id)).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const expire = id => db.query("UPDATE sessions SET expires_at = clock_timestamp() WHERE id = $1", [id]);

  async function upload(id, status, opts = {}) {
    const data = new FormData();
    if (id !== null) data.append("sessionId", id);
    data.append("file", new Blob([opts.bytes || pdf], { type: "application/pdf" }), opts.name || "fixture.pdf");
    if (opts.duplicate) data.append("sessionId", id);
    const result = await request("/api/jobs", status, { method: "POST", body: data });
    if (status === 201) {
      const job = result.data.job;
      assert.equal(Object.hasOwn(job, "storage_key"), false);
      const stored = (await jobRows(id)).find(row => row.id === job.id);
      assert.ok(stored);
      job.storage_key = stored.storage_key;
    }
    return result;
  }
  function partialUpload(id) {
    const boundary = "PrintSafeFixtureBoundary" + randomUUID();
    const prefix = Buffer.from("--" + boundary + "\r\nContent-Disposition: form-data; name=\"sessionId\"\r\n\r\n"
      + id + "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"fixture.pdf\"\r\n"
      + "Content-Type: application/pdf\r\n\r\n");
    const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
    const target = new URL("/api/jobs", base);
    const req = http.request(target, { method: "POST", headers: {
      "Content-Type": "multipart/form-data; boundary=" + boundary,
      "Content-Length": prefix.length + pdf.length + tail.length,
    } });
    const response = new Promise((resolve, reject) => {
      req.once("response", res => { res.resume(); res.once("end", () => resolve(res.statusCode)); });
      req.once("error", reject);
      req.setTimeout(7000, () => req.destroy(new Error("Fixture upload timed out")));
    });
    response.catch(() => {});
    req.write(prefix);
    req.write(pdf);
    return { req, response, finish: () => req.end(tail) };
  }
  async function empty(id) {
    assert.deepEqual(await jobRows(id), []);
    assert.deepEqual(await files(id), []);
    assert.deepEqual(await stageNames(), []);
  }

  try {
    await check("tenant-and-customer-metadata-boundaries", async () => {
      const { rows: [other] } = await db.query(
        "INSERT INTO shops (name, slug) VALUES ('Other fixture','other-fixture') RETURNING id");
      const customerSession = await createSession();
      const foreignSession = await createSession(other.id);
      const ownJob = (await upload(customerSession, 201)).data.job;
      const foreignJob = (await upload(foreignSession, 201)).data.job;
      const { rows: [foreignOperator] } = await db.query(
        "INSERT INTO operators (shop_id,email,password_hash) VALUES ($1,'other-lifecycle@printsafe.test','unused-fixture') RETURNING id",
        [other.id]);
      const otherHeaders = { Authorization: "Bearer " + signOperatorToken(foreignOperator.id) };
      assert.deepEqual((await request("/api/printers", 200, { headers: otherHeaders })).data.printers, []);
      assert.equal((await request("/api/printers", 200, { headers })).data.printers[0].name, fakePrinterName);
      await request(`/api/jobs/${foreignJob.id}/print`, 400, {
        method: "PATCH", headers: { ...otherHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ printerName: fakePrinterName, copies: 1, pageRange: "all" }),
      });
      assert.equal((await jobRows(foreignSession))[0].status, "PENDING");
      for (const [endpoint, payload] of [["profile", { name: "Updated fixture" }],
        ["settings", { preferredPrinter: fakePrinterName }]]) {
        await request(`/api/shops/lifecycle/${endpoint}`, 200, json("PATCH", payload));
        const foreign = await request(`/api/shops/other-fixture/${endpoint}`, 404, json("PATCH", payload));
        const missing = await request(`/api/shops/missing-fixture/${endpoint}`, 404, json("PATCH", payload));
        assert.deepEqual(foreign, missing);
      }
      const ownHistory = (await request("/api/jobs/history?shopSlug=lifecycle", 200, { headers })).data;
      assert.equal(ownHistory.pagination.total, 1);
      assert.deepEqual(ownHistory.jobs.map(job => job.id), [ownJob.id]);
      await request("/api/jobs/history?shopSlug=other-fixture", 403, { headers });
      const customerJob = (await request(`/api/jobs/${foreignJob.id}`, 200)).data.job;
      assert.equal(Object.hasOwn(customerJob, "storage_key"), false);
      const profile = (await request("/api/shops/lifecycle/profile", 200)).data.shop;
      assert.equal(Object.hasOwn(profile, "settings"), false);
      const operatorProfile = (await request("/api/shops/lifecycle/operator-profile", 200, { headers })).data.shop;
      assert.equal(operatorProfile.settings.preferredPrinter, fakePrinterName);
      const { rows: [unchanged] } = await db.query("SELECT name, settings FROM shops WHERE id = $1", [other.id]);
      assert.equal(unchanged.name, "Other fixture");
      assert.equal(unchanged.settings?.preferredPrinter, undefined);
      const status = (await request(`/api/sessions/${foreignSession}`, 200)).data;
      assert.equal(Object.hasOwn(status, "cancellationGrant"), false);
      const foreignClose = `/api/sessions/${foreignSession}/close`;
      await request(foreignClose, 401, { method: "PATCH" });
      await request(foreignClose, 403, {
        method: "PATCH", headers: { "X-PrintSafe-Cancel": cancellationGrants.get(customerSession) },
      });
      await request(foreignClose, 404, { method: "PATCH", headers });
      assert.equal((await jobRows(foreignSession))[0].status, "PENDING");
      await close(customerSession);
      await close(foreignSession);
    });

    await check("upload-admission-and-compatibility", async () => {
      const active = await createSession();
      const accepted = await upload(active, 201);
      assert.equal(accepted.data.job.session_id, active);
      assert.equal((await jobRows(active)).length, 1);
      assert.equal((await files(active)).length, 1);
      assert.deepEqual(await stageNames(), []);
      assert.deepEqual(await preview(accepted.data.job.id, 200), pdf);
      const before = await control("calls");
      await print(accepted.data.job.id, 200);
      assert.equal(await control("calls"), before + 1);
      assert.equal((await jobRows(active))[0].status, "PRINTED");
      assert.deepEqual(await files(active), []);

      const unknown = randomUUID();
      await upload(null, 400);
      await upload("invalid", 400);
      await upload(unknown, 404);
      await empty(unknown);
      const closed = await createSession();
      await close(closed);
      await redis.set("printsafe:v1:session:" + closed, JSON.stringify({
        id: closed, status: "ACTIVE", expires_at: new Date(Date.now() + 60000).toISOString(),
      }));
      await upload(closed, 410);
      await request("/api/sessions/" + closed, 410);
      await empty(closed);
      const expired = await createSession();
      await db.query("UPDATE sessions SET status = 'EXPIRED' WHERE id = $1", [expired]);
      await upload(expired, 410);
      await request("/api/sessions/" + expired, 410);
      await empty(expired);
    });

    await check("failed-and-interrupted-upload", async () => {
      const id = await createSession();
      await upload(id, 400, { bytes: Buffer.from("invalid fixture") });
      await upload(id, 400, { duplicate: true });
      await upload(id, 400, { bytes: Buffer.alloc(10 * 1024 * 1024 + 1) });
      await empty(id);

      await db.query("ALTER TABLE jobs ADD CONSTRAINT lifecycle_test_insert CHECK (original_filename <> 'reject-insert.pdf')");
      try { await upload(id, 500, { name: "reject-insert.pdf" }); }
      finally { await db.query("ALTER TABLE jobs DROP CONSTRAINT lifecycle_test_insert"); }
      await empty(id);

      const sentinel = path.join(uploads, "unrelated-sentinel.txt");
      await fs.writeFile(sentinel, "fixture", { flag: "wx" });
      const interrupted = partialUpload(id);
      try {
        await until(async () => (await stageNames()).length === 1);
        interrupted.req.destroy();
        await assert.rejects(interrupted.response);
        await until(async () => (await stageNames()).length === 0);
        await empty(id);
        assert.equal(await fs.readFile(sentinel, "utf8"), "fixture");
      } finally {
        interrupted.req.destroy();
        await fs.unlink(sentinel);
      }
    });

    await check("close-or-expiry-before-publication", async () => {
      for (const transition of [close, expire, async id => { await expire(id); await control("expiry"); }]) {
        const id = await createSession();
        const pending = partialUpload(id);
        try {
          await until(async () => (await stageNames()).length === 1);
          await transition(id);
          pending.finish();
          assert.equal(await pending.response, 410);
          await empty(id);
        } finally { pending.req.destroy(); }
      }
    });

    await check("publication-before-close", async () => {
      const id = await createSession();
      await control("copy-pause");
      const publishing = upload(id, 201);
      publishing.catch(() => {});
      let closing;
      try {
        await until(() => control("copy-entered"));
        closing = close(id);
        closing.catch(() => {});
        await until(async () => {
          const { rows: [row] } = await db.query(`
            SELECT EXISTS(SELECT 1 FROM pg_stat_activity
              WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock'
              AND query LIKE 'SELECT id FROM sessions WHERE id%FOR UPDATE') AS waiting`);
          return row.waiting;
        });
      } finally { await control("copy-release"); }
      await publishing;
      await closing;
      assert.deepEqual((await jobRows(id)).map(job => job.status), ["DELETED"]);
      assert.deepEqual(await files(id), []);
      assert.deepEqual(await stageNames(), []);
    });

    await check("committed-job-notification-order", async () => {
      const id = await createSession();
      const socket = require("socket.io-client").io(base, {
        auth: { token: headers.Authorization.slice(7) },
        transports: ["websocket"],
        reconnection: false,
      });
      const events = [];
      for (const name of ["job:created", "job:deleted"]) {
        socket.on(name, ({ job }) => { if (job.session_id === id) events.push([name, job]); });
      }
      const flushEvents = async () => {
        const flushed = once(socket, "lifecycle:event-barrier", { signal: AbortSignal.timeout(4000) });
        await control("event-barrier");
        await flushed;
      };
      try {
        await once(socket, "shop:joined", { signal: AbortSignal.timeout(4000) });
        await control("copy-pause");
        await control("commit-pause");
        const publishing = upload(id, 201);
        publishing.catch(() => {});
        let closing;
        try {
          try {
            await until(() => control("copy-entered"));
            assert.deepEqual(await jobRows(id), []);
            await flushEvents();
            assert.deepEqual(events, []);
          } finally { await control("copy-release"); }
          await until(() => control("commit-entered"));
          assert.deepEqual((await jobRows(id)).map(job => job.status), ["PENDING"]);
          closing = close(id);
          closing.catch(() => {});
          await until(async () => (await jobRows(id))[0]?.status === "DELETED");
          await flushEvents();
          assert.deepEqual(events, []);
        } finally { await control("commit-release"); }
        const { data: { job } } = await publishing;
        await closing;
        await flushEvents();
        assert.deepEqual(events, [
          ["job:created", {
            ...job, mime_type: "application/pdf", printed_at: null, deleted_at: null,
            failed_at: null, failure_reason: null,
          }],
          ["job:deleted", { id: job.id, session_id: id, status: "DELETED" }],
        ]);
        assert.deepEqual((await jobRows(id)).map(row => row.status), ["DELETED"]);
        assert.deepEqual(await files(id), []);
        assert.deepEqual(await stageNames(), []);
      } finally { socket.disconnect(); }
    });

    await check("job-notification-failure-and-rollback", async () => {
      const id = await createSession();
      const socket = require("socket.io-client").io(base, {
        auth: { token: headers.Authorization.slice(7) },
        transports: ["websocket"],
        reconnection: false,
      });
      const events = [];
      for (const name of ["job:created", "job:deleted"]) {
        socket.on(name, ({ job }) => { if (job.session_id === id) events.push([name, job.id]); });
      }
      try {
        await once(socket, "shop:joined", { signal: AbortSignal.timeout(4000) });
        await db.query("ALTER TABLE jobs ADD CONSTRAINT lifecycle_event_rollback CHECK (original_filename <> 'event-rollback.pdf')");
        try { await upload(id, 500, { name: "event-rollback.pdf" }); }
        finally { await db.query("ALTER TABLE jobs DROP CONSTRAINT lifecycle_event_rollback"); }
        await empty(id);
        await control("fail-creation-event");
        const { data: { job } } = await upload(id, 201);
        assert.deepEqual((await jobRows(id)).map(row => row.status), ["PENDING"]);
        assert.equal((await files(id)).length, 1);
        await close(id);
        const flushed = once(socket, "lifecycle:event-barrier", { signal: AbortSignal.timeout(4000) });
        await control("event-barrier");
        await flushed;
        assert.deepEqual(events, [["job:deleted", job.id]]);
        assert.deepEqual((await jobRows(id)).map(row => row.status), ["DELETED"]);
        assert.deepEqual(await files(id), []);
      } finally { socket.disconnect(); }
    });

    const widths = [101, 202, 303, 404, 505];
    const markedPdf = await PDFDocument.create();
    for (const width of widths) markedPdf.addPage([width, 600]);
    const markedBytes = Buffer.from(await markedPdf.save());

    const printable = async (name) => {
      const sessionId = await createSession();
      const { data: { job } } = await upload(sessionId, 201, { bytes: markedBytes, name });
      return { sessionId, job };
    };
    const sourcePath = (sessionId, job) => path.join(uploads, sessionId, path.basename(job.storage_key));
    const evidence = () => control("print-evidence");
    async function expectPrinted(sessionId, job, settings, expectedPages) {
      const before = await evidence();
      await print(job.id, 200, settings);
      const after = await evidence();
      assert.deepEqual(after.submissions.slice(before.submissions.length),
        Array.from({ length: settings.copies }, () => expectedPages));
      assert.equal(after.extractWrites - before.extractWrites, settings.pageRange === "all" ? 0 : 1);
      assert.equal((await jobRows(sessionId))[0].status, "PRINTED");
      assert.deepEqual(await files(sessionId), []);
    }

    await check("print-options-pages-order-and-copy-boundaries", async () => {
      for (const [pageRange, copies, expectedPages] of [
        ["all", 1, widths],
        ["2", 1, [202]],
        ["2-4", 1, [202, 303, 404]],
        [" 5 , 2 - 3, 2, 3 - 4 ", 20, [202, 303, 404, 505]],
      ]) {
        const { sessionId, job } = await printable();
        await expectPrinted(sessionId, job, { copies, pageRange }, expectedPages);
      }
    });

    await check("print-options-reject-without-job-or-file-side-effects", async () => {
      const { sessionId, job } = await printable();
      const before = await evidence();
      const invalidRanges = [undefined, null, "", " ", 1, false, ["1"], "All", "all,1", "a-b",
        "1,,2", "1-2-3", "1e0", "0x1", "0", "-1", "3-1", "6", "1,2-6",
        "1-9007199254740991", "9007199254740992"];
      const invalidCopies = [undefined, null, "", " ", "2", "junk", true, false, [], {}, 0, -1, 1.5, 21];
      for (const pageRange of invalidRanges) {
        const body = await print(job.id, 400, { copies: 1, pageRange });
        assert.match(body.message, /^pageRange/);
      }
      for (const copies of invalidCopies) {
        const body = await print(job.id, 400, { copies, pageRange: "all" });
        assert.match(body.message, /^Copies/);
      }
      assert.deepEqual(await evidence(), before);
      assert.deepEqual((await jobRows(sessionId)).map(row => row.status), ["PENDING"]);
      assert.deepEqual(await files(sessionId), [path.basename(job.storage_key)]);
      assert.deepEqual(await fs.readFile(sourcePath(sessionId, job)), markedBytes);
      await expectPrinted(sessionId, job, { copies: 1, pageRange: "1" }, [101]);
    });

    await check("print-options-actual-page-count", async () => {
      for (const storedCount of [null, 0, 1, 100]) {
        const { sessionId, job } = await printable();
        await db.query("UPDATE jobs SET page_count = $1 WHERE id = $2", [storedCount, job.id]);
        const before = await evidence();
        assert.match((await print(job.id, 400, { copies: 1, pageRange: "5-6" })).message, /PDF page count \(5\)/);
        assert.deepEqual(await evidence(), before);
        assert.equal((await jobRows(sessionId))[0].status, "PENDING");
        await expectPrinted(sessionId, job, { copies: 1, pageRange: "5" }, [505]);
      }
    });

    await check("print-options-extraction-cleanup-after-printer-failure", async () => {
      const { sessionId, job } = await printable();
      const before = await evidence();
      await control("fail-print");
      await print(job.id, 500, { copies: 2, pageRange: "2-3" });
      const after = await evidence();
      assert.deepEqual(after.submissions.slice(before.submissions.length), [[202, 303]]);
      assert.equal(after.extractWrites, before.extractWrites + 1);
      assert.deepEqual(await files(sessionId), [path.basename(job.storage_key)]);
      assert.equal((await jobRows(sessionId))[0].status, "FAILED");
      await expectPrinted(sessionId, job, { copies: 1, pageRange: "3" }, [303]);
    });

    await check("print-options-source-errors-and-close-during-validation", async () => {
      for (const closeSession of [false, true]) {
        const { sessionId, job } = await printable();
        const before = await evidence();
        await control("read-pause");
        const printing = print(job.id, 410, { copies: 1, pageRange: "2" });
        printing.catch(() => {});
        try {
          await until(() => control("read-entered"));
          if (closeSession) await close(sessionId);
          else await fs.unlink(sourcePath(sessionId, job));
        } finally { await control("read-release"); }
        await printing;
        assert.equal((await jobRows(sessionId))[0].status, closeSession ? "DELETED" : "FAILED");
        const after = await evidence();
        assert.deepEqual(after.submissions, before.submissions);
        assert.equal(after.extractWrites, before.extractWrites);
        assert.deepEqual(await files(sessionId), []);
      }

      const { sessionId, job } = await printable();
      const before = await evidence();
      await fs.writeFile(sourcePath(sessionId, job), "synthetic unreadable PDF");
      await print(job.id, 500, { copies: 1, pageRange: "2" });
      assert.equal((await jobRows(sessionId))[0].status, "FAILED");
      const after = await evidence();
      assert.deepEqual(after.submissions, before.submissions);
      assert.equal(after.extractWrites, before.extractWrites);
      assert.deepEqual(await files(sessionId), [path.basename(job.storage_key)]);
    });

    await check("preview-and-print-eligibility", async () => {
      const expired = await createSession();
      const expiredJob = (await upload(expired, 201)).data.job.id;
      const before = await control("calls");
      await expire(expired);
      await upload(expired, 410);
      await preview(expiredJob, 410);
      await print(expiredJob, 410);
      assert.equal(await control("calls"), before);
      assert.equal((await jobRows(expired))[0].status, "PENDING");
      await control("expiry");
      assert.equal((await jobRows(expired))[0].status, "DELETED");
      assert.deepEqual(await files(expired), []);

      const closed = await createSession();
      const closedJob = (await upload(closed, 201)).data.job.id;
      await close(closed);
      await preview(closedJob, 410);
      await print(closedJob, 410);
      assert.equal(await control("calls"), before);
      assert.deepEqual(await files(closed), []);
    });

    await check("print-claim-before-close", async () => {
      const id = await createSession();
      const job = (await upload(id, 201)).data.job.id;
      const before = await control("calls");
      await control("print-pause");
      const printing = print(job, 200);
      printing.catch(() => {});
      try {
        await until(() => control("print-entered"));
        await close(id);
        assert.equal((await jobRows(id))[0].status, "PRINTING");
        assert.equal((await files(id)).length, 1);
        assert.equal(await control("calls"), before);
        await print(job, 410);
      } finally { await control("print-release"); }
      await printing;
      assert.equal((await jobRows(id))[0].status, "PRINTED");
      assert.equal(await control("calls"), before + 1);
      assert.deepEqual(await files(id), []);
    });

    await check("close-before-print-claim", async () => {
      const id = await createSession();
      const job = (await upload(id, 201)).data.job.id;
      const before = await control("calls");
      await control("inventory-pause");
      const printing = print(job, 410);
      printing.catch(() => {});
      try {
        await until(() => control("inventory-entered"));
        await close(id);
      } finally { await control("inventory-release"); }
      await printing;
      assert.equal(await control("calls"), before);
      assert.equal((await jobRows(id))[0].status, "DELETED");
      assert.deepEqual(await files(id), []);
    });

    const deleteOnQueue = (job, status) => request("/api/jobs/" + job.id + "/delete", status, json("PATCH", {}));
    const purgeRow = async key => (await db.query(
      "SELECT * FROM document_purges WHERE artifact_key = $1", [key])).rows[0];
    const tick = at => control("purge-tick?at=" + Number(at));
    const pathExists = file => fs.access(file).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    const sourceExists = (sessionId, job) => pathExists(sourcePath(sessionId, job));
    const attempts = async job => (await control("purge-attempts"))[path.basename(job.storage_key)] || 0;

    await check("purge-transaction-rollback-and-confirmed-absence", async () => {
      const { sessionId, job } = await printable();
      await control("purge-fail-enqueue");
      await deleteOnQueue(job, 500);
      assert.equal((await jobRows(sessionId))[0].status, "PENDING");
      assert.equal(await purgeRow(job.storage_key), undefined);
      assert.equal(await sourceExists(sessionId, job), true);
      assert.equal(await attempts(job), 0);

      await fs.unlink(sourcePath(sessionId, job));
      await deleteOnQueue(job, 200);
      const row = await purgeRow(job.storage_key);
      assert.equal(row.state, "COMPLETE");
      assert.equal(row.last_outcome, "ALREADY_ABSENT");
      assert.equal(row.attempt_count, 0);
      await deleteOnQueue(job, 409);
      assert.equal((await purgeRow(job.storage_key)).attempt_count, 0);

      const aliased = await printable();
      await db.query(
        "INSERT INTO jobs (session_id, original_filename, storage_key, mime_type, file_size_bytes) VALUES ($1, 'synthetic.pdf', $2, 'application/pdf', 123)",
        [aliased.sessionId, aliased.job.storage_key.toUpperCase()]);
      await deleteOnQueue(aliased.job, 200);
      assert.equal((await purgeRow(aliased.job.storage_key)).last_outcome, "BLOCKED");
      assert.equal((await purgeRow(aliased.job.storage_key)).attempt_count, 0);
      assert.equal(await sourceExists(aliased.sessionId, aliased.job), true);
    });

    await check("purge-partial-close-and-sharing-retry", async () => {
      const { sessionId, job } = await printable("purge-busy.pdf");
      const { data: { job: second } } = await upload(sessionId, 201);
      await control("purge-enable-failure");
      await close(sessionId);
      assert.deepEqual((await jobRows(sessionId)).map(row => row.status).sort(), ["DELETED", "DELETED"]);
      assert.equal((await purgeRow(second.storage_key)).last_outcome, "REMOVED");
      const pending = await purgeRow(job.storage_key);
      assert.equal(pending.last_outcome, "TEMPORARY_FAILURE");
      assert.equal(pending.attempt_count, 1);
      assert.equal(await sourceExists(sessionId, job), true);
      await close(sessionId);
      await tick(Number(pending.next_attempt_at) - 1);
      assert.equal(await attempts(job), 1);
      await control("purge-disable-failure");
      await tick(pending.next_attempt_at);
      const retried = await purgeRow(job.storage_key);
      if (retried.state !== "COMPLETE") {
        const error = new Error("Expected the due purge to complete");
        error.purgeState = ("purge-result-" + retried.state + "-" + retried.error_code + "-" + retried.attempt_count)
          .toLowerCase().replace(/[^a-z0-9-]/g, "-");
        throw error;
      }
      assert.equal(await attempts(job), 2);
      assert.equal(retried.last_outcome, "REMOVED");
      assert.equal(await sourceExists(sessionId, job), false);
    });

    await check("purge-six-attempt-limit-and-stale-owner", async () => {
      const permanent = await printable("purge-busy.pdf");
      await control("purge-enable-failure");
      await deleteOnQueue(permanent.job, 200);
      for (const minutes of [1, 5, 15, 60, 240]) {
        const row = await purgeRow(permanent.job.storage_key);
        assert.equal(Number(row.next_attempt_at) - Number(row.updated_at), minutes * 60_000);
        await tick(row.next_attempt_at);
      }
      assert.equal(await attempts(permanent.job), 6);
      const exhausted = await purgeRow(permanent.job.storage_key);
      assert.equal(exhausted.state, "FAILED");
      assert.equal(exhausted.last_outcome, "PERSISTENT_FAILURE");
      assert.equal(await sourceExists(permanent.sessionId, permanent.job), true);

      const changed = await printable("purge-busy.pdf");
      await deleteOnQueue(changed.job, 200);
      const row = await purgeRow(changed.job.storage_key);
      const guardName = createHash("sha256").update("SOURCE:" + changed.job.storage_key).digest("hex");
      const guard = path.join(uploads, ".purge-locks", guardName);
      await fs.writeFile(guard, "synthetic stale guard", { flag: "wx" });
      await db.query("UPDATE document_purges SET state = 'RUNNING', last_outcome = NULL, error_code = NULL, next_attempt_at = NULL, lease_token = $2, lease_expires_at = $3 WHERE artifact_key = $1",
        [changed.job.storage_key, randomUUID(), row.next_attempt_at]);
      await tick(row.next_attempt_at);
      assert.equal((await purgeRow(changed.job.storage_key)).error_code, "FILESYSTEM_GUARD_EXISTS");
      assert.equal(await attempts(changed.job), 1);
      await fs.unlink(guard);

      const pointer = sourcePath(changed.sessionId, changed.job);
      await fs.rename(pointer, pointer + ".synthetic-replaced");
      await fs.writeFile(pointer, markedBytes, { flag: "wx" });
      await tick((await purgeRow(changed.job.storage_key)).next_attempt_at);
      assert.equal((await purgeRow(changed.job.storage_key)).error_code, "IDENTITY_CHANGED");
      assert.equal(await attempts(changed.job), 1);
      assert.equal(await pathExists(pointer), true);
      await control("purge-disable-failure");
    });

    await check("purge-active-source-extract-and-staging", async () => {
      const { sessionId, job } = await printable();
      await control("print-pause");
      const printing = print(job.id, 200, { copies: 1, pageRange: "2" });
      printing.catch(() => {});
      try {
        await until(() => control("print-entered"));
        await deleteOnQueue(job, 409);
        await close(sessionId);
        assert.equal((await jobRows(sessionId))[0].status, "PRINTING");
        await control("reconcile");
        await tick(Date.now() + 1000);
        assert.equal(await purgeRow(job.storage_key), undefined);
        const names = await files(sessionId);
        assert.equal(names.length, 2);
        assert.ok(names.some(name => name.startsWith("extract-")));
        assert.equal(await sourceExists(sessionId, job), true);
      } finally { await control("print-release"); }
      await printing;
      assert.deepEqual(await files(sessionId), []);

      const settling = await printable();
      await control("fail-print");
      await control("print-pause");
      const failing = print(settling.job.id, 500);
      failing.catch(() => {});
      try {
        await until(() => control("print-entered"));
        await close(settling.sessionId);
        assert.equal((await jobRows(settling.sessionId))[0].status, "PRINTING");
        assert.equal(await purgeRow(settling.job.storage_key), undefined);
      } finally { await control("print-release"); }
      await failing;
      assert.equal((await jobRows(settling.sessionId))[0].status, "DELETED");
      assert.equal((await purgeRow(settling.job.storage_key)).last_outcome, "REMOVED");

      const active = await createSession();
      await control("copy-pause");
      const publishing = upload(active, 201);
      publishing.catch(() => {});
      try {
        await until(() => control("copy-entered"));
        const staged = await stageNames();
        assert.equal(staged.length, 1);
        await control("reconcile");
        assert.deepEqual(await stageNames(), staged);
        assert.equal(await purgeRow(staged[0]), undefined);
      } finally { await control("copy-release"); }
      await publishing;
      assert.deepEqual(await stageNames(), []);
    });

    await check("purge-temporary-artifacts-retry-after-handoff", async () => {
      await control("purge-fail-staging");
      const { sessionId, job } = await printable();
      const staged = await stageNames();
      assert.equal(staged.length, 1);
      const stagedRow = await purgeRow(staged[0]);
      assert.equal(stagedRow.artifact_kind, "STAGED");
      assert.equal(stagedRow.last_outcome, "TEMPORARY_FAILURE");
      await tick(stagedRow.next_attempt_at);
      assert.equal((await purgeRow(staged[0])).last_outcome, "REMOVED");
      assert.deepEqual(await stageNames(), []);

      await control("purge-fail-extract");
      await print(job.id, 200, { copies: 1, pageRange: "2" });
      assert.equal((await jobRows(sessionId))[0].status, "PRINTED");
      const names = await files(sessionId);
      assert.equal(names.length, 1);
      assert.match(names[0], /^extract-/);
      const key = "sessions/" + sessionId + "/" + names[0];
      const extractRow = await purgeRow(key);
      assert.equal(extractRow.artifact_kind, "EXTRACT");
      assert.equal(extractRow.last_outcome, "TEMPORARY_FAILURE");
      await tick(extractRow.next_attempt_at);
      assert.equal((await purgeRow(key)).last_outcome, "REMOVED");
      assert.deepEqual(await files(sessionId), []);
    });

    await check("purge-reconciliation-preserves-outage-sentinels", async () => {
      const legacy = await printable();
      const known = sourcePath(legacy.sessionId, legacy.job);
      await db.query("UPDATE jobs SET status = 'PRINTED' WHERE id = $1", [legacy.job.id]);
      const old = new Date(Date.now() - 25 * 60 * 60_000);
      await fs.utimes(known, old, old);
      const fresh = await printable();
      await db.query("UPDATE jobs SET status = 'PRINTED' WHERE id = $1", [fresh.job.id]);
      const unmatched = path.join(uploads, legacy.sessionId, Date.now() + "-" + randomUUID() + "-unmatched.pdf");
      const abandoned = path.join(staging, "printsafe-upload-" + randomUUID() + ".pdf");
      const sentinel = path.join(uploads, "unrelated-purge-sentinel.pdf");
      for (const file of [unmatched, abandoned, sentinel]) {
        await fs.writeFile(file, markedBytes, { flag: "wx" });
        await fs.utimes(file, old, old);
      }
      await control("purge-fail-discovery");
      await request("/__lifecycle/reconcile", 500);
      assert.equal(await purgeRow(legacy.job.storage_key), undefined);
      assert.equal(await pathExists(known), true);
      await until(async () => {
        await control("reconcile");
        return (await purgeRow(legacy.job.storage_key))?.state === "PENDING";
      });
      assert.equal(await purgeRow(fresh.job.storage_key), undefined);
      await tick(Date.now() + 1000);
      assert.equal((await purgeRow(legacy.job.storage_key)).last_outcome, "REMOVED");
      assert.equal(await pathExists(known), false);
      for (const file of [unmatched, abandoned, sentinel]) assert.deepEqual(await fs.readFile(file), markedBytes);
      await fs.unlink(abandoned);
    });

    await check("purge-batch-is-limited-to-twenty", async () => {
      const keys = Array.from({ length: 22 }, () => "printsafe-upload-" + randomUUID() + ".pdf");
      for (const key of keys) await fs.writeFile(path.join(staging, key), markedBytes, { flag: "wx" });
      await db.query("INSERT INTO document_purges (artifact_kind, artifact_key) SELECT 'STAGED', unnest($1::text[])", [keys]);
      const completed = async () => (await db.query(
        "SELECT count(*)::int AS count FROM document_purges WHERE artifact_key = ANY($1) AND state = 'COMPLETE'", [keys])).rows[0].count;
      await tick(Date.now() + 1000);
      assert.equal(await completed(), 20);
      assert.equal((await stageNames()).length, 2);
      await tick(Date.now() + 1000);
      assert.equal(await completed(), 22);
      assert.deepEqual(await stageNames(), []);
    });

    async function assertProtected({ sessionId, job }, accepted, before, retryStatus = 409) {
      assert.equal((await jobRows(sessionId))[0].status, "PRINTING");
      assert.equal(await purgeRow(job.storage_key), undefined);
      assert.equal(await sourceExists(sessionId, job), true);
      await print(job.id, retryStatus);
      await deleteOnQueue(job, 409);
      assert.equal(await control("calls"), accepted);
      const events = (await evidence()).printEvents.slice(before.printEvents.length);
      assert.deepEqual(events.filter(event => event.jobId === job.id).map(event => event.event), ["emitJobPrinting"]);
    }

    const attemptHistory = async job => (await request(`/api/jobs/${job.id}/print-attempts`, 200, { headers })).data.attempts;

    await check("durable-printer-owner-and-proof-of-zero-retry", async () => {
      const owner = await printable();
      const contender = await printable();
      const calls = await control("calls");
      await control("print-pause");
      const printing = print(owner.job.id, 200);
      printing.catch(() => {});
      try {
        await until(() => control("print-entered"));
        const [attempt] = await attemptHistory(owner.job);
        assert.equal(attempt.state, "DISPATCHING");
        assert.equal(attempt.in_flight_copy, 1);
        assert.equal(attempt.released_at, null);
        await db.query("UPDATE print_attempts SET started_at = NOW() - INTERVAL '1 day' WHERE id = $1", [attempt.id]);
        await print(contender.job.id, 409);
        await deleteOnQueue(owner.job, 409);
        assert.equal(await control("calls"), calls);
        assert.equal((await jobRows(contender.sessionId))[0].status, "PENDING");
        assert.deepEqual(await attemptHistory(contender.job), []);
      } finally { await control("print-release"); }
      await printing;
      const [accepted] = await attemptHistory(owner.job);
      assert.equal(accepted.state, "ACCEPTED");
      assert.equal(accepted.accepted_copies, 1);
      assert.ok(accepted.released_at);
      await db.query("UPDATE jobs SET status = 'FAILED' WHERE id = $1", [contender.job.id]);
      await print(contender.job.id, 409);
      assert.equal(await control("calls"), calls + 1);
    });

    await check("print-settlement-failure-preserves-accepted-submission", async () => {
      for (const fault of ["purge-fail-enqueue", "fail-settlement?fault=write", "fail-settlement?fault=before-commit"]) {
        const current = await printable();
        const before = await evidence();
        const accepted = await control("calls");
        await control(fault);
        await print(current.job.id, 500);
        await assertProtected(current, accepted + 1, before);
      }
      console.log("Settlement faults: each accepted count stayed at one after a prohibited retry.");
    });

    await check("print-ambiguous-and-partial-dispatch-preserve-claim", async () => {
      for (const copy of [1, 2]) {
        const current = await printable();
        const before = await evidence();
        const accepted = await control("calls");
        await control("ambiguous-print?copy=" + copy);
        await print(current.job.id, 500, { copies: 3, pageRange: "2" });
        assert.equal((await evidence()).submissions.length - before.submissions.length, copy);
        await assertProtected(current, accepted + copy - 1, before);
        const [attempt] = await attemptHistory(current.job);
        assert.equal(attempt.state, "REVIEW");
        assert.equal(attempt.accepted_copies, copy - 1);
        assert.equal(attempt.in_flight_copy, copy);
        assert.ok(attempt.released_at);
        unresolvedAttempt = { attemptId: attempt.id, jobId: current.job.id };
        const names = await files(current.sessionId);
        assert.equal(names.length, 2);
        const extract = names.find(name => name.startsWith("extract-"));
        assert.ok(extract);
        const key = "sessions/" + current.sessionId + "/" + extract;
        const row = await purgeRow(key);
        assert.equal(row.last_outcome, "BLOCKED");
        assert.equal(row.attempt_count, 0);
        await tick(row.next_attempt_at);
        assert.equal((await purgeRow(key)).error_code, "LIVE_REFERENCE");
        assert.ok(await pathExists(path.join(uploads, current.sessionId, extract)));
      }
      console.log("Ambiguous dispatch: zero accepted on the first-copy fault and one on the partial-copy fault, with no extra submissions.");
    });

    await check("print-settlement-acknowledgement-and-session-closure", async () => {
      const committed = await printable();
      const accepted = await control("calls");
      const before = await evidence();
      await control("fail-settlement?fault=after-commit");
      await print(committed.job.id, 500);
      assert.equal((await jobRows(committed.sessionId))[0].status, "PRINTED");
      const pending = await purgeRow(committed.job.storage_key);
      assert.equal(pending.state, "PENDING");
      assert.equal(await sourceExists(committed.sessionId, committed.job), true);
      await print(committed.job.id, 409);
      assert.equal(await control("calls"), accepted + 1);
      const events = (await evidence()).printEvents.slice(before.printEvents.length);
      assert.deepEqual(events.filter(event => event.jobId === committed.job.id).map(event => event.event), ["emitJobPrinting"]);
      // PostgreSQL NOW() can carry fractional milliseconds beyond the decoded JS Date.
      await tick(Number(pending.next_attempt_at) + 1);
      assert.equal((await purgeRow(committed.job.storage_key)).last_outcome, "REMOVED");

      const closing = await printable();
      const closeBefore = await evidence();
      const closeAccepted = await control("calls");
      await control("print-pause");
      const printing = print(closing.job.id, 500);
      printing.catch(() => {});
      try {
        await until(() => control("print-entered"));
        await close(closing.sessionId);
        assert.equal((await jobRows(closing.sessionId))[0].status, "PRINTING");
        await control("purge-fail-enqueue");
      } finally { await control("print-release"); }
      await printing;
      await assertProtected(closing, closeAccepted + 1, closeBefore, 410);

      const success = await printable();
      const successBefore = await evidence();
      const successAccepted = await control("calls");
      await print(success.job.id, 200);
      const successfulEvents = (await evidence()).printEvents.slice(successBefore.printEvents.length);
      assert.deepEqual(successfulEvents.filter(event => event.jobId === success.job.id).map(event => event.event),
        ["emitJobPrinting", "emitJobPrinted"]);
      assert.equal(await control("calls"), successAccepted + 1);
      assert.equal((await jobRows(success.sessionId))[0].status, "PRINTED");
      assert.equal((await purgeRow(success.job.storage_key)).last_outcome, "REMOVED");
      console.log("Commit acknowledgement and session closure: each protected retry left the accepted count at one.");
    });

    async function orphanCandidate(table) {
      const current = await printable("purge-busy.pdf");
      await control("purge-enable-failure");
      try { await deleteOnQueue(current.job, 200); }
      finally { await control("purge-disable-failure"); }
      const row = await purgeRow(current.job.storage_key);
      assert.equal(row.attempt_count, 1);
      assert.ok(row.file_identity);
      if (table === "sessions") await db.query("DELETE FROM sessions WHERE id = $1", [current.sessionId]);
      else await db.query("DELETE FROM jobs WHERE id = $1", [current.job.id]);
      return current;
    }

    await check("purge-missing-owner-requires-durable-file-identity", async () => {
      const jobOnly = await orphanCandidate("jobs");
      await tick((await purgeRow(jobOnly.job.storage_key)).next_attempt_at);
      assert.equal((await purgeRow(jobOnly.job.storage_key)).last_outcome, "REMOVED");

      const missing = await printable();
      await control("purge-fail-enqueue");
      await deleteOnQueue(missing.job, 500);
      await db.query("INSERT INTO document_purges (artifact_kind, artifact_key, session_id, job_id) VALUES ('SOURCE', $1, $2, $3)",
        [missing.job.storage_key, missing.sessionId, missing.job.id]);
      await db.query("DELETE FROM sessions WHERE id = $1", [missing.sessionId]);
      await tick(Number((await purgeRow(missing.job.storage_key)).next_attempt_at) + 1);
      const blocked = await purgeRow(missing.job.storage_key);
      assert.equal(blocked.state, "RETRY");
      assert.equal(blocked.attempt_count, 0);
      assert.equal(await sourceExists(missing.sessionId, missing.job), true);

      const changed = await orphanCandidate("sessions");
      const file = sourcePath(changed.sessionId, changed.job);
      await fs.rename(file, file + ".synthetic-replaced");
      await fs.writeFile(file, markedBytes, { flag: "wx" });
      await tick((await purgeRow(changed.job.storage_key)).next_attempt_at);
      const replaced = await purgeRow(changed.job.storage_key);
      assert.equal(replaced.error_code, "IDENTITY_CHANGED");
      assert.equal(replaced.attempt_count, 1);
      assert.deepEqual(await fs.readFile(file), markedBytes);
    });

    await check("purge-missing-session-fences-reference-writers", async () => {
      const otherSession = await createSession();
      const current = await orphanCandidate("sessions");
      const row = () => purgeRow(current.job.storage_key);
      const file = sourcePath(current.sessionId, current.job);
      const unmatched = path.join(path.dirname(file), Date.now() + "-" + randomUUID() + "-unmatched.pdf");
      const sentinel = path.join(uploads, "independent-missing-owner-sentinel.pdf");
      for (const entry of [unmatched, sentinel]) await fs.writeFile(entry, markedBytes, { flag: "wx" });

      await control("fail-owner-read?session=" + current.sessionId);
      await tick((await row()).next_attempt_at);
      assert.equal((await row()).attempt_count, 1);
      assert.equal(await pathExists(file), true);

      await db.query("BEGIN");
      let alias;
      try {
        const result = await db.query(
          "INSERT INTO jobs (session_id, original_filename, storage_key, mime_type, file_size_bytes) VALUES ($1, 'synthetic.pdf', $2, 'application/pdf', 123) RETURNING id",
          [otherSession, current.job.storage_key.toUpperCase()]);
        alias = result.rows[0].id;
        for (let retry = 0; retry < 2; retry += 1) {
          await tick((await row()).next_attempt_at);
          assert.equal((await row()).attempt_count, 1);
          assert.equal(await pathExists(file), true);
        }
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
      await tick((await row()).next_attempt_at);
      assert.equal((await row()).error_code, "LIVE_REFERENCE");
      assert.equal((await row()).attempt_count, 1);
      await db.query("DELETE FROM jobs WHERE id = $1", [alias]);

      const guard = path.join(uploads, ".purge-locks",
        createHash("sha256").update("SOURCE:" + current.job.storage_key).digest("hex"));
      await fs.writeFile(guard, "synthetic active guard", { flag: "wx" });
      await tick((await row()).next_attempt_at);
      assert.equal((await row()).error_code, "FILESYSTEM_GUARD_EXISTS");
      assert.equal((await row()).attempt_count, 1);
      assert.equal(await pathExists(file), true);
      await fs.unlink(guard);

      await control("purge-unlink-pause?name=" + encodeURIComponent(path.basename(file)));
      const running = tick((await row()).next_attempt_at);
      running.catch(() => {});
      try {
        await until(() => control("purge-unlink-entered"));
        await db.query("BEGIN");
        try {
          await assert.rejects(db.query("LOCK TABLE jobs IN ROW EXCLUSIVE MODE NOWAIT"), { code: "55P03" });
        } finally { await db.query("ROLLBACK"); }
      } finally { await control("purge-unlink-release"); }
      await running;
      const outcome = await row();
      assert.equal(outcome.last_outcome, "REMOVED");
      assert.equal(outcome.attempt_count, 2);
      assert.equal(await pathExists(file), false);
      for (const entry of [unmatched, sentinel]) assert.deepEqual(await fs.readFile(entry), markedBytes);
    });

    let restartCases;
    await check("purge-durable-claims-before-and-after-unlink", async () => {
      const final = await printable("purge-busy.pdf");
      const before = await printable("purge-busy.pdf");
      await control("purge-enable-failure");
      await deleteOnQueue(final.job, 200);
      for (let i = 0; i < 4; i += 1) await tick((await purgeRow(final.job.storage_key)).next_attempt_at);
      assert.equal((await purgeRow(final.job.storage_key)).attempt_count, 5);
      await control("purge-disable-failure");
      await control("purge-fail-outcome");
      await tick((await purgeRow(final.job.storage_key)).next_attempt_at);
      const claimed = await purgeRow(final.job.storage_key);
      assert.equal(claimed.state, "RUNNING");
      assert.equal(claimed.attempt_count, 6);
      assert.equal(await sourceExists(final.sessionId, final.job), false);
      await control("purge-enable-failure");
      await deleteOnQueue(before.job, 200);
      const pending = await purgeRow(before.job.storage_key);
      assert.equal(pending.state, "RETRY");
      assert.equal(await sourceExists(before.sessionId, before.job), true);
      const unstarted = await printable();
      await control("purge-fail-before-unlink");
      await deleteOnQueue(unstarted.job, 200);
      const unstartedRow = await purgeRow(unstarted.job.storage_key);
      assert.equal(unstartedRow.state, "RUNNING");
      assert.equal(await sourceExists(unstarted.sessionId, unstarted.job), true);
      assert.equal(await attempts(unstarted.job), 0);
      restartCases = { completed: final.job.storage_key, pending: before.job.storage_key,
        pendingPath: sourcePath(before.sessionId, before.job), unstarted: unstarted.job.storage_key,
        unstartedPath: sourcePath(unstarted.sessionId, unstarted.job),
        at: Math.max(Number(claimed.lease_expires_at), Number(pending.next_attempt_at), Number(unstartedRow.lease_expires_at)) };
      const contender = await printable();
      // Model an ownership row left by a process that exited without recording the release.
      await db.query("UPDATE print_attempts SET released_at = NULL WHERE id = $1", [unresolvedAttempt.attemptId]);
      Object.assign(restartCases, { unresolvedAttempt, contenderId: contender.job.id, headers });
    });
    return restartCases;
  } finally {
    redis.destroy();
  }
}

async function main() {
  const database = await verifyTarget();
  await fs.mkdir(staging, { recursive: true, mode: 0o700 });
  await fs.cp(path.resolve(__dirname, "../../src"), path.join(fixtureRoot, "src"), { recursive: true, force: false, errorOnExist: true });
  await fs.writeFile(path.join(fixtureRoot, "src", "server.js"),
    "require(" + JSON.stringify(__filename) + ").startFixture().catch(() => { process.exitCode = 1; process.exit(); });");
  const pdf = await fs.readFile(await writeSyntheticPdf(directory));
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000, statement_timeout: 5500 });
  await db.connect();
  try {
    const { rows: [identity] } = await db.query("SELECT current_database() AS database, current_user AS role");
    assert.deepEqual(identity, { database, role: "printsafe_test" });
    async function startHttp() {
      const started = once(process, "message");
      process.send({ action: "start", mode: "test" });
      const [{ port }] = await started;
      assert.ok(Number.isInteger(port));
      return "http://127.0.0.1:" + port;
    }
    async function stopHttp() {
      const stopped = once(process, "message");
      process.send({ action: "stop" });
      assert.equal((await stopped)[0].stopped, true);
    }
    const base = await startHttp();
    let claimed;
    try { claimed = await verifyLifecycle(base, db, pdf); }
    finally { await stopHttp(); }
    const restarted = await startHttp();
    try {
      await check("purge-restarts-and-confirms-final-attempt-without-another-unlink", async () => {
        const tick = await fetch(restarted + "/__lifecycle/purge-tick?at=" + claimed.at, { signal: AbortSignal.timeout(7000) });
        assert.equal(tick.status, 200);
        await tick.json();
        const { rows } = await db.query("SELECT artifact_key, attempt_count, state, last_outcome FROM document_purges WHERE artifact_key = ANY($1)",
          [[claimed.completed, claimed.pending]]);
        const lookup = new Map(rows.map(row => [row.artifact_key, row]));
        assert.deepEqual(lookup.get(claimed.completed), { artifact_key: claimed.completed, attempt_count: 6,
          state: "COMPLETE", last_outcome: "ALREADY_ABSENT" });
        assert.deepEqual(lookup.get(claimed.pending), { artifact_key: claimed.pending, attempt_count: 2,
          state: "COMPLETE", last_outcome: "REMOVED" });
        await assert.rejects(fs.access(claimed.pendingPath), { code: "ENOENT" });
        const { rows: [receipt] } = await db.query(
          "SELECT state, error_code, attempt_count, next_attempt_at FROM document_purges WHERE artifact_key = $1", [claimed.unstarted]);
        assert.equal(receipt.state, "RETRY");
        assert.equal(receipt.error_code, "UNSTARTED_CLAIM");
        assert.equal(receipt.attempt_count, 0);
        await fs.access(claimed.unstartedPath);
        const resumed = await fetch(restarted + "/__lifecycle/purge-tick?at=" + Number(receipt.next_attempt_at),
          { signal: AbortSignal.timeout(7000) });
        assert.equal(resumed.status, 200);
        await resumed.json();
        const { rows: [completed] } = await db.query(
          "SELECT state, attempt_count FROM document_purges WHERE artifact_key = $1", [claimed.unstarted]);
        assert.deepEqual(completed, { state: "COMPLETE", attempt_count: 1 });
        await assert.rejects(fs.access(claimed.unstartedPath), { code: "ENOENT" });
      });
      await check("restart-preserves-unresolved-print-owner", async () => {
        const { unresolvedAttempt, contenderId, headers } = claimed;
        const response = await fetch(restarted + `/api/jobs/${unresolvedAttempt.jobId}/print-attempts`, { headers });
        assert.equal(response.status, 200);
        const [evidence] = (await response.json()).data.attempts;
        assert.equal(evidence.id, unresolvedAttempt.attemptId);
        assert.equal(evidence.released_at, null);
        for (const id of [unresolvedAttempt.jobId, contenderId]) {
          const denied = await fetch(restarted + `/api/jobs/${id}/print`, {
            method: "PATCH", headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ printerName: fakePrinterName, copies: 1, pageRange: "all" }),
            signal: AbortSignal.timeout(7000),
          });
          assert.equal(denied.status, 409);
          await denied.body.cancel();
        }
        const count = await fetch(restarted + "/__lifecycle/calls", { signal: AbortSignal.timeout(7000) });
        assert.equal((await count.json()).value, 0);
      });
    } finally { await stopHttp(); }
    console.log("Upload lifecycle and durable purge: 31 groups passed, including tenant boundaries, print-attempt ownership and restart recovery.");
  } finally { await db.end(); }
}

if (require.main === module) {
  assert.ok(process.connected, "Lifecycle checks require the disposable supervisor");
  let finished = false;
  process.once("disconnect", () => { if (!finished) process.exit(1); });
  main().then(() => { process.exitCode = 0; }, () => { process.exitCode = 1; }).finally(() => {
    finished = true;
    if (process.connected) process.disconnect();
  });
}

module.exports = { startFixture };
