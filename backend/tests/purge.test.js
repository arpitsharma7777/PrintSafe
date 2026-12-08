const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { withTempDirectory, writeSyntheticPdf } = require("./integration/fixtures");
const pool = require("../src/config/db");
const repository = require("../src/modules/cleanup/purge.repository");
const storage = require("../src/modules/jobs/fileStorage");
const logger = require("../src/utils/logger");

const codeError = code => Object.assign(new Error("Synthetic failure"), { code });

function fixture(t) {
  const servicePath = require.resolve("../src/modules/cleanup/purge.service");
  const now = new Date("2030-01-01T00:00:00Z");
  const key = "printsafe-upload-" + randomUUID() + ".pdf";
  const artifact = { kind: "STAGED", key };
  const row = { state: "PENDING", next_attempt_at: now, attempt_count: 0, file_identity: null, lease_token: null };
  const settings = {
    stat: { identity: "owned" }, eligible: true, guard: true, failure: null, writes: 0, failSettlement: false,
    unlinks: 0, releases: 0, connectError: null,
  };
  const client = { release() {} };
  t.mock.method(pool, "connect", async () => {
    if (settings.connectError) throw settings.connectError;
    return client;
  });
  t.mock.method(repository, "transaction", async (_client, work) => work());
  t.mock.method(repository, "lockArtifact", async () => row);
  t.mock.method(repository, "isEligible", async () => settings.eligible);
  t.mock.method(repository, "claim", async (_client, _artifact, token, _now, expires, identity) => {
    Object.assign(row, { state: "RUNNING", lease_token: token, lease_expires_at: expires,
      next_attempt_at: null, file_identity: identity, attempt_count: row.attempt_count + 1 });
  });
  t.mock.method(repository, "settle", async (_client, _artifact, token, result) => {
    assert.equal(token, row.lease_token);
    if (settings.failSettlement) throw codeError("ECONNRESET");
    settings.writes += 1;
    Object.assign(row, { state: result.state, last_outcome: result.outcome,
      lease_expires_at: null, lease_token: null, next_attempt_at: result.nextAttempt,
      attempt_count: row.attempt_count - (result.refund ? 1 : 0) });
  });
  t.mock.method(storage, "inspectArtifact", async () => settings.stat);
  t.mock.method(storage, "acquireArtifactGuard", async () => settings.guard ? async () => { settings.releases += 1; } : null);
  t.mock.method(storage, "findUnstartedClaim", async () => null);
  const described = storage.describeArtifact(artifact);
  const unlink = fs.unlink;
  t.mock.method(fs, "unlink", async file => {
    if (file !== described.file) return unlink(file);
    settings.unlinks += 1;
    if (settings.failure) throw settings.failure;
    settings.stat = null;
  });
  for (const level of ["warn", "error"]) t.mock.method(logger, level, () => {});
  delete require.cache[servicePath];
  const { attemptPurge, BATCH_SIZE } = require(servicePath);
  t.after(() => { delete require.cache[servicePath]; });
  return {
    row, settings, BATCH_SIZE,
    clock: () => new Date(now),
    advance: (minutes) => now.setTime(now.getTime() + minutes * 60_000),
    attempt: () => attemptPurge(artifact, { now: () => new Date(now) }),
  };
}

test("removal and confirmed absence produce different idempotent outcomes", async t => {
  const { row, settings, attempt } = fixture(t);
  assert.equal((await attempt()).outcome, "REMOVED");
  assert.equal(await attempt(), undefined);
  assert.equal(settings.unlinks, 1);
  assert.equal(row.attempt_count, 1);
  row.state = "PENDING";
  row.next_attempt_at = new Date("2030-01-01");
  assert.equal((await attempt()).outcome, "ALREADY_ABSENT");
  assert.equal(settings.unlinks, 1);
});

test("temporary failure waits for its due time and then removes the same artifact", async t => {
  const run = fixture(t);
  run.settings.failure = codeError("EBUSY");
  assert.equal((await run.attempt()).outcome, "TEMPORARY_FAILURE");
  assert.equal(await run.attempt(), undefined);
  run.advance(1);
  run.settings.failure = null;
  assert.equal((await run.attempt()).outcome, "REMOVED");
  assert.equal(run.row.attempt_count, 2);
});

test("retry schedule stops after six actual unlink attempts", async t => {
  const run = fixture(t);
  run.settings.failure = codeError("EPERM");
  for (const delay of [1, 5, 15, 60, 240]) {
    const next = (await run.attempt()).nextAttempt;
    assert.equal(next.getTime() - run.clock().getTime(), delay * 60_000);
    run.advance(delay);
  }
  assert.equal((await run.attempt()).outcome, "PERSISTENT_FAILURE");
  run.advance(500);
  assert.equal(await run.attempt(), undefined);
  assert.equal(run.settings.unlinks, 6);
  assert.equal(run.row.attempt_count, 6);
  assert.equal(run.BATCH_SIZE, 20);
});

test("live references, an existing filesystem guard, and database outages spend no attempts", async t => {
  const run = fixture(t);
  run.settings.eligible = false;
  assert.equal((await run.attempt()).code, "LIVE_REFERENCE");
  run.advance(5);
  run.settings.eligible = true;
  run.settings.guard = false;
  assert.equal((await run.attempt()).code, "FILESYSTEM_GUARD_EXISTS");
  run.advance(5);
  run.settings.connectError = codeError("ECONNREFUSED");
  await assert.rejects(run.attempt(), { code: "ECONNREFUSED" });
  assert.equal(run.row.attempt_count, 0);
  assert.equal(run.settings.unlinks, 0);
});

test("an interrupted final attempt can confirm absence without a seventh unlink", async t => {
  const run = fixture(t);
  run.row.attempt_count = 5;
  run.settings.failSettlement = true;
  await assert.rejects(run.attempt(), { code: "ECONNRESET" });
  assert.equal(run.row.state, "RUNNING");
  assert.equal(run.settings.releases, 1);
  run.advance(2);
  run.settings.failSettlement = false;
  assert.equal((await run.attempt()).outcome, "ALREADY_ABSENT");
  assert.equal(run.row.attempt_count, 6);
  assert.equal(run.settings.unlinks, 1);
});

test("expired final claims and changed file identity preserve remaining files", async t => {
  const run = fixture(t);
  run.row.attempt_count = 6;
  run.row.state = "RUNNING";
  run.row.lease_token = randomUUID();
  run.row.lease_expires_at = run.clock();
  run.row.file_identity = "owned";
  assert.equal((await run.attempt()).code, "LEASE_EXHAUSTED");
  run.row.state = "PENDING";
  run.row.next_attempt_at = run.clock();
  run.row.attempt_count = 1;
  run.settings.stat.identity = "different";
  assert.equal((await run.attempt()).code, "IDENTITY_CHANGED");
  assert.equal(run.settings.unlinks, 0);
});

test("managed storage rejects redirected roots and session junctions without touching their targets", async () => {
  await withTempDirectory(async directory => {
    const backend = path.join(directory, "backend");
    const modulePath = path.join(backend, "src", "modules", "jobs", "fileStorage.js");
    await fs.mkdir(path.dirname(modulePath), { recursive: true });
    await fs.copyFile(require.resolve("../src/modules/jobs/fileStorage"), modulePath);
    const managed = require(modulePath);
    delete require.cache[modulePath];
    const external = path.join(directory, "unrelated");
    await fs.mkdir(external);
    const sentinel = path.join(external, "sentinel.pdf");
    await fs.writeFile(sentinel, "Synthetic sentinel");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(external, managed.UPLOADS_ROOT, linkType);
    await assert.rejects(managed.newUploadStagingPath(), { code: "UNSAFE_STORAGE" });
    await fs.unlink(managed.UPLOADS_ROOT);
    const sessionId = randomUUID();
    await managed.newUploadStagingPath();
    const redirected = managed.getSessionDir(sessionId);
    await fs.symlink(external, redirected, linkType);
    try {
      const key = "sessions/" + sessionId + "/" + Date.now() + "-" + randomUUID() + "-fixture.pdf";
      await assert.rejects(managed.inspectArtifact(managed.describeArtifact({ kind: "SOURCE", sessionId, key })),
        { code: "UNSAFE_STORAGE" });
      assert.equal(await fs.readFile(sentinel, "utf8"), "Synthetic sentinel");
    } finally {
      await fs.unlink(redirected);
    }
  });
});

test("a filesystem guard is exclusive and releases its exact file on Windows and POSIX", async () => {
  await withTempDirectory(async directory => {
    const modulePath = path.join(directory, "backend", "src", "modules", "jobs", "fileStorage.js");
    await fs.mkdir(path.dirname(modulePath), { recursive: true });
    await fs.copyFile(require.resolve("../src/modules/jobs/fileStorage"), modulePath);
    const managed = require(modulePath);
    delete require.cache[modulePath];
    const stagingPath = await managed.newUploadStagingPath();
    const artifact = managed.describeArtifact({ kind: "STAGED", key: path.basename(stagingPath) });
    const release = await managed.acquireArtifactGuard(artifact);
    try {
      assert.equal(await managed.acquireArtifactGuard(artifact), null);
    } finally {
      await release();
    }
    const releaseAgain = await managed.acquireArtifactGuard(artifact);
    assert.equal(typeof releaseAgain, "function");
    await releaseAgain();
  });
});

test("Windows exclusive sharing failure leaves the PDF until the handle is released",
  { skip: process.platform !== "win32", timeout: 10000 }, async () => {
    await withTempDirectory(async directory => {
      const pdf = await writeSyntheticPdf(directory);
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
        "$ErrorActionPreference='Stop'",
        "$fixtureHandle=[IO.File]::Open($env:PRINTSAFE_EXCLUSIVE_FIXTURE,'Open','ReadWrite','None')",
        "try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $fixtureHandle.Dispose() }",
      ].join("\n")], {
        env: { ...process.env, PRINTSAFE_EXCLUSIVE_FIXTURE: pdf }, windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const closed = once(child, "close");
      const lines = createInterface({ input: child.stdout });
      try {
        const first = await Promise.race([once(lines, "line"), closed]);
        assert.equal(first[0], "locked");
        await assert.rejects(fs.unlink(pdf), error => ["EBUSY", "EPERM", "EACCES"].includes(error.code));
        assert.equal((await fs.stat(pdf)).isFile(), true);
      } finally {
        child.stdin.end("\n");
        lines.close();
        assert.equal((await closed)[0], 0);
      }
      await fs.unlink(pdf);
      await assert.rejects(fs.access(pdf), { code: "ENOENT" });
    });
  });
