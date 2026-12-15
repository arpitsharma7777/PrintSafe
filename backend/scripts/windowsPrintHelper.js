const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { PDFDocument } = require("pdf-lib");
const { parsePageRange, resolvePageNumbers } = require("../src/modules/jobs/pdfUtils");
const { maxPdfBytes, maxPrinters, supportedPrinter } = require("../src/modules/printer/windowsHelperProtocol");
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

async function submit(response, instructions, { root, printers, printPdf, maySubmit, authorizeSubmission, onCleanupFailure }) {
  let attempted = false;
  let directory;
  let file;
  try {
    const { printer, pageRange, copies, color = "default" } = instructions;
    if (!response.ok || response.headers.get("content-type") !== "application/pdf" ||
        !supportedPrinter(printer) || !printers.includes(printer) || !Number.isInteger(copies) ||
        copies < 1 || copies > 20 || !["default", "color", "monochrome"].includes(color) ||
        !maySubmit()) return "NOT_SUBMITTED";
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
    if (authorizeSubmission && (!await authorizeSubmission() || !maySubmit())) return "NOT_SUBMITTED";

    attempted = true;
    await printPdf(file, printer, { copies, pages: pageRange === "all" ? undefined : pageRange,
      ...(color !== "default" && { monochrome: color === "monochrome" }) });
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

async function run({ origin, root, shopSlug, token, stop, getAvailablePrinters, printPdf, report, onCleanupFailure,
  waitForPoll = delay }) {
  const post = (route, payload) => fetch(origin + "/api/windows-print-helper" + route, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ shopSlug, ...payload }),
  });
  let status;
  let interrupted = false;
  const reportStatus = (state, message, printers = []) => {
    const key = JSON.stringify([state, message, printers]);
    if (status !== key) report(state, message, printers);
    status = key;
  };
  while (!stop.aborted) {
    if (interrupted) reportStatus("reconnecting", "Reconnecting to PrintSafe…");
    let discoveryFailed = false;
    const queues = await getAvailablePrinters().catch(() => { discoveryFailed = true; return []; });
    const printers = [...new Set(queues.map(printer => printer.name))]
      .filter(supportedPrinter).slice(0, maxPrinters);
    if (stop.aborted) break;
    const started = Date.now();
    const monotonicStart = performance.now();
    try {
      const response = await post("/poll", { printers });
      const encoded = response.headers.get("x-printsafe-dispatch");
      if (!encoded) {
        await response.body?.cancel();
        const reason = response.headers.get("x-printsafe-pairing");
        if (response.status === 401 && ["expired", "revoked"].includes(reason)) {
          reportStatus("revoked", reason === "expired"
            ? "Pairing expired. Generate a new pairing code." : "Account disconnected. Generate a new pairing code.");
          return;
        }
        interrupted = response.status !== 204;
        if (!interrupted) reportStatus("connected",
          discoveryFailed ? "Connected. Windows printer discovery failed."
            : printers.length ? "Connected. Ready for print requests." : "Connected. No supported printer detected.", printers);
        else if (response.status === 403) reportStatus("offline", "Direct printing is disabled on the website.");
        else reportStatus("offline", "PrintSafe is temporarily unavailable. Reconnecting…");
      } else {
        interrupted = false;
        let instructions;
        try { instructions = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { /* No valid dispatch. */ }
        if (!isValidUuid(instructions?.id)) {
          await response.body?.cancel();
          reportStatus("connected", "Invalid print request. Review it in PrintSafe.", printers);
        } else {
          const submitted = await submit(response, instructions, {
            root, printers, printPdf,
            maySubmit: () => !stop.aborted && Number.isInteger(instructions.submitMs) &&
              instructions.submitMs > 0 && instructions.submitMs <= 15000 &&
              Date.now() - started < instructions.submitMs &&
              performance.now() - monotonicStart < instructions.submitMs,
            authorizeSubmission: async () => {
              const check = await post("/attempts/" + instructions.id, { state: "AUTHORIZE" });
              await check.body?.cancel();
              return check.status === 204;
            },
            onCleanupFailure,
          });
          const recorded = await post("/attempts/" + instructions.id, { state: submitted });
          await recorded.body?.cancel();
          reportStatus("connected", recorded.ok
            ? (submitted === "ACCEPTED" ? "SumatraPDF accepted the request. Check the physical output." :
              submitted === "NOT_SUBMITTED" ? "No print was submitted by this helper." :
              "Printer submission is uncertain. Check the Windows print queue and physical output.")
            : "Could not record the submission result. Inspect the existing attempt before taking action.", printers);
        }
      }
    } catch {
      if (stop.aborted) return;
      interrupted = true;
      reportStatus("offline", "Network disconnected. Reconnecting… Check any uncertain print in PrintSafe.");
    }
    await waitForPoll(10000, undefined, { signal: stop }).catch(error => {
      if (error.name !== "AbortError") throw error;
    });
  }
}

async function revokeUntilConfirmed({ request, stop, report, wait = delay }) {
  while (!stop.aborted) {
    try {
      const response = await request();
      await response.body?.cancel();
      if (response.status === 204) return true;
    } catch {
      // A lost response cannot confirm a revocation. Retry the same credential.
    }
    if (stop.aborted) return false;
    report();
    await wait(10000, undefined, { signal: stop }).catch(error => {
      if (error.name !== "AbortError") throw error;
    });
  }
  return false;
}

module.exports = { submit, getOrigin, run, revokeUntilConfirmed };
