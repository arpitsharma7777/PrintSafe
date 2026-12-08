const path = require("path");
const fs = require("node:fs/promises");
const { createHash, randomUUID } = require("node:crypto");

const UPLOADS_ROOT = path.join(__dirname, "../../../uploads");
const STAGING_ROOT = path.join(UPLOADS_ROOT, ".staging");
const LOCK_ROOT = path.join(UPLOADS_ROOT, ".purge-locks");
let storageRootIdentity;
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const sessionPattern = new RegExp("^" + uuid + "$");
const names = {
  STAGED: new RegExp("^printsafe-upload-" + uuid + "\\.pdf$"),
  SOURCE: new RegExp("^\\d{13}-" + uuid + "-[A-Za-z0-9_-]{1,80}\\.pdf$"),
  EXTRACT: new RegExp("^extract-\\d{13}-" + uuid + "\\.pdf$"),
};

const getJobFilePath = (sessionId, storageKey) => {
  const filename = path.basename(storageKey);
  return path.join(UPLOADS_ROOT, sessionId, filename);
};

const getSessionDir = (sessionId) => path.join(UPLOADS_ROOT, sessionId);

function unsafePath() {
  return Object.assign(new Error("Unsafe managed storage path"), { code: "UNSAFE_STORAGE" });
}

async function checkDirectory(directory, { create = false, absent = false } = {}) {
  if (create) {
    try { await fs.mkdir(directory, { mode: 0o700 }); } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  let stat;
  try {
    stat = await fs.lstat(directory);
  } catch (error) {
    if (absent && error.code === "ENOENT") return false;
    if (error.code === "ENOENT") throw unsafePath();
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      path.relative(directory, await fs.realpath(directory)) !== "") throw unsafePath();
  return true;
}

async function checkRoot(create = false) {
  await checkDirectory(path.dirname(UPLOADS_ROOT));
  await checkDirectory(UPLOADS_ROOT, { create });
  const stat = await fs.lstat(UPLOADS_ROOT, { bigint: true });
  const identity = [stat.dev, stat.ino, stat.birthtimeNs].join(":");
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      (typeof process.getuid === "function" &&
       (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o022n) !== 0n)) ||
      (storageRootIdentity && identity !== storageRootIdentity)) throw unsafePath();
  storageRootIdentity = identity;
}

async function ensureSessionDirectory(sessionId) {
  if (!sessionPattern.test(sessionId)) throw unsafePath();
  await checkRoot(true);
  await checkDirectory(getSessionDir(sessionId), { create: true });
}

async function newUploadStagingPath() {
  await checkRoot(true);
  await checkDirectory(STAGING_ROOT, { create: true });
  return path.join(STAGING_ROOT, "printsafe-upload-" + randomUUID() + ".pdf");
}

function describeArtifact(artifact) {
  const { kind, key, sessionId } = artifact;
  if (typeof key !== "string") return null;
  if (kind === "STAGED") {
    if (!names.STAGED.test(key) || sessionId) return null;
    return { ...artifact, name: key, directory: STAGING_ROOT, file: path.join(STAGING_ROOT, key) };
  }
  if (!["SOURCE", "EXTRACT"].includes(kind) || !sessionPattern.test(sessionId)) return null;
  const parts = key.split("/");
  if (parts.length !== 3 || parts[0] !== "sessions" || parts[1] !== sessionId ||
      !names[kind].test(parts[2])) return null;
  const directory = getSessionDir(sessionId);
  return { ...artifact, name: parts[2], directory, file: path.join(directory, parts[2]) };
}

const identityOf = (stat) => [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs].join(":");

async function inspectArtifact({ directory, file }) {
  await checkRoot();
  if (!await checkDirectory(directory, { absent: true })) return null;
  let stat;
  try {
    stat = await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      path.relative(file, await fs.realpath(file)) !== "") throw unsafePath();
  return { identity: identityOf(stat), modifiedAt: Number(stat.mtimeMs) };
}

const guardName = ({ kind, key }) => createHash("sha256").update(kind + ":" + key).digest("hex");

async function removeGuardEntry(file, identity) {
  await checkRoot();
  await checkDirectory(LOCK_ROOT);
  const stat = await fs.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || identityOf(stat) !== identity) {
    throw unsafePath();
  }
  await fs.unlink(file);
}

async function acquireArtifactGuard(artifact) {
  await checkRoot();
  await checkDirectory(LOCK_ROOT, { create: true });
  const guard = path.join(LOCK_ROOT, guardName(artifact));
  let handle;
  try {
    handle = await fs.open(guard, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return null;
    throw error;
  }
  let opened;
  try { opened = await handle.stat({ bigint: true }); } finally { await handle.close(); }
  const created = await fs.lstat(guard, { bigint: true });
  // Windows can report different device IDs for a handle and a path to the same file.
  if (!created.isFile() || created.isSymbolicLink() || created.nlink !== 1n ||
      created.ino !== opened.ino || created.birthtimeNs !== opened.birthtimeNs) throw unsafePath();
  const identity = identityOf(created);
  // A crash can leave this guard in place. Only an explicitly quiesced operator may clear it.
  return () => removeGuardEntry(guard, identity);
}

function unstartedReceipt(artifact, token) {
  if (!sessionPattern.test(token)) throw unsafePath();
  return path.join(LOCK_ROOT, guardName(artifact) + ".unstarted-" + token);
}

async function recordUnstartedClaim(artifact, token) {
  await checkRoot();
  await checkDirectory(LOCK_ROOT);
  const handle = await fs.open(unstartedReceipt(artifact, token), "wx", 0o600);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function findUnstartedClaim(artifact, token) {
  await checkRoot();
  if (!await checkDirectory(LOCK_ROOT, { absent: true })) return null;
  const receipt = unstartedReceipt(artifact, token);
  let stat;
  try { stat = await fs.lstat(receipt, { bigint: true }); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size !== 0n) throw unsafePath();
  const identity = identityOf(stat);
  return () => removeGuardEntry(receipt, identity);
}

module.exports = {
  newUploadStagingPath,
  UPLOADS_ROOT,
  STAGING_ROOT,
  getJobFilePath,
  getSessionDir,
  ensureSessionDirectory,
  describeArtifact,
  inspectArtifact,
  acquireArtifactGuard,
  recordUnstartedClaim,
  findUnstartedClaim,
};
