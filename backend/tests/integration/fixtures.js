const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument } = require("pdf-lib");

function onceAsync(action) {
  let result;
  return () => result ??= Promise.resolve().then(action);
}

async function identifyTempDirectory(directory) {
  const tempRoot = await fs.realpath(os.tmpdir());
  assert.ok(path.dirname(directory) === tempRoot && /^printsafe-test-[A-Za-z0-9]{6}$/.test(path.basename(directory)),
    "Expected a PrintSafe directory directly inside OS temporary storage");
  assert.equal(await fs.realpath(directory), directory, "Refusing to use a redirected test directory");
  const stat = await fs.lstat(directory, { bigint: true });
  assert.ok(stat.isDirectory());
  return { device: String(stat.dev), inode: String(stat.ino) };
}

function removeTempDirectory(directory, identity) {
  return onceAsync(async () => {
    assert.deepEqual(await identifyTempDirectory(directory), identity, "Test directory ownership changed");
    await fs.rm(directory, { recursive: true, force: true });
  });
}

async function createTempDirectory() {
  const tempRoot = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(tempRoot, "printsafe-test-"));
  const identity = await identifyTempDirectory(directory);
  return { directory, identity, cleanup: removeTempDirectory(directory, identity) };
}

async function withTempDirectory(run) {
  const workspace = await createTempDirectory();
  try {
    return await run(workspace.directory);
  } finally {
    await workspace.cleanup();
  }
}

async function writeSyntheticPdf(directory) {
  const document = await PDFDocument.create();
  document.addPage().drawText("PrintSafe test page 1");
  document.addPage().drawText("PrintSafe test page 2");
  const file = path.join(directory, "synthetic.pdf");
  await fs.writeFile(file, await document.save(), { flag: "wx" });
  return file;
}

function loadFakePrinter() {
  const driverPath = require.resolve("pdf-to-printer");
  const servicePath = require.resolve("../../src/modules/printer/printer.service");
  assert.ok(!require.cache[driverPath] && !require.cache[servicePath],
    "Start a fresh test process before loading any printer modules");

  const name = "PrintSafe test printer";
  const calls = [];
  require.cache[driverPath] = {
    id: driverPath,
    filename: driverPath,
    loaded: true,
    exports: {
      async getPrinters() {
        return [{ name, isDefault: true }];
      },
      async print(file, options) {
        const document = await PDFDocument.load(await fs.readFile(file));
        calls.push({ printer: options.printer, silent: options.silent, pages: document.getPageCount() });
      },
    },
  };

  return { name, calls, service: require(servicePath) };
}

module.exports = {
  onceAsync, createTempDirectory, identifyTempDirectory, removeTempDirectory,
  withTempDirectory, writeSyntheticPdf, loadFakePrinter,
};
