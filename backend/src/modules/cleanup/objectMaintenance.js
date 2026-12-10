const { randomUUID } = require("node:crypto");
const pool = require("../../config/db");
const storage = require("../jobs/objectStorage");
const { storageConfig } = require("../../config/storage");

async function scanInventory() {
  const { rows: [inventory] } = await pool.query("SELECT cursor FROM document_object_inventory WHERE singleton");
  const page = await storage.list(inventory.cursor);
  if (page.IsTruncated && !page.NextContinuationToken) throw new Error("Invalid object inventory continuation");
  if (page.Contents?.length) {
    const keys = page.Contents.map(({ Key }) => Key);
    // Unknown or unexpectedly reappearing objects are recorded, never deleted here.
    await pool.query(
      `INSERT INTO document_object_quarantine (object_key)
       SELECT found.key FROM unnest($1::text[]) AS found(key)
       LEFT JOIN document_objects o ON o.object_key=found.key
       WHERE o.id IS NULL OR o.state='PURGED' OR (o.state='LIVE' AND NOT EXISTS (
         SELECT 1 FROM jobs j WHERE j.id=o.job_id AND j.storage_key=o.object_key
           AND j.session_id=o.session_id AND j.status IN ('PENDING','PRINTING','FAILED')
       )) ON CONFLICT DO NOTHING`, [keys]);
  }
  await pool.query(
    `UPDATE document_object_inventory SET cursor=$2,
       last_scan=CASE WHEN $2::text IS NULL THEN clock_timestamp() ELSE last_scan END,
       quarantine_count=(SELECT count(*) FROM document_object_quarantine)
     WHERE singleton AND cursor IS NOT DISTINCT FROM $1`,
    [inventory.cursor, page.IsTruncated ? page.NextContinuationToken : null]);
}

async function claim() {
  const token = randomUUID();
  const { rows: [row] } = await pool.query(
    `WITH candidate AS (
       SELECT o.id FROM document_objects o
       WHERE ((o.state IN ('PENDING','PURGE') AND o.due_at <= clock_timestamp()) OR
          (o.state='DELETING' AND o.lease_until <= clock_timestamp()))
         AND o.attempts < 6
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.storage_key=o.object_key
                         AND j.status IN ('PENDING','PRINTING','FAILED'))
       ORDER BY o.due_at, o.id FOR UPDATE OF o SKIP LOCKED LIMIT 1
     )
     UPDATE document_objects o SET state='DELETING', lease_token=$1,
       lease_until=clock_timestamp() + interval '2 minutes', attempts=attempts+1
     FROM candidate WHERE o.id=candidate.id RETURNING o.*`, [token]);
  return row;
}

async function settle(row, state, outcome, minutes = 0) {
  await pool.query(
    `UPDATE document_objects SET state=$3, outcome=$4, lease_token=NULL, lease_until=NULL,
       due_at=clock_timestamp() + make_interval(mins => $5)
     WHERE id=$1 AND lease_token=$2`, [row.id, row.lease_token, state, outcome, minutes]);
}

async function purge(row) {
  try {
    const etag = await storage.inspect(row);
    if (!etag && !row.put_confirmed) {
      // Even after a timeout an in-flight PUT can appear. Keep the reservation.
      await settle(row, row.attempts >= 6 ? "REVIEW" : "PURGE", "PUT_UNCERTAIN", 5);
      return;
    }
    if (etag) {
      if (!row.put_confirmed) await storage.read({ ...row, etag });
      const ownership = await pool.query(
        `SELECT 1 FROM document_objects o WHERE o.id=$1 AND o.lease_token=$2
           AND o.lease_until > clock_timestamp() AND NOT EXISTS (
             SELECT 1 FROM jobs j WHERE j.storage_key=o.object_key
               AND j.status IN ('PENDING','PRINTING','FAILED'))`, [row.id, row.lease_token]);
      if (!ownership.rowCount) return;
      await storage.remove(row);
      if (await storage.inspect(row)) throw new Error("Object remains after deletion");
    }
    await settle(row, "PURGED", "ABSENT");
  } catch (error) {
    const review = error.code === "OBJECT_IDENTITY" || row.attempts >= 6;
    await settle(row, review ? "REVIEW" : "PURGE",
      error.code === "OBJECT_IDENTITY" ? "IDENTITY_MISMATCH" : "RETRY", [1, 5, 15, 60, 240, 240][row.attempts - 1]);
  }
}

async function reconcile() {
  const { scope } = storageConfig();
  const bound = await pool.query(
    `UPDATE document_object_inventory SET storage_scope=$1 WHERE singleton
       AND (storage_scope=$1 OR (storage_scope IS NULL AND NOT EXISTS (SELECT 1 FROM document_objects)))`, [scope]);
  if (!bound.rowCount) throw new Error("Configured object store does not match the database binding");
  await scanInventory();
  await pool.query(`UPDATE document_objects
    SET state='REVIEW', outcome='RETRIES_EXHAUSTED', lease_token=NULL, lease_until=NULL
    WHERE state='DELETING' AND attempts=6 AND lease_until <= clock_timestamp()`);
  for (let i = 0; i < 4; i++) {
    const row = await claim();
    if (!row) break;
    await purge(row);
  }
}

module.exports = { reconcile };
