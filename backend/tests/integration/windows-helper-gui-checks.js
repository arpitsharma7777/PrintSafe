const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { promisify } = require("node:util");
const { finished } = require("node:stream/promises");
const { io } = require("socket.io-client");

const endpoint = "/api/windows-print-helper";
const headers = authorization => ({ Authorization: authorization, "Content-Type": "application/json" });

async function preparePackage(base) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
  const repo = path.resolve(__dirname, "../../..");
  const installer = path.join(repo, "dist/windows-helper/PrintSafe-Helper-Setup.exe");
  const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const extract = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.IO.Compression",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "$assembly=[Reflection.Assembly]::LoadFile(" + quote(installer) + ")",
    "$zip=[IO.Compression.ZipArchive]::new($assembly.GetManifestResourceStream('PrintSafePayload'))",
    "try {[IO.Compression.ZipFileExtensions]::ExtractToDirectory($zip,(Get-Location).Path)} finally {$zip.Dispose()}",
  ].join("\n");
  await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(extract, "utf16le").toString("base64")], { windowsHide: true, timeout: 35000 })
    .catch(() => { throw Object.assign(new Error("Could not extract installer fixture"), { code: "GUI_PACKAGE_EXTRACT" }); });
  const worker = "backend/scripts/windows-helper/worker.js";
  const source = await fs.readFile(worker, "utf8");
  const expected = 'const origin = getOrigin("https://printsafe-37hd.onrender.com");';
  assert.equal(source.split(expected).length, 2);
  // Only this disposable copy is redirected. The release worker remains pinned to HTTPS.
  await fs.writeFile(worker, source.replace(expected, "const origin = " + JSON.stringify(base) + ";"));
  const csc = path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  await promisify(execFile)(csc, ["/nologo", "/codepage:65001", "/platform:x64", "/main:WindowsHelperGuiCheck",
    "/out:PrintSafe-Gui-Fixture.exe", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
    "/r:System.Security.dll", "/r:System.Web.Extensions.dll", "/r:System.Net.Http.dll",
    path.join(repo, "backend/scripts/windows-helper/Helper.cs"), path.join(__dirname, "windows-helper-gui.cs")],
  { windowsHide: true, timeout: 20000 }).catch(() => {
    throw Object.assign(new Error("Could not compile WinForms fixture"), { code: "GUI_FIXTURE_COMPILE" });
  });
  return worker;
}

async function waitForChild(child, input, timeout = 10000) {
  // Register before commands are sent so fast child exits cannot be missed.
  const exited = once(child, "exit", { signal: AbortSignal.timeout(timeout) });
  if (input !== undefined) child.stdin.end(input);
  const [code] = await exited;
  return code;
}

async function verifyPipe(worker, identity, env, mode) {
  const child = spawn(path.resolve("node.exe"), [worker], { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  const output = createInterface({ input: child.stdout });
  const online = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Bundled worker did not connect")), 12000);
    output.on("line", line => {
      if (JSON.parse(line).state === "connected") { clearTimeout(timer); resolve(); }
    });
  });
  try {
    child.stdin.write(JSON.stringify(identity) + "\n");
    await online;
    const exit = waitForChild(child);
    if (mode === "stop") child.stdin.write("stop\n");
    else child.stdin.end();
    assert.equal(await exit, 0);
    console.log("Bundled Node child exited 0 after " + (mode === "stop" ? "stop with parent pipe still open" : "parent EOF alone") + ".");
  } finally { child.stdin.destroy(); output.close(); }
}

async function verifyWindowsHelperGui({ base, shop, json, request }) {
  assert.equal(process.platform, "win32");
  const worker = await preparePackage(base);
  const env = { ...process.env, LOCALAPPDATA: process.cwd() };
  const pipeOwner = await shop("gui-pipe-fixture");
  const auth = pipeOwner.headers.Authorization;
  const { code } = await json(endpoint + "/pairing-code", 201, { method: "POST", headers: headers(auth), body: "{}" });
  const token = randomBytes(32).toString("hex");
  await request(endpoint + "/redeem", 200, { method: "POST", headers: headers("Bearer " + token), body: JSON.stringify({ code }) });
  for (const mode of ["stop", "eof"]) await verifyPipe(worker, { action: "run", token, slug: "gui-pipe-fixture" }, env, mode);
  await request(endpoint + "/pair", 204, { method: "DELETE", headers: headers(auth) });

  const AName = "gui-shop-a", BName = "gui-shop-b";
  const [accountA, accountB] = await Promise.all([shop(AName), shop(BName)]);
  const [A, B] = [accountA.headers.Authorization, accountB.headers.Authorization];
  const sockets = [A, B].map(authorization => io(base, { autoConnect: false, forceNew: true,
    reconnection: false, auth: { authorization } }));
  const updates = [0, 0];
  try {
    await Promise.all(sockets.map((socket, i) => {
      socket.on("helper:changed", () => updates[i]++);
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Website socket join timed out")), 5000);
        socket.once("shop:joined", () => { clearTimeout(timer); resolve(); });
      });
      socket.connect();
      return ready;
    }));
    const gui = spawn(path.resolve("PrintSafe-Gui-Fixture.exe"), [], { env, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    gui.stdout.on("data", chunk => { output += chunk; });
    gui.stderr.on("data", chunk => { errors += chunk; });
    const drained = Promise.all([finished(gui.stdout), finished(gui.stderr)]);
    // Pass only synthetic operator credentials via stdin.
    const exit = await waitForChild(gui, JSON.stringify({ base, A, B, AName, BName }) + "\n", 105000);
    await drained;
    console.log(output.trim());
    if (exit !== 0) {
      const reason = output.match(/^GUI check failed: (.*)$/m)?.[1] ??
        errors.match(/Unhandled Exception: ([\w.]+)/)?.[1] ?? "No managed diagnostic";
      console.log("GUI check failed: " + ("Exit " + exit + ": " + reason).replace(/[^\w .:()'-]/g, " ").slice(0, 140));
      throw Object.assign(new Error("WinForms pairing and disconnection check"), { code: "GUI_CHECK_FAILED" });
    }
    assert.deepEqual(updates, [9, 6], "only the appropriate website socket receives each transition");
    console.log("Website Socket.IO delivered 15 scoped changes across five GUI cycles.");
  } finally { sockets.forEach(socket => socket.disconnect()); }
}

module.exports = { verifyWindowsHelperGui };
