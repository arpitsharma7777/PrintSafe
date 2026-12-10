const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const pool = require("../../config/db");
const { storageConfig } = require("../../config/storage");
const AppError = require("../../utils/AppError");
const { withSessionLock } = require("../session/session.repository");
const { assertSessionEligible, getEligibleSession } = require("../session/session.service");
const { createJob } = require("./jobs.model");
const { emitJobCreated } = require("../../socket/jobSocket");
const storage = require("./objectStorage");

const busy = () => new AppError("Document storage is temporarily unavailable.", 503);

async function reserve(sessionId, bytes) {
  const id = randomUUID();
  const key = storage.objectPrefix + id + ".pdf";
  return withSessionLock(sessionId, async (client, session) => {
    assertSessionEligible(session);
    // The singleton serializes the global reservation ceiling across sessions and processes.
    const { rows: [inventory] } = await client.query(
      "SELECT last_scan FROM document_object_inventory WHERE singleton AND storage_scope=$1 FOR UPDATE",
      [storageConfig().scope]);
    const { rows: [usage] } = await client.query(
      `SELECT coalesce(sum(byte_count) FILTER (WHERE state <> 'PURGED'), 0) AS bytes,
         count(*) FILTER (WHERE state <> 'PURGED') AS outstanding,
         count(*) FILTER (WHERE state = 'REVIEW') AS review,
         count(*) FILTER (WHERE state IN ('PENDING','PURGE','DELETING') AND
           due_at < clock_timestamp() - interval '5 minutes') AS backlog,
         EXISTS (SELECT 1 FROM document_object_quarantine) AS quarantined
       FROM document_objects`);
    if (usage.quarantined || !inventory?.last_scan || Date.now() - inventory.last_scan.getTime() > 180_000 ||
        Number(usage.review) || Number(usage.backlog) >= 5 || Number(usage.outstanding) >= 100 ||
        Number(usage.bytes) + bytes.length > storageConfig().maxOutstandingBytes) throw busy();
    const { rows: [row] } = await client.query(
      `INSERT INTO document_objects (id, object_key, shop_id, session_id, byte_count, sha256)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [id, key, session.shop_id, sessionId, bytes.length, storage.digestOf(bytes)]);
    return row;
  });
}

async function upload({ sessionId, uploadedFile, pageCount, isInterrupted }) {
  if (!storageConfig().admissionsEnabled) throw busy();
  const bytes = await fs.readFile(uploadedFile.path);
  if (bytes.length !== uploadedFile.size || bytes.length < 1 ||
      bytes.length > storageConfig().maxPdfBytes) throw new AppError("Invalid document size.", 400);
  const row = await reserve(sessionId, bytes);
  if (isInterrupted()) throw new AppError("Upload was interrupted", 400);
  let etag;
  try {
    etag = await storage.put(row, bytes);
  } catch {
    // A timeout can lose the acknowledgement after storage wrote the object.
    // The durable pending row remains accountable and the key is never reused.
    throw busy();
  }
  const receipt = await pool.query(
    "UPDATE document_objects SET etag=$2, put_confirmed=TRUE WHERE id=$1 AND state='PENDING'", [row.id, etag]);
  if (!receipt.rowCount || isInterrupted()) throw busy();

  const result = await withSessionLock(sessionId, async (client, session) => {
    assertSessionEligible(session);
    if (isInterrupted()) throw new AppError("Upload was interrupted", 400);
    const { rows: [attempt] } = await client.query(
      "SELECT state FROM document_objects WHERE id=$1 FOR UPDATE", [row.id]);
    if (attempt?.state !== "PENDING") throw busy();
    const job = await createJob({
      sessionId, originalFilename: uploadedFile.originalname, storageKey: row.object_key,
      mimeType: uploadedFile.mimetype, fileSizeBytes: bytes.length, pageCount,
    }, client);
    if (!job) throw new AppError("Session has expired", 410);
    await client.query("UPDATE document_objects SET job_id=$2, state='LIVE' WHERE id=$1", [row.id, job.id]);
    return { job, shopId: session.shop_id };
  }, ({ job, shopId }) => emitJobCreated(job, shopId));
  return result.job;
}

async function enqueue(db, job) {
  await db.query(
    `UPDATE document_objects SET state='PURGE', due_at=clock_timestamp()
     WHERE job_id=$1 AND session_id=$2 AND object_key=$3 AND state='LIVE'`,
    [job.id, job.session_id, job.storage_key]);
}

let previews = 0;
async function openPreview(job, shopId) {
  if (previews >= 1) throw busy();
  previews++;
  let opened = false;
  try {
    const { rows: [row] } = await pool.query(
      `SELECT * FROM document_objects
       WHERE job_id=$1 AND session_id=$2 AND shop_id=$3 AND object_key=$4 AND state='LIVE'
         AND EXISTS (SELECT 1 FROM document_object_inventory WHERE singleton AND storage_scope=$5)`,
      [job.id, job.session_id, shopId, job.storage_key, storageConfig().scope]);
    if (!row) throw new AppError("Preview file is no longer available", 410);
    if (Number(row.byte_count) > storageConfig().maxPdfBytes) throw busy();
    let bytes;
    try {
      bytes = await storage.read(row);
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404) throw new AppError("Preview file is no longer available", 410);
      throw busy();
    }
    // A session or job may have closed while bytes were in flight.
    await getEligibleSession(job.session_id);
    const current = await pool.query("SELECT 1 FROM document_objects WHERE id=$1 AND state='LIVE'", [row.id]);
    if (!current.rowCount) throw new AppError("Preview file is no longer available", 410);
    opened = true;
    let closed = false;
    return {
      createReadStream: () => Readable.from([bytes]),
      close() { if (!closed) { closed = true; previews--; } },
    };
  } finally {
    if (!opened) previews--;
  }
}

module.exports = { upload, enqueue, openPreview };
