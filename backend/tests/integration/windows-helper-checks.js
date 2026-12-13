const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const { digest } = require("../../src/modules/printer/windowsHelperProtocol");
const { submit } = require("../../scripts/windowsPrintHelper");

async function verifyWindowsHelper({ request, json, shop, session, post, pool, pdf, lookup }) {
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
  const generate = () => json(helper + "/pairing-code", 201, options("POST", owner.headers, {}));
  const redeem = (code, expected) => op(helper + "/redeem", expected, "POST", { code }, { Authorization: "Bearer " + token });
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

  const toRevoke = await generate();
  await op(helper + "/pair", 204, "DELETE");
  await poll(401);
  await redeem(toRevoke.code, 400);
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
  console.log("Windows helper passed: authenticated generation, expiry, atomic single-use redemption, rate limiting, shop isolation, renew/revoke, fake color print, duplicate protection, unknown outcomes and cleanup.");
}

module.exports = { verifyWindowsHelper };
