const assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const { createServer } = require("node:https");
const http = require("node:http");
const net = require("node:net");
const tls = require("node:tls");
const fs = require("node:fs/promises");
const { once } = require("node:events");
const { PDFDocument } = require("pdf-lib");
const bcrypt = require("bcryptjs");
const { identifyTempDirectory } = require("./fixtures");
const { parsePublishedPort } = require("./run");

let stage = "disposable target";
function reportFailure(error) {
  const rawCode = error.code || error.name?.toUpperCase() || "UNEXPECTED";
  const code = /^[A-Z0-9_]{1,40}$/.test(rawCode) ? rawCode : "UNEXPECTED";
  const line = error.stack?.match(/cloud-checks\.js:(\d+):/)?.[1] || "0";
  const frame = error.stack?.split("\n").slice(1).join("\n").match(/(?:[\\/]|node:)([a-zA-Z0-9_.-]+):(\d+):/);
  const location = frame ? ` source ${frame[1]}:${frame[2]}` : "";
  console.log(`Cloud check: ${stage} (${code})${code === "HTTP_STATUS" ? ` HTTP ${error.status} expected ${error.expected}` : ""} line ${line}${location}`);
}
process.on("uncaughtExceptionMonitor", reportFailure);

async function main() {
  const registrationOtp = process.argv[2] === "--registration-otp" ? require("./registration-otp-checks") : undefined;
  const helperGui = process.argv[2] === "--windows-helper-gui";
  const directPrint = process.argv[2] === "--windows-print-helper" || helperGui;
  const browserPrint = process.argv[2] === "--browser-print" || Boolean(registrationOtp) || directPrint;
  await identifyTempDirectory(process.cwd());
  const pg = new URL(process.env.DATABASE_URL);
  const redis = new URL(process.env.REDIS_URL);
  assert.match(pg.href, /^postgresql:\/\/printsafe_test:[a-f0-9]{48}@127\.0\.0\.1:\d+\/printsafe_test_[a-f0-9]{16}$/);
  assert.match(redis.href, /^redis:\/\/:[a-f0-9]{48}@127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(parsePublishedPort(pg.host), parsePublishedPort(redis.host));
  assert.equal(process.env.NODE_ENV, "test");
  stage = "loopback tls setup";

  const objects = new Map();
  let nextPut;
  let denyBucket = true;
  let nextDeleteFails = false;
  const bucket = "fixture-pdfs";
  const credentials = { key: await fs.readFile("fixture-key.pem"), cert: await fs.readFile("fixture-ca.pem") };
  const endpoint = createServer(credentials,
    (req, res) => { void handle(req, res).catch(() => res.writeHead(500).end()); });
  async function handle(req, res) {
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ")) return res.writeHead(403).end();
    const url = new URL(req.url, "https://fixture.test");
    const key = decodeURIComponent(url.pathname.split("/").slice(2).join("/"));
    if (!key && req.method === "HEAD") return res.writeHead(denyBucket ? 503 : 200).end();
    if (!key && url.searchParams.get("list-type") === "2") {
      const keys = [...objects.keys()].filter(value => value.startsWith(url.searchParams.get("prefix")));
      return res.writeHead(200, { "content-type": "application/xml" }).end(
        "<ListBucketResult><IsTruncated>false</IsTruncated>" +
        keys.map(value => "<Contents><Key>" + value + "</Key></Contents>").join("") + "</ListBucketResult>");
    }
    if (req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const etag = '"' + createHash("sha256").update(bytes).digest("hex") + '"';
      const digest = req.headers["x-amz-meta-sha256"];
      const upload = req.headers["x-amz-meta-upload-id"];
      const reservation = await pool.query("SELECT 1 FROM document_objects WHERE id=$1 AND state='PENDING'", [upload]);
      assert.equal(reservation.rowCount, 1);
      objects.set(key, { bytes, etag, digest, upload });
      const fault = nextPut;
      nextPut = undefined;
      if (fault && await fault(req)) return;
      return res.writeHead(200, { ETag: etag }).end();
    }
    const object = objects.get(key);
    if (req.method === "DELETE") {
      if (nextDeleteFails) {
        nextDeleteFails = false;
        return res.writeHead(503).end();
      }
      objects.delete(key);
      return res.writeHead(204).end();
    }
    if (!object) return res.writeHead(404).end();
    if (req.headers["if-match"] && req.headers["if-match"] !== object.etag) return res.writeHead(412).end();
    return res.writeHead(200, {
      ETag: object.etag, "content-length": object.bytes.length,
      "x-amz-meta-sha256": object.digest, "x-amz-meta-upload-id": object.upload,
    }).end(req.method === "HEAD" ? undefined : object.bytes);
  }

  endpoint.listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  const redisTunnel = tls.createServer(credentials, incoming => {
    const upstream = net.connect(Number(redis.port), "127.0.0.1");
    incoming.on("error", () => upstream.destroy());
    upstream.on("error", () => incoming.destroy());
    incoming.on("close", () => upstream.destroy());
    upstream.on("close", () => incoming.destroy());
    incoming.pipe(upstream).pipe(incoming);
  });
  redisTunnel.listen(0, "127.0.0.1");
  await once(redisTunnel, "listening");
  const redisTlsUrl = new URL(redis.href.replace(/^redis:/, "rediss:"));
  redisTlsUrl.port = redisTunnel.address().port;
  Object.assign(process.env, {
    NODE_ENV: "production", LOG_LEVEL: "silent", PRINTSAFE_CLOUD_PROFILE: "synthetic",
    PRINTSAFE_STORAGE_DRIVER: "s3", CLOUD_ADMISSIONS_ENABLED: "true",
    PRINT_EXECUTION_MODE: browserPrint ? "browser" : "disabled", SHOP_REGISTRATION_MODE: "invite",
    WINDOWS_PRINT_HELPER_ENABLED: String(directPrint),
    S3_ENDPOINT: "https://127.0.0.1:" + endpoint.address().port,
    S3_BUCKET: bucket, S3_REGION: "fixture", S3_ACCESS_KEY_ID: randomBytes(12).toString("hex"),
    S3_SECRET_ACCESS_KEY: randomBytes(24).toString("hex"),
    REDIS_URL: redisTlsUrl.href,
  });
  const mockBrevo = registrationOtp?.mockBrevo();
  objects.set("printsafe-private-probe.pdf", { bytes: Buffer.from("canary"), etag: '"fixture"', digest: "probe", upload: "probe" });
  const pool = require("../../src/config/db");
  const cache = require("../../src/config/redis");
  const { reconcile } = require("../../src/modules/cleanup/objectMaintenance");
  const { expireSession, closeSession } = require("../../src/modules/session/session.close.service");
  const { initSocket, closeSocket } = require("../../src/socket/socket");
  let app;
  let base;
  async function startServer() {
    app = http.createServer(require("../../src/app"));
    initSocket(app);
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    base = "http://127.0.0.1:" + app.address().port;
  }
  async function stopServer() {
    if (!app) return;
    app.closeAllConnections();
    await closeSocket();
    app = undefined;
  }
  stage = "setup";
  try {
    await cache.connectRedis();
    for (let i = 0; !cache.isRedisActive() && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(cache.isRedisActive(), true);
    await startServer();
    async function request(route, expected, options) {
      const response = await fetch(base + route, { ...options, signal: AbortSignal.timeout(15000) });
      if (response.status !== expected) {
        await response.body?.cancel();
        throw Object.assign(new Error("Unexpected fixture status"), { code: "HTTP_STATUS", status: response.status, expected });
      }
      return response;
    }
    const json = async (...args) => (await (await request(...args)).json()).data;
    const password = randomBytes(20).toString("base64url");
    const hash = await bcrypt.hash(password, 10);
    const shop = async (slug) => {
      const { rows: [row] } = await pool.query("INSERT INTO shops (name,slug) VALUES ($1,$1) RETURNING id", [slug]);
      const email = slug + "@fixture.invalid";
      await pool.query("INSERT INTO operators (shop_id,email,password_hash) VALUES ($1,$2,$3)", [row.id, email, hash]);
      const { token } = await json("/api/auth/login", 200, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      return { id: row.id, headers: { Authorization: "Bearer " + token } };
    };
    const session = async (shopId) => (await pool.query(
      "INSERT INTO sessions (shop_id,expires_at) VALUES ($1,clock_timestamp()+interval '10 minutes') RETURNING id", [shopId])).rows[0].id;
    const document = await PDFDocument.create();
    document.addPage();
    const pdf = Buffer.from(await document.save());
    const post = (sessionId, status) => {
      const body = new FormData();
      body.append("sessionId", sessionId);
      body.append("file", new Blob([pdf], { type: "application/pdf" }), "synthetic.pdf");
      return json("/api/jobs", status, { method: "POST", body });
    };
    const lookup = async id => (await pool.query("SELECT * FROM document_objects WHERE session_id=$1 ORDER BY due_at", [id])).rows[0];
    const readyAt = (id) => pool.query("UPDATE document_objects SET due_at=clock_timestamp()-interval '1 second' WHERE session_id=$1", [id]);

    if (directPrint) {
      stage = helperGui ? "windows helper gui and bundled pipe" : "direct Windows printing with a fake printer";
      denyBucket = false;
      await reconcile();
      await request("/api/health", 200);
      if (helperGui) {
        await require("./windows-helper-gui-checks").verifyWindowsHelperGui({ request, json, shop, base });
        return;
      }
      const { verifyWindowsHelper } = require("./windows-helper-checks");
      await verifyWindowsHelper({ request, json, shop, session, post, pool, pdf, lookup, base });
      return;
    }
    if (browserPrint) {
      const { verifyBrowserPrint } = require("./browser-print-checks");
      stage = "browser printing and operator confirmation";
      denyBucket = false;
      await reconcile();
      const owner = registrationOtp ? await registrationOtp.verifyRegistrationOtp({ request, json, pool, cache, mockBrevo }) : undefined;
      await verifyBrowserPrint({ request, json, shop, session, post, pool, pdf, expireSession, lookup, owner });
      return;
    }

    stage = "readiness and script reload";
    await reconcile();
    process.env.S3_BUCKET = "wrong-fixture-bucket";
    await assert.rejects(reconcile(), /does not match the database binding/);
    process.env.S3_BUCKET = bucket;
    await (await request("/api/health", 503)).arrayBuffer();
    denyBucket = false;
    await cache.getRedisClient().sendCommand(["SCRIPT", "FLUSH"]);
    const owner = await shop("cloud-owner");
    const other = await shop("cloud-other");

    stage = "authorized preview and expiry";
    const live = await session(owner.id);
    const { job } = await post(live, 201);
    let row = await lookup(live);
    assert.equal(row.state, "LIVE");
    const preview = "/api/jobs/" + job.id + "/preview";
    const response = await request(preview, 200, { headers: owner.headers });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
    await (await request(preview, 401)).arrayBuffer();
    await (await request(preview, 403, { headers: other.headers })).arrayBuffer();
    await (await request("/api/jobs/" + job.id + "/print", 403, { method: "PATCH", headers: owner.headers })).arrayBuffer();
    assert.equal((await pool.query("SELECT 1 FROM print_attempts")).rowCount, 0);
    await pool.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [live]);
    await (await request(preview, 410, { headers: owner.headers })).arrayBuffer();
    await expireSession(live);
    assert.equal((await lookup(live)).state, "PURGE");
    nextDeleteFails = true;
    await reconcile();
    assert.equal((await lookup(live)).state, "PURGE");
    assert.ok(objects.has(row.object_key));
    await readyAt(live);
    await reconcile();
    assert.equal((await lookup(live)).state, "PURGED");
    assert.ok(!objects.has(row.object_key));

    stage = "uncertain PUT and session closure";
    const uncertain = await session(owner.id);
    nextPut = request => { request.socket.destroy(); return true; };
    await post(uncertain, 503);
    row = await lookup(uncertain);
    assert.equal(row.state, "PENDING");
    assert.equal(row.job_id, null);
    assert.ok(objects.has(row.object_key));
    await pool.query("UPDATE document_objects SET due_at=clock_timestamp()-interval '1 second' WHERE id=$1", [row.id]);
    await stopServer();
    await startServer();
    await reconcile();
    assert.equal((await lookup(uncertain)).state, "PURGED");
    const closed = await session(owner.id);
    nextPut = async () => { await closeSession(closed, owner.id); };
    await post(closed, 410);
    assert.equal((await lookup(closed)).job_id, null);
    await readyAt(closed);
    await reconcile();
    assert.equal((await lookup(closed)).state, "PURGED");

    stage = "readiness recovery";
    let status;
    const readinessDeadline = Date.now() + 12_000;
    do {
      const response = await fetch(base + "/api/health", { signal: AbortSignal.timeout(5000) });
      status = response.status;
      await response.body.cancel();
      if (status === 200) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    } while (Date.now() < readinessDeadline);
    assert.equal(status, 200);

    stage = "quota";
    const held = await session(owner.id);
    const { job: heldJob } = await post(held, 201);
    const budget = process.env.CLOUD_MAX_OUTSTANDING_BYTES;
    process.env.CLOUD_MAX_OUTSTANDING_BYTES = String(pdf.length);
    await post(await session(owner.id), 503);
    if (budget === undefined) delete process.env.CLOUD_MAX_OUTSTANDING_BYTES;
    else process.env.CLOUD_MAX_OUTSTANDING_BYTES = budget;
    stage = "mismatch";
    row = await lookup(held);
    objects.get(row.object_key).etag = '"replaced"';
    stage = "mismatch preview";
    await (await request("/api/jobs/" + heldJob.id + "/preview", 503, { headers: owner.headers })).arrayBuffer();
    stage = "mismatch delete";
    await (await request("/api/jobs/" + heldJob.id + "/delete", 200, { method: "PATCH", headers: owner.headers })).arrayBuffer();
    stage = "mismatch purge";
    await reconcile();
    assert.equal((await lookup(held)).state, "REVIEW");
    assert.ok(objects.has(row.object_key));
    stage = "quarantine";
    objects.set("printsafe/v1/unowned.pdf", objects.get(row.object_key));
    await reconcile();
    assert.equal((await pool.query("SELECT 1 FROM document_object_quarantine")).rowCount, 1);
    assert.ok(objects.has("printsafe/v1/unowned.pdf"));
    stage = "redis shutdown";
    await cache.disconnectRedis();
    stage = "redis failure";
    await (await request("/api/auth/login", 503, { method: "POST" })).arrayBuffer();
    await cache.connectRedis();
    for (let i = 0; !cache.isRedisActive() && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(cache.isRedisActive(), true);
    assert.ok((await shop("cloud-reconnected")).id);
    console.log("Cloud fixture passed: TLS object and Redis transport, reservation, preview, tenant denial, expiry, print denial, delete retry, uncertain PUT, session closure, quota, quarantine and Redis script/reconnect recovery.");
    console.log(`Cloud fixture peak RSS: ${process.resourceUsage().maxRSS} KiB (includes the HTTPS fixture).`);
  } finally {
    await stopServer();
    endpoint.closeAllConnections();
    endpoint.close();
    await cache.disconnectRedis();
    redisTunnel.close();
    await pool.end();
  }
}

main().catch(error => {
  reportFailure(error);
  process.exitCode = 1;
});
