const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

async function setup(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "printsafe-trim-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (name, data) => {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  };
  const script = "scripts/trimRenderBuild.js";
  const config = "backend/src/config/production.js";
  await write(script, await fs.readFile(path.join(__dirname, "trimRenderBuild.js")));
  await write(config, await fs.readFile(path.join(__dirname, "..", config)));
  const dependencies = "frontend/node_modules/build-only/index.js";
  const binary = "backend/node_modules/pdf-to-printer/dist/SumatraPDF-3.4.6-32.exe";
  const retained = {
    "frontend/dist/index.html": '<script type="module" src="/assets/entry.js"></script>',
    "frontend/dist/assets/entry.js": "entry fixture",
    "frontend/dist/assets/pdf.worker.fixture.mjs": "worker fixture",
    "frontend/dist/wasm/jbig2.wasm": "JBIG2 fixture",
    "frontend/dist/wasm/openjpeg.wasm": "OpenJPEG fixture",
    "backend/node_modules/pdf-to-printer/dist/index.js": "adapter fixture",
    "backend/node_modules/express/index.js": "runtime fixture",
  };
  for (const [name, data] of Object.entries({ ...retained, [dependencies]: "build dependency", [binary]: "binary fixture" })) {
    await write(name, data);
  }
  const run = (mode, settings = {}) => spawnSync(process.execPath, [path.join(root, script)], {
    cwd: root, env: { RENDER: "true", NODE_ENV: "production", ...(mode && { PRINT_EXECUTION_MODE: mode }), ...settings },
    encoding: "utf8", timeout: 5000,
  });
  const untouched = async () => {
    await fs.access(path.join(root, binary));
    await fs.access(path.join(root, dependencies));
  };
  return { root, run, write, untouched, retained, binary };
}

for (const mode of ["disabled", "browser"]) {
  test(`Linux Render ${mode} trims only build dependencies and the Windows binary`, { skip: process.platform !== "linux" }, async t => {
    const fixture = await setup(t);
    const result = fixture.run(mode);
    assert.equal(result.status, 0, result.stderr);
    await assert.rejects(fs.access(path.join(fixture.root, fixture.binary)), { code: "ENOENT" });
    await assert.rejects(fs.access(path.join(fixture.root, "frontend/node_modules")), { code: "ENOENT" });
    for (const [name, value] of Object.entries(fixture.retained)) {
      assert.equal(await fs.readFile(path.join(fixture.root, name), "utf8"), value);
    }
  });
}

test("native, unknown, missing and non-Render production settings leave the fixture intact", async t => {
  const fixture = await setup(t);
  for (const [mode, settings] of [["windows-local"], ["unsupported"], [undefined], ["browser", { RENDER: "false" }],
    ["browser", { NODE_ENV: "development" }]]) {
    const result = fixture.run(mode, settings);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Expected a Linux Render production build/);
    await fixture.untouched();
  }
});

test("browser mode fails before cleanup if a production source map is present", { skip: process.platform !== "linux" }, async t => {
  const fixture = await setup(t);
  await fixture.write("frontend/dist/assets/entry.js.map", "map fixture");
  const result = fixture.run("browser");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Unexpected frontend production source map/);
  await fixture.untouched();
});
