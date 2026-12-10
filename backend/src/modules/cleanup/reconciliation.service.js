const pool = require("../../config/db");
const logger = require("../../utils/logger");
const { describeArtifact, inspectArtifact } = require("../jobs/fileStorage");
const { BATCH_SIZE, sourceArtifact } = require("./purge.service");
const repository = require("./purge.repository");

const MIN_AGE_MS = 24 * 60 * 60_000;
let cursor = null;

async function reconcileCandidate(candidate, now) {
  const source = sourceArtifact(candidate);
  const artifact = source && describeArtifact(source);
  if (!artifact) return "preserved";
  const client = await pool.connect();
  try {
    return await repository.transaction(client, async () => {
      const session = await client.query("SELECT id FROM sessions WHERE id = $1 FOR UPDATE", [candidate.session_id]);
      if (!session.rowCount) return "preserved";
      const { rows: [job] } = await client.query(
        "SELECT id, session_id, storage_key FROM jobs WHERE id = $1 AND status IN ('PRINTED', 'DELETED')",
        [candidate.id]);
      if (job?.storage_key !== candidate.storage_key || !await repository.isEligible(client, artifact)) return "preserved";
      let found;
      try { found = await inspectArtifact(artifact); } catch (error) {
        const code = /^[A-Z0-9_]{1,40}$/.test(error?.code || "") ? error.code : "UNKNOWN";
        logger.warn({ jobId: candidate.id, code }, "Could not verify reconciliation candidate");
        return "preserved";
      }
      if (!found) return "absent";
      if (now.getTime() - found.modifiedAt < MIN_AGE_MS) return "preserved";
      await repository.enqueue(client, { ...artifact, identity: found.identity });
      return "queued";
    });
  } finally {
    client.release(client.purgeConnectionUncertain || undefined);
  }
}

async function reconcileOrphanFiles({ now = new Date() } = {}) {
  // Page through database metadata. Never enumerate or remove arbitrary disk entries.
  const candidates = await repository.findLegacyCandidates(cursor, BATCH_SIZE);
  const outcome = { queued: 0, preserved: 0, absent: 0 };
  for (const candidate of candidates) {
    if (candidate.candidate) outcome[await reconcileCandidate(candidate, now)] += 1;
    cursor = candidate.id;
  }
  if (candidates.length < BATCH_SIZE) cursor = null;
  if (outcome.queued) logger.info({ queued: outcome.queued }, "Queued legacy document cleanup");
  return outcome;
}

module.exports = { reconcileOrphanFiles };
