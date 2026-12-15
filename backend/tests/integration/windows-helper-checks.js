const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const { io } = require("socket.io-client");
const { digest } = require("../../src/modules/printer/windowsHelperProtocol");
const { submit } = require("../../scripts/windowsPrintHelper");

async function verifyWindowsHelper({ request, json, shop, session, post, pool, pdf, lookup, base }) {
  const shopSlug = "windows-printer-owner";
  const owner = await shop(shopSlug);
  const other = await shop("other-shop");
  const token = randomBytes(32).toString("hex");
  const helper = "/api/windows-print-helper";
  const printer = "Synthetic Windows Printer";
  const sessionId = await session(owner.id);
  const { job } = await post(sessionId, 201);
  const route = "/api/jobs/" + job.id;
  const options = (method, headers, value) => ({
    method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(value),
  });
  const op = (path, expected, method, value, headers = owner.headers) =>
    request(path, expected, options(method, headers, value));
  const poll = (expected, bearer = token, slug = shopSlug, printers = [printer]) =>
    op(helper + "/poll", expected, "POST", { shopSlug: slug, printers }, { Authorization: "Bearer " + bearer });
  const queue = (expected, changes, headers) => op(route + "/windows-print", expected, "POST",
    { printerName: printer, pageRange: "1,1", copies: 2, ...changes }, headers);
  await poll(401);
  const generate = (headers = owner.headers) => json(helper + "/pairing-code", 201, options("POST", headers, {}));
  const redeem = (code, expected, credential = token) =>
    op(helper + "/redeem", expected, "POST", { code }, { Authorization: "Bearer " + credential });
  const device = (path, expected, body, credential = token) =>
    op(helper + path, expected, "POST", body, { Authorization: "Bearer " + credential });
  await op(helper + "/pairing-code", 401, "POST", {}, {});
  const superseded = await generate();
  const expiredCode = await generate();
  await redeem(superseded.code, 400);
  await pool.query("UPDATE windows_print_pairing_codes SET expires_at = clock_timestamp() - interval '1 second'");
  await redeem(expiredCode.code, 400);
  const ticket = await generate();
  assert.equal(ticket.validForSeconds, 300);
  assert.equal((await pool.query("SELECT code_digest FROM windows_print_pairing_codes")).rows[0].code_digest,
    createHash("sha256").update(ticket.code).digest("hex"));
  const competing = () => redeem(ticket.code, 200).then(r => r.json()).catch(error => {
    if (error.code === "HTTP_STATUS" && error.status === 400) return null;
    throw error;
  });
  const redeemed = (await Promise.all([competing(), competing()])).filter(Boolean);
  assert.equal(redeemed.length, 1);
  assert.equal(redeemed[0].data.slug, shopSlug);
  await redeem(ticket.code, 400);
  await poll(401, ticket.code);
  await poll(401, token, "other-shop");
  await queue(409);
  await pool.query("UPDATE windows_print_helpers SET expires_at=clock_timestamp()+interval '1 day' WHERE pairing_digest=$1", [digest(token)]);
  await poll(204);
  const { rows: [renewed] } = await pool.query("SELECT expires_at > clock_timestamp()+interval '29 days' AS ok FROM windows_print_helpers WHERE pairing_digest=$1", [digest(token)]);
  assert.equal(renewed.ok, true);
  assert.deepEqual(await json(helper, 200, { headers: owner.headers }), { paired: true, online: true, printers: [printer] });
  assert.deepEqual(await json(helper, 200, { headers: other.headers }), { paired: false, online: false, printers: [] });
  await queue(403, {}, other.headers);
  await queue(400, { copies: 0 });
  await queue(400, { pageRange: "2" });
  await queue(409, { printerName: "A printer not listed by the helper" });
  await op(route + "/browser-print", 409, "POST", {});
  await queue(400, { color: "invalid" });
  await queue(202, { color: "monochrome" });
  await queue(409);
  await poll(204, token, shopSlug, []);
  // Two polls can race after a dropped response. Exactly one gets dispatch instructions and bytes.
  const dispatch = async () => {
    try { return await poll(200); }
    catch (error) {
      if (error.code === "HTTP_STATUS" && error.status === 204) return null;
      throw error;
    }
  };
  const responses = (await Promise.all([dispatch(), dispatch()])).filter(Boolean);
  assert.equal(responses.length, 1);
  const [response] = responses;
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const instruction = JSON.parse(Buffer.from(response.headers.get("x-printsafe-dispatch"), "base64url"));
  assert.equal(instruction.pageRange, "1");
  let submissions = 0;
  let temporaryFile;
  const result = await submit(response, instruction, {
    root: process.cwd(), printers: [printer], maySubmit: () => true,
    authorizeSubmission: async () => (await device("/attempts/" + instruction.id, 204,
      { shopSlug, state: "AUTHORIZE" })).ok,
    printPdf: async (file, name, settings) => {
      submissions++;
      temporaryFile = file;
      assert.deepEqual(await fs.readFile(file), pdf);
      assert.equal(name, printer);
      assert.deepEqual(settings, { copies: 2, pages: "1", monochrome: true });
    },
  });
  assert.equal(result, "ACCEPTED");
  assert.equal(submissions, 1);
  await assert.rejects(fs.access(temporaryFile), { code: "ENOENT" });
  const outcome = value => ({ outcome: "OPERATOR_CONFIRMED_" + value });
  const resultUrl = route + "/browser-print/" + instruction.id;
  await op(resultUrl, 409, "PATCH", outcome("CANCELLED"));
  const report = op(helper + "/attempts/" + instruction.id, 204, "POST", { shopSlug, state: result },
    { Authorization: "Bearer " + token });
  await report;
  const state = () => pool.query("SELECT status FROM jobs WHERE id=$1", [job.id]).then(({ rows }) => rows[0].status);
  assert.equal(await state(), "PENDING");
  await poll(204);
  await op(resultUrl, 200, "PATCH", outcome("PRINTED"));
  assert.equal(await state(), "PRINTED");
  assert.equal((await lookup(sessionId)).state, "PURGE");

  const expired = await session(owner.id);
  const { job: expiredJob } = await post(expired, 201);
  await op("/api/jobs/" + expiredJob.id + "/windows-print", 202, "POST",
    { printerName: printer, pageRange: "all", copies: 1 });
  await pool.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expired]);
  await poll(204);
  await pool.query("UPDATE browser_print_attempts SET started_at=clock_timestamp()-interval '46 seconds' WHERE job_id=$1", [expiredJob.id]);
  const expiredRoute = "/api/jobs/" + expiredJob.id + "/browser-print";
  const { attempt: expiredAttempt } = await json(expiredRoute, 200, { headers: owner.headers });
  assert.equal(expiredAttempt.helper_state, "QUEUED");
  assert.equal(expiredAttempt.queue_expired, true);
  await op(expiredRoute + "/" + expiredAttempt.id, 200, "PATCH", outcome("CANCELLED"));

  const uncertainSession = await session(owner.id);
  const { job: uncertainJob } = await post(uncertainSession, 201);
  const uncertainRoute = "/api/jobs/" + uncertainJob.id;
  const allPages = { printerName: printer, pageRange: "all", copies: 1 };
  await op(uncertainRoute + "/windows-print", 202, "POST", allPages);
  const lost = await poll(200);
  const lostAttempt = JSON.parse(Buffer.from(lost.headers.get("x-printsafe-dispatch"), "base64url"));
  await lost.arrayBuffer();
  await pool.query("UPDATE browser_print_attempts SET helper_claimed_at=clock_timestamp()-interval '3 minutes' WHERE id=$1", [lostAttempt.id]);
  await poll(204);
  await op(uncertainRoute + "/windows-print", 409, "POST", allPages);
  await op(uncertainRoute + "/browser-print/" + lostAttempt.id, 409, "PATCH", outcome("CANCELLED"));
  assert.equal((await json(uncertainRoute + "/browser-print", 200, { headers: owner.headers })).attempt.claim_stale, true);

  const sockets = [owner, other, null].map(account => io(base, {
    autoConnect: false, reconnection: false, forceNew: true,
    auth: account ? { authorization: account.headers.Authorization } : {},
  }));
  const waitFor = (socket, event) => new Promise((resolve, reject) => {
    const received = (...args) => { clearTimeout(timer); resolve(args); };
    const timer = setTimeout(() => {
      socket.off(event, received); reject(new Error("Missing fixture socket event " + event));
    }, 5000);
    socket.once(event, received);
  });
  const events = [0, 0, 0];
  let toRevoke;
  try {
    const subscribed = sockets.map((socket, i) => {
      socket.on("helper:changed", () => events[i]++);
      const ready = waitFor(socket, i === 2 ? "connect" : "shop:joined");
      socket.connect();
      return ready;
    });
    await Promise.all(subscribed);
    toRevoke = await generate();
    const ownerRevoke = waitFor(sockets[0], "helper:changed");
    await op(helper + "/pair", 204, "DELETE");
    await ownerRevoke;
    assert.deepEqual(events, [1, 0, 0]);
    await poll(401);
    await device("/attempts/" + lostAttempt.id, 401, { shopSlug, state: "AUTHORIZE" });
    await device("/attempts/" + lostAttempt.id, 401, { shopSlug, state: "ACCEPTED" });
    assert.equal((await pool.query("SELECT helper_state FROM browser_print_attempts WHERE id=$1", [lostAttempt.id])).rows[0].helper_state, "DISPATCHING");
    await redeem(toRevoke.code, 400);

    const next = randomBytes(32).toString("hex");
    const otherCode = await generate(other.headers);
    const otherPair = waitFor(sockets[1], "helper:changed");
    await redeem(otherCode.code, 200, next);
    await otherPair;
    const { data: recovered } = await (await device("/identity", 200, {}, next)).json();
    assert.equal(recovered.slug, "other-shop");
    await poll(401, next, shopSlug);
    const otherOnline = waitFor(sockets[1], "helper:changed");
    await poll(204, next, "other-shop");
    await otherOnline;
    await poll(204, next, "other-shop"); // An ordinary heartbeat avoids a redundant notification.
    assert.equal((await json(helper, 200, { headers: owner.headers })).online, false);
    await poll(401);
    const otherRevoke = waitFor(sockets[1], "helper:changed");
    await device("/disconnect", 204, { shopSlug: "other-shop" }, next);
    await otherRevoke;
    await device("/disconnect", 204, { shopSlug: "other-shop" }, next);
    assert.deepEqual(events, [1, 3, 0]);
    await poll(401, next, "other-shop");
    assert.equal((await json(helper, 200, { headers: other.headers })).paired, false);

    const final = randomBytes(32).toString("hex");
    const back = await generate();
    await redeem(back.code, 200, final);
    await poll(204, final);
    await poll(401, final, "other-shop");
    await op(uncertainRoute + "/windows-print", 409, "POST", allPages);
    await pool.query("UPDATE windows_print_helpers SET expires_at=clock_timestamp()-interval '1 second' WHERE pairing_digest=$1", [digest(final)]);
    assert.equal((await poll(401, final)).headers.get("x-printsafe-pairing"), "expired");

    // If a redemption response is lost, disconnect with the protected ticket and
    // credential. The ticket can never create a replacement device afterward.
    const pending = await generate();
    const pendingToken = randomBytes(32).toString("hex");
    await redeem(pending.code, 200, pendingToken);
    await device("/disconnect", 204, { pairingCode: pending.code }, pendingToken);
    await device("/identity", 401, {}, pendingToken);
    await redeem(pending.code, 400, pendingToken);
    const unused = await generate();
    await device("/disconnect", 204, { pairingCode: unused.code }, pendingToken);
    await redeem(unused.code, 400, pendingToken);
  } finally {
    sockets.forEach(socket => socket.disconnect());
  }
  let limited = false;
  for (let i = 0; i < 30; i++) {
    try { await redeem(toRevoke.code, 400); }
    catch (error) {
      if (error.code !== "HTTP_STATUS" || error.status !== 429) throw error;
      limited = true;
      break;
    }
  }
  assert.equal(limited, true);
  console.log("Windows helper passed: code expiry and rate limiting, authenticated socket isolation, website/helper revocation, A–B–A switching, lost redemption recovery, fake printing and uncertain attempt protection.");
}

module.exports = { verifyWindowsHelper };
