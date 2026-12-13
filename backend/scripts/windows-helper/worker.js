const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const readline = require("node:readline");
const { run, getOrigin } = require("../windowsPrintHelper");
const { isKey, supportedPrinter } = require("../../src/modules/printer/windowsHelperProtocol");

const origin = getOrigin("https://printsafe-37hd.onrender.com");
const sumatra = path.resolve(__dirname, "../../SumatraPDF.exe");
const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const send = (state, message, extra = {}) => process.stdout.write(JSON.stringify({ state, message, ...extra }) + "\n");

async function discover() {
  const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "$names=@(Get-CimInstance Win32_Printer -Property Name -ErrorAction Stop | ForEach-Object {$_.Name}); " +
    "ConvertTo-Json -InputObject $names -Compress";
  const { stdout } = await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, timeout: 8000,
  });
  return JSON.parse(stdout.trim()).map(name => ({ name }));
}

async function sendRequest(route, token, body) {
  return fetch(origin + "/api/windows-print-helper" + route, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function execute(input, stop) {
  const { action, token, code, slug } = input;
  if (!isKey(token)) throw Error();
  if (action === "pair") {
    const response = await sendRequest("/redeem", token, { code });
    const { data } = await response.json().catch(() => ({}));
    if (response.ok && typeof data?.slug === "string" && typeof data?.name === "string") {
      send("paired", "Pairing complete.", { slug: data.slug, name: data.name });
    } else {
      send("failed", response.status === 400 ? "Invalid, expired, or used code. Generate a new code in PrintSafe."
        : response.status === 429 ? "Too many pairing attempts. Wait a minute and try again."
        : response.status === 403 ? "Direct printing is disabled on the PrintSafe website."
        : "PrintSafe is unavailable. Try again after checking your network.");
    }
  } else if (action === "disconnect") {
    const response = await sendRequest("/disconnect", token, { shopSlug: slug });
    await response.body?.cancel();
    if (response.ok || response.status === 401) send("revoked", "Disconnected. Generate a new code to reconnect.");
    else send("failed", "Could not disconnect online. Try again or disconnect from PrintSafe Settings.");
  } else if (action === "run") {
    const driver = require("pdf-to-printer");
    await run({
      origin, shopSlug: slug, token, stop, root: await fs.realpath(process.env.LOCALAPPDATA),
      getAvailablePrinters: discover,
      report: (state, message, printers) => send(state, message, { printers }),
      onCleanupFailure: () => send("warning", "A temporary PDF is locked. Check the Windows queue and contact support."),
      printPdf: (file, printer, options) => driver.print(file, { ...options, printer, silent: true, sumatraPdfPath: sumatra }),
    });
  } else throw Error();
}

async function main() {
  if (process.platform !== "win32" || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error();
  await fs.access(sumatra);
  if (process.argv[2] === "--check-install") {
    require("pdf-to-printer");
    console.log("Windows printers discovered:", (await discover()).filter(p => supportedPrinter(p.name)).length);
    return;
  }
  const input = readline.createInterface({ input: process.stdin });
  const stop = new AbortController();
  input.on("close", () => { stop.abort(); process.stdin.pause(); });
  let started = false;
  input.on("line", line => {
    if (started) {
      if (line === "stop") input.close();
      return;
    }
    started = true;
    Promise.resolve().then(() => execute(JSON.parse(line), stop.signal)).catch(() =>
      send("failed", "Connection failed. Check your internet connection and try again.")
    ).finally(() => input.close());
  });
}

main().catch(() => { send("failed", "The helper could not start. Reinstall PrintSafe Helper."); process.exitCode = 1; });
