const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument } = require("pdf-lib");
const { submit, getOrigin, run, revokeUntilConfirmed } = require("../scripts/windowsPrintHelper");
const { maxPdfBytes } = require("../src/modules/printer/windowsHelperProtocol");

const printer = "Synthetic Printer";
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "printsafe-helper-test-"));
  const sentinel = path.join(root, "unrelated.txt");
  await fs.writeFile(sentinel, "preserve");
  t.after(async () => {
    try {
      assert.deepEqual(await fs.readdir(root), ["unrelated.txt"]);
      assert.equal(await fs.readFile(sentinel, "utf8"), "preserve");
    } finally {
      await fs.unlink(sentinel);
      await fs.rmdir(root);
    }
  });
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  const bytes = Buffer.from(await doc.save());
  const response = (body = bytes) => new Response(body, { headers: { "Content-Type": "application/pdf" } });
  const instructions = { printer, copies: 2, pageRange: "1-2" };
  const options = { root, printers: [printer], maySubmit: () => true, printPdf: () => assert.fail("Unexpected printer call") };
  return { bytes, response, instructions, options };
}

test("submits a private synthetic PDF with explicit printer, pages and copies, then removes only owned data", async t => {
  const { bytes, response, instructions, options } = await fixture(t);
  let calls = 0;
  options.printPdf = async (file, name, settings) => {
    calls++;
    assert.equal(name, printer);
    assert.deepEqual(settings, { pages: "1-2", copies: 2 });
    assert.deepEqual(await fs.readFile(file), bytes);
  };
  assert.equal(await submit(response(), instructions, options), "ACCEPTED");
  assert.equal(calls, 1);
});

test("an adapter error preserves uncertainty and removes the owned PDF after the call settles", async t => {
  const { response, instructions, options } = await fixture(t);
  let calls = 0;
  options.printPdf = () => {
    calls++;
    throw new Error("Synthetic adapter failure after possible submission");
  };
  assert.equal(await submit(response(), instructions, options), "REVIEW");
  assert.equal(calls, 1);
});

test("invalid settings, invalid or oversized PDF, and expired authorization never call a printer", async t => {
  const { response, instructions, options } = await fixture(t);
  for (const changes of [{ printer: "Different Printer" }, { copies: 21 }, { pageRange: "3" }, { pageRange: "foo" }]) {
    assert.equal(await submit(response(), { ...instructions, ...changes }, options), "NOT_SUBMITTED");
  }
  assert.equal(await submit(response(Buffer.from("not a PDF")), instructions, options), "NOT_SUBMITTED");
  assert.equal(await submit(response(Buffer.alloc(maxPdfBytes + 1)), instructions, options), "NOT_SUBMITTED");
  let checks = 0;
  assert.equal(await submit(response(), instructions, { ...options, maySubmit: () => ++checks < 3 }), "NOT_SUBMITTED");
  assert.equal(checks, 3);
});

test("only a verified HTTPS origin is accepted", () => {
  assert.equal(getOrigin("https://fixture.invalid/"), "https://fixture.invalid");
  for (const url of ["http://fixture.invalid", "https://user@fixture.invalid", "https://fixture.invalid/?x=1"]) {
    assert.throws(() => getOrigin(url), /exact HTTPS origin/);
  }
});

test("polling recovers from a network failure using the same device credential and stops on revocation", async t => {
  const token = "ab".repeat(32);
  const stop = new AbortController();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://fixture.invalid/api/windows-print-helper/poll");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(options.redirect, "error");
    if (++calls === 1) throw new TypeError("synthetic network failure");
    return calls === 2 ? new Response(null, { status: 204 })
      : new Response(null, { status: 401, headers: { "X-PrintSafe-Pairing": "revoked" } });
  });
  const states = [];
  await run({ origin: "https://fixture.invalid", shopSlug: "synthetic-shop", token, stop: stop.signal,
    getAvailablePrinters: async () => [{ name: "Synthetic printer" }],
    printPdf: () => assert.fail("No printer submission expected"),
    waitForPoll: async () => {},
    report: (state, _message, printers) => states.push([state, printers]),
  });
  assert.deepEqual(states, [["offline", []], ["reconnecting", []], ["connected", ["Synthetic printer"]], ["revoked", []]]);
  assert.equal(calls, 3);
});

test("a lost revocation response stays pending and retries until the server confirms", async () => {
  const stop = new AbortController();
  let calls = 0, pending = 0;
  assert.equal(await revokeUntilConfirmed({
    stop: stop.signal,
    request: async () => {
      if (++calls === 1) throw new Error("offline");
      return new Response(null, { status: calls === 2 ? 401 : 204 });
    },
    report: () => pending++,
    wait: async () => {},
  }), true);
  assert.equal(pending, 2);
  assert.equal(calls, 3);

  assert.equal(await revokeUntilConfirmed({
    stop: stop.signal, request: async () => new Response(null, { status: 503 }),
    report: () => stop.abort(), wait: async () => {},
  }), false);
});

test("revocation or shutdown after PDF download prevents a spooler call and removes temporary bytes", async t => {
  const { response, instructions, options } = await fixture(t);
  assert.equal(await submit(response(), instructions, { ...options, authorizeSubmission: async () => false }), "NOT_SUBMITTED");
  let active = true;
  assert.equal(await submit(response(), instructions, {
    ...options, maySubmit: () => active, authorizeSubmission: async () => { active = false; return true; },
  }), "NOT_SUBMITTED");
});

test("disconnect lets an already-started adapter call settle and cleans its PDF without replaying", async t => {
  const { response, instructions, options } = await fixture(t);
  const stop = new AbortController();
  let started, finish, calls = 0;
  const entered = new Promise(resolve => { started = resolve; });
  const printing = new Promise(resolve => { finish = resolve; });
  const pending = submit(response(), instructions, {
    ...options, maySubmit: () => !stop.signal.aborted, authorizeSubmission: async () => true,
    printPdf: async file => { calls++; started(file); await printing; },
  });
  try {
    const file = await Promise.race([entered, pending.then(() => assert.fail("Adapter did not start"))]);
    stop.abort();
    await fs.access(file);
  } finally { finish(); }
  assert.equal(await pending, "ACCEPTED");
  assert.equal(calls, 1);
});
