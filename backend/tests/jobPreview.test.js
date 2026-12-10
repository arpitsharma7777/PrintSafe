const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const test = require("node:test");
const { loadFakePrinter, withTempDirectory, writeSyntheticPdf } = require("./integration/fixtures");

loadFakePrinter();
const service = require("../src/modules/jobs/jobs.service");
let preview;
service.getJobPreviewPath = async () => preview;
const { getJobPreviewController } = require("../src/modules/jobs/jobs.controller");

async function withPreview(t, run, options = {}) {
  await withTempDirectory(async directory => {
    const filePath = await writeSyntheticPdf(directory);
    const bytes = await fs.promises.readFile(filePath);
    preview = { job: { original_filename: options.filename || "fixture.pdf" }, filePath };
    const open = fs.promises.open;
    let handle;
    let complete;
    const completed = new Promise(resolve => { complete = resolve; });
    t.mock.method(fs.promises, "open", async (name, ...args) => {
      const opened = await open(name, ...args);
      if (name !== filePath) return opened;
      handle = opened;
      await options.onOpen?.(opened);
      return opened;
    });
    const server = http.createServer((req, res) => {
      req.params = { jobId: randomUUID() };
      options.onResponse?.(res);
      getJobPreviewController(req, res, error => {
        res.statusCode = error.statusCode || 500;
        res.end();
      }).then(() => complete(), complete);
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const url = "http://127.0.0.1:" + server.address().port;
      await run({ url, bytes });
      assert.equal(await completed, undefined);
      assert.equal(handle?.fd, -1, "Preview file descriptor is still open");
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      if (handle?.fd >= 0) await handle.close();
      t.mock.restoreAll();
    }
  });
}

test("preview sends an inline Unicode filename and closes the file after streaming the PDF", { timeout: 6000 }, async t => {
  await withPreview(t, async ({ url, bytes }) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("content-disposition"),
      "inline; filename=\"__.pdf\"; filename*=UTF-8''%E6%96%87%E6%9B%B8.pdf");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }, { filename: "文書.pdf" });
});

test("preview closes the file if response header preparation fails", { timeout: 6000 }, async t => {
  await withPreview(t, async ({ url }) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    assert.equal(response.status, 500);
    await response.arrayBuffer();
  }, {
    onResponse(res) {
      const setHeader = res.setHeader;
      res.setHeader = function (name, value) {
        if (name === "Content-Disposition") throw new Error("Synthetic header failure");
        return setHeader.call(this, name, value);
      };
    },
  });
});

test("preview closes the file when the source stream fails", { timeout: 6000 }, async t => {
  await withPreview(t, async ({ url }) => {
    await assert.rejects(fetch(url, { signal: AbortSignal.timeout(4000) }), error =>
      error.cause?.code === "UND_ERR_SOCKET" || error.cause?.code === "ECONNRESET");
  }, {
    onOpen(handle) {
      handle.createReadStream = () => new Readable({
        read() { this.destroy(new Error("Synthetic PDF read failure")); },
      });
    },
  });
});

test("preview closes the file when the client disconnects during open", { timeout: 6000 }, async t => {
  let reportOpen;
  let releaseOpen;
  let reportClose;
  const opened = new Promise(resolve => { reportOpen = resolve; });
  const hold = new Promise(resolve => { releaseOpen = resolve; });
  const closed = new Promise(resolve => { reportClose = resolve; });
  await withPreview(t, async ({ url }) => {
    const request = http.get(url);
    request.on("error", () => {});
    try {
      await opened;
      request.destroy();
      await closed;
    } finally {
      releaseOpen();
      request.destroy();
    }
  }, {
    onOpen() { reportOpen(); return hold; },
    onResponse(res) { res.once("close", reportClose); },
  });
});

test("preview closes the file when the client disconnects mid-stream", { timeout: 6000 }, async t => {
  await withPreview(t, async ({ url }) => {
    const controller = new AbortController();
    const response = await fetch(url, { signal: controller.signal });
    const reader = response.body.getReader();
    try {
      assert.equal((await reader.read()).done, false);
      controller.abort();
    } finally {
      controller.abort();
    }
  }, {
    onOpen(handle) {
      handle.createReadStream = () => new Readable({
        read() {
          if (this.started) return;
          this.started = true;
          this.push(Buffer.from("%PDF-"));
        },
      });
    },
  });
});
