const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const test = require("node:test");
const { loadFakePrinter, withTempDirectory, writeSyntheticPdf } = require("./fixtures");
const { isLocalDockerEndpoint, parsePublishedPort } = require("./run");

test("integration runner accepts Docker sockets and refuses remote Docker endpoints", () => {
  assert.equal(isLocalDockerEndpoint("unix:///var/run/docker.sock"), true);
  assert.equal(isLocalDockerEndpoint("npipe:////./pipe/dockerDesktopLinuxEngine"), true);
  assert.equal(isLocalDockerEndpoint("ssh://test-host"), false);
  assert.equal(isLocalDockerEndpoint("tcp://127.0.0.1:2375"), false);
});

test("integration runner requires separate loopback ports", () => {
  assert.equal(parsePublishedPort("127.0.0.1:49152"), 49152);
  for (const address of ["0.0.0.0:49152", "127.0.0.1:5432", "127.0.0.1:6379", "127.0.0.1:65536"]) {
    assert.throws(() => parsePublishedPort(address), /dedicated loopback port/);
  }
});

test("temporary workspace is removed when the test body fails", async () => {
  let directory;
  await assert.rejects(withTempDirectory(async temporary => {
    directory = temporary;
    throw new Error("fixture failed");
  }), /fixture failed/);
  await assert.rejects(fs.access(directory), { code: "ENOENT" });
});

test("printer service dispatches the synthetic PDF only to the fake driver", async () => {
  process.env.NODE_ENV = "test";
  const { name, calls, service } = loadFakePrinter();
  await withTempDirectory(async directory => {
    const pdf = await writeSyntheticPdf(directory);
    assert.deepEqual(await service.getAvailablePrinters(), [{ name, status: "DEFAULT" }]);
    await service.printPdf(pdf, name);
    assert.deepEqual(calls, [{ printer: name, silent: true, pages: 2 }]);
  });
  assert.throws(loadFakePrinter, /fresh test process/);
});
