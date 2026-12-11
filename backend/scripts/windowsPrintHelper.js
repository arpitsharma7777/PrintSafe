const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { PDFDocument } = require("pdf-lib");
const { parsePageRange, resolvePageNumbers } = require("../src/modules/jobs/pdfUtils");
const { maxPdfBytes, maxPrinters, supportedPrinter, digest } = require("../src/modules/printer/windowsHelperProtocol");
const { isValidUuid } = require("../src/utils/validators");

async function removeTemporaryPdf(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.unlink(file);
      return;
    } catch (error) {
      if (error.code === "ENOENT") return;
      if (attempt === 3 || !["EBUSY", "EPERM"].includes(error.code)) throw error;
      await delay(250 * (attempt + 1));
    }
  }
}

async function submit(response, instructions, { root, printers, printPdf, maySubmit, onCleanupFailure }) {
  let attempted = false;
  let directory;
  let file;
  try {
    const { printer, pageRange, copies } = instructions;
    if (!response.ok || response.headers.get("content-type") !== "application/pdf" ||
        !supportedPrinter(printer) || !printers.includes(printer) || !Number.isInteger(copies) ||
        copies < 1 || copies > 20 || !maySubmit()) return "NOT_SUBMITTED";
    const selection = parsePageRange(pageRange);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxPdfBytes) return "NOT_SUBMITTED";
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!pdf.getPageCount()) return "NOT_SUBMITTED";
    if (selection.intervals) resolvePageNumbers(selection.intervals, pdf.getPageCount());
    if (!maySubmit()) return "NOT_SUBMITTED";
    directory = await fs.mkdtemp(path.join(root, "PrintSafe-print-"));
    file = path.join(directory, "document.pdf");
    await fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
    if (!maySubmit()) return "NOT_SUBMITTED";

    attempted = true;
    await printPdf(file, printer, { copies, pages: pageRange === "all" ? undefined : pageRange });
    return "ACCEPTED";
  } catch {
    return attempted ? "REVIEW" : "NOT_SUBMITTED";
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
    if (directory) {
      try {
        if (file) await removeTemporaryPdf(file);
        await fs.rmdir(directory);
      } catch {
        onCleanupFailure?.(directory);
      }
    }
  }
}

function getOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.origin !== value.replace(/\/$/, "")) {
    throw new Error("Use the exact HTTPS origin of your PrintSafe service.");
  }
  return url.origin;
}

async function main() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) {
    throw new Error("Start this helper on the shop's Windows computer.");
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("The helper requires verified HTTPS.");
  const [endpoint, shopSlug, extra] = process.argv.slice(2);
  if (!endpoint || !shopSlug || extra) {
    throw new Error("Usage: node backend/scripts/windowsPrintHelper.js https://your-service.onrender.com exact-shop-slug");
  }
  const origin = getOrigin(endpoint);
  const root = await fs.realpath(process.env.LOCALAPPDATA);
  process.env.PRINT_EXECUTION_MODE = "windows-local";
  delete process.env.WINDOWS_PRINT_HELPER_ENABLED;
  // The helper does not load backend/.env or connect directly to the database or storage.
  process.env.NODE_ENV = "production";
  const { getAvailablePrinters, printPdf } = require("../src/modules/printer/printer.service");
  const token = randomBytes(32).toString("hex");
  const pairingCode = digest(token);
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
    process.on(signal, () => stop.abort());
  }
  const post = (route, payload) => fetch(origin + "/api/windows-print-helper" + route, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ shopSlug, ...payload }),
  });
  console.log("Pair this helper in the PrintSafe Preview Dialog. Pairing code:");
  console.log(pairingCode);
  console.log("Keep this window open while printing. Press Ctrl+C to stop.");

  let status;
  const reportStatus = message => {
    if (status !== message) console.log(message);
    status = message;
  };
  while (!stop.signal.aborted) {
    const printers = [...new Set((await getAvailablePrinters()).map(printer => printer.name))]
      .filter(supportedPrinter).slice(0, maxPrinters);
    if (stop.signal.aborted) break;
    const started = Date.now();
    const monotonicStart = performance.now();
    try {
      const response = await post("/poll", { printers });
      const encoded = response.headers.get("x-printsafe-dispatch");
      if (!encoded) {
        await response.body?.cancel();
        reportStatus(response.status === 204
          ? (printers.length ? "Paired. Waiting for print requests." : "Paired. No Windows printers detected.")
          : response.status === 401 ? "Waiting for pairing or pairing expired. Check the shop slug and pairing code."
          : "Cloud service unavailable or direct printing is disabled.");
      } else {
        let instructions;
        try { instructions = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { /* No valid dispatch. */ }
        if (!isValidUuid(instructions?.id)) {
          await response.body?.cancel();
          reportStatus("Invalid print request. Review the attempt in PrintSafe.");
        } else {
          const submitted = await submit(response, instructions, {
            root, printers, printPdf,
            maySubmit: () => !stop.signal.aborted && Number.isInteger(instructions.submitMs) &&
              instructions.submitMs > 0 && instructions.submitMs <= 15000 &&
              Date.now() - started < instructions.submitMs &&
              performance.now() - monotonicStart < instructions.submitMs,
            onCleanupFailure: folder => console.error("Check the owned temporary PDF folder after the printer releases it:", folder),
          });
          const recorded = await post("/attempts/" + instructions.id, { state: submitted });
          await recorded.body?.cancel();
          reportStatus(recorded.ok
            ? (submitted === "ACCEPTED" ? "SumatraPDF accepted the request. Check the physical output." :
              submitted === "NOT_SUBMITTED" ? "No print was submitted by this helper." :
              "Printer submission is uncertain. Check the Windows print queue and physical output.")
            : "Could not record the submission result. Inspect the existing attempt before taking action.");
        }
      }
    } catch {
      reportStatus("Contact with PrintSafe was interrupted. Check any pending attempt before printing again.");
    }
    await delay(10000, undefined, { signal: stop.signal }).catch(error => {
      if (error.name !== "AbortError") throw error;
    });
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof TypeError ? "Invalid helper origin or startup configuration." : error.message);
    process.exitCode = 1;
  });
}

module.exports = { submit, getOrigin };
