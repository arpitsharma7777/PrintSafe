const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: pause } = require("node:timers/promises");
const { Client } = require("pg");
const { PDFDocument } = require("pdf-lib");
const { identifyTempDirectory, loadFakePrinter, writeSyntheticPdf } = require("./fixtures");
const { parsePublishedPort } = require("./run");

const directory = process.cwd();
const fixtureRoot = path.join(directory, "auth-backend");
const staging = path.join(directory, "staging");
const uploads = path.join(fixtureRoot, "uploads");
const fixtureSource = (file) => require(path.join(fixtureRoot, "src", file));
const fakePrinterName = "PrintSafe test printer";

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

async function startFixture() {
  await verifyTarget();
  for (const name of ["TMP", "TEMP", "TMPDIR"]) process.env[name] = staging;
  process.env.JOB_RATE_LIMIT_MAX = "50";
  process.env.SESSION_RATE_LIMIT_MAX = "50";
  const fake = loadFakePrinter();
  const driver = require("pdf-to-printer");
  let copyGate;
  let printGate;
  let inventoryGate;
  let commitGate;
  let failCreationNotification = false;
  let failNextPrint = false;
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
  fs.readFile = async (file, ...args) => {
    const contents = await readFile(file, ...args);
    if (readGate && typeof file === "string" && file.startsWith(uploads + path.sep)) {
      await readGate.enter();
    }
    return contents;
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
      throw new Error("Synthetic printer failure");
    }
    return print(file, options);
  };
  const pool = fixtureSource("config/db.js");
  const query = pool.Client.prototype.query;
  pool.Client.prototype.query = function (sql, ...args) {
    const hold = sql === "COMMIT" && commitGate && !commitGate.claimed ? commitGate : null;
    if (!hold) return query.call(this, sql, ...args);
    hold.claimed = true;
    return query.call(this, sql, ...args).then(async result => {
      await hold.enter();
      return result;
    });
  };
  const redis = fixtureSource("config/redis.js");
  await redis.connectRedis();
  assert.ok(redis.isRedisActive());
  const printerService = fixtureSource("modules/printer/printer.service.js");
  const getAvailablePrinters = printerService.getAvailablePrinters;
  printerService.getAvailablePrinters = async () => {
    if (inventoryGate) await inventoryGate.enter();
    return getAvailablePrinters();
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
  const controls = {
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
    const control = Object.hasOwn(controls, req.url) && controls[req.url];
    if (!control) return app(req, res);
    try {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ value: await control() }));
    } catch {
      res.statusCode = 500;
      res.end();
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
    server.closeAllConnections();
    await closeSocket();
    await redis.disconnectRedis();
    await pool.end();
    process.exit(0);
  });
  server.listen(0);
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
  const { rows: [shop] } = await db.query("INSERT INTO shops (name, slug) VALUES ('Lifecycle fixture','lifecycle') RETURNING id");
  const { rows: [operator] } = await db.query(`
    INSERT INTO operators (shop_id,email,password_hash) VALUES ($1,'lifecycle@printsafe.test','unused-fixture') RETURNING id`, [shop.id]);
  const { signOperatorToken } = require("../../src/config/auth");
  const headers = { Authorization: "Bearer " + signOperatorToken(operator.id) };

  async function request(endpoint, expected, options = {}) {
    const response = await fetch(base + endpoint, { ...options, signal: AbortSignal.timeout(7000) });
    if (response.status !== expected) {
      const detail = await response.json().catch(() => ({}));
      const message = String(detail.message || "");
      const category = /inconsistent types|is of type|operator does not exist|could not determine data type|could not be spooled|invalid input syntax/i.exec(message);
      console.log("Unexpected status for " + endpoint.replace(/[0-9a-f-]{36}/g, ":fixture-id") +
        ": expected " + expected + ", observed " + response.status + (category ? " (" + category[0] + ")" : ""));
    }
    assert.equal(response.status, expected, endpoint.split("?")[0]);
    if (response.headers.get("content-type")?.startsWith("application/pdf")) return Buffer.from(await response.arrayBuffer());
    return response.json();
  }
  const control = async name => (await request("/__lifecycle/" + name, 200)).value;
  const json = (method, body) => ({ method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const createSession = async () => (await request("/api/sessions", 201, json("POST", { shopId: shop.id }))).data.session.id;
  const close = id => request("/api/sessions/" + id + "/close", 200, { method: "PATCH" });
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
    return request("/api/jobs", status, { method: "POST", body: data });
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
          ["job:created", job],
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

    const printable = async () => {
      const sessionId = await createSession();
      const { data: { job } } = await upload(sessionId, 201, { bytes: markedBytes });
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
  } finally {
    redis.destroy();
  }
}

async function main() {
  const database = await verifyTarget();
  await fs.mkdir(staging);
  await fs.cp(path.resolve(__dirname, "../../src"), path.join(fixtureRoot, "src"), { recursive: true, force: false, errorOnExist: true });
  await fs.writeFile(path.join(fixtureRoot, "src", "server.js"),
    "require(" + JSON.stringify(__filename) + ").startFixture().catch(() => { process.exitCode = 1; process.exit(); });");
  const pdf = await fs.readFile(await writeSyntheticPdf(directory));
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000, statement_timeout: 5500 });
  await db.connect();
  try {
    const { rows: [identity] } = await db.query("SELECT current_database() AS database, current_user AS role");
    assert.deepEqual(identity, { database, role: "printsafe_test" });
    const started = once(process, "message");
    process.send({ action: "start", mode: "test" });
    const [{ port }] = await started;
    assert.ok(Number.isInteger(port));
    try {
      await verifyLifecycle("http://127.0.0.1:" + port, db, pdf);
    } finally {
      const stopped = once(process, "message");
      process.send({ action: "stop" });
      assert.equal((await stopped)[0].stopped, true);
    }
    console.log("Upload lifecycle: admission, cleanup, publication and close ordering, expiry, preview, strict print settings, page identity, copy counts, and fake print verified.");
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
