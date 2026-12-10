const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const AppError = require("../../utils/AppError");

let occupied = false;
let scratchPath;
let cleanup;

async function allocate() {
  if (occupied) throw new AppError("Document uploads are busy. Try again shortly.", 503);
  occupied = true;
  try {
    const root = await fs.realpath(os.tmpdir());
    const { bavail, bsize } = await fs.statfs(root, { bigint: true });
    if (bavail * bsize < 8n * 1024n * 1024n) throw new AppError("Temporary document storage is full.", 503);
    const directory = await fs.mkdtemp(path.join(root, "printsafe-cloud-"));
    scratchPath = path.join(directory, "staged.pdf");
    return scratchPath;
  } catch (error) {
    occupied = false;
    throw error;
  }
}

async function release(file) {
  if (file !== scratchPath || !occupied) return;
  cleanup ??= (async () => {
    try { await fs.unlink(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
    await fs.rmdir(path.dirname(file));
    scratchPath = undefined;
    occupied = false;
  })();
  try { await cleanup; } finally { if (!occupied) cleanup = undefined; }
}

module.exports = { allocate, release };
