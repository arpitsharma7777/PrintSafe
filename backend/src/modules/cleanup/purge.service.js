const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const pool = require("../../config/db");
const logger = require("../../utils/logger");
const repository = require("./purge.repository");
const { isObjectKey } = require("../../config/storage");
const {
  describeArtifact, inspectArtifact, acquireArtifactGuard, recordUnstartedClaim, findUnstartedClaim,
} = require("../jobs/fileStorage");

const BATCH_SIZE = 20;
const RETRY_MINUTES = [1, 5, 15, 60, 240];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const afterMinutes = (now, minutes) => new Date(now.getTime() + minutes * 60_000);
const systemClock = () => new Date();
const transient = new Set(["EBUSY", "EPERM", "EACCES", "EINTR", "EAGAIN", "EMFILE", "ENFILE", "EIO"]);
const safeCode = (error) => /^[A-Z0-9_]{1,40}$/.test(error?.code || "") ? error.code : "UNKNOWN";

const completed = (outcome, refund = false) => ({ state: "COMPLETE", outcome, refund });
const failed = (code, outcome = "PERSISTENT_FAILURE") => ({ state: "FAILED", outcome, code });
const blocked = (now, code, refund = false) => ({
  state: "RETRY", outcome: "BLOCKED", code, nextAttempt: afterMinutes(now, 5), refund,
});

function sourceArtifact(job) {
  if (isObjectKey(job.storage_key)) return null;
  const artifact = { kind: "SOURCE", key: job.storage_key, sessionId: job.session_id, jobId: job.id };
  if (describeArtifact(artifact)) return artifact;
  // Record the obligation without ever treating an unrecognized legacy path as safe to unlink.
  return { ...artifact, key: "sessions/" + job.session_id + "/unverified-" + job.id + ".pdf" };
}

async function enqueueSource(db, job) {
  if (isObjectKey(job.storage_key)) {
    await require("../jobs/objectDocuments").enqueue(db, job);
    return null;
  }
  const artifact = sourceArtifact(job);
  await repository.enqueue(db, artifact);
  return artifact;
}

function isDue(row, now) {
  if (!row || row.state === "COMPLETE" || row.state === "FAILED") return false;
  return row.state === "RUNNING" ? row.lease_expires_at <= now : row.next_attempt_at <= now;
}

async function removeArtifact(file, attempt, now) {
  try {
    await fs.unlink(file);
    return completed("REMOVED");
  } catch (error) {
    const code = safeCode(error);
    if (code === "ENOENT") return completed("ALREADY_ABSENT");
    if (!transient.has(code) || attempt >= MAX_ATTEMPTS) return failed(code);
    return { state: "RETRY", outcome: "TEMPORARY_FAILURE", code, nextAttempt: afterMinutes(now, RETRY_MINUTES[attempt - 1]) };
  }
}

function logOutcome({ kind, jobId, sessionId }, result) {
  if (!result || result.state === "COMPLETE") return;
  const detail = { artifactKind: kind, jobId, sessionId, outcome: result.outcome, code: result.code };
  if (result.state === "FAILED") logger.error(detail, "Document purge requires review");
  else logger.warn(detail, "Document purge deferred");
}

async function attemptPurge(artifact, { now = systemClock } = {}) {
  const described = describeArtifact(artifact);
  const client = await pool.connect();
  let releaseGuard;
  let clearUnstartedReceipt;
  let token;
  let unlinkStarted = false;
  try {
    const prepared = await repository.transaction(client, async () => {
      const row = await repository.lockArtifact(client, artifact);
      const time = now();
      if (!isDue(row, time)) return {};
      const finish = async (result) => {
        await repository.settle(client, artifact, row.lease_token, result, time);
        return { result };
      };
      if (!described) return finish(failed("UNMANAGED_ARTIFACT"));
      if (row.state === "RUNNING") {
        clearUnstartedReceipt = await findUnstartedClaim(described, row.lease_token);
        if (clearUnstartedReceipt) return finish(blocked(time, "UNSTARTED_CLAIM", true));
      }
      if (!await repository.isEligible(client, described, row.file_identity)) return finish(blocked(time, "LIVE_REFERENCE"));

      let stat;
      try { stat = await inspectArtifact(described); } catch (error) {
        return finish(blocked(time, safeCode(error)));
      }
      if (!stat) return finish(completed("ALREADY_ABSENT"));
      if (row.file_identity !== null && row.file_identity !== stat.identity) {
        return finish(failed("IDENTITY_CHANGED", "UNCERTAIN"));
      }
      if (row.attempt_count >= MAX_ATTEMPTS) return finish(failed("LEASE_EXHAUSTED", "UNCERTAIN"));
      try { releaseGuard = await acquireArtifactGuard(described); } catch (error) {
        return finish(blocked(time, safeCode(error)));
      }
      if (!releaseGuard) return finish(blocked(time, "FILESYSTEM_GUARD_EXISTS"));
      token = randomUUID();
      const attempt = row.attempt_count + 1;
      await repository.claim(client, artifact, token, time, afterMinutes(time, 2), stat.identity);
      return { identity: stat.identity, attempt };
    });
    if (clearUnstartedReceipt) {
      try { await clearUnstartedReceipt(); } catch (error) {
        logger.warn({ artifactKind: artifact.kind, code: safeCode(error) }, "Purge receipt requires review");
      }
    }
    if (!prepared.attempt) {
      logOutcome(artifact, prepared.result);
      return prepared.result;
    }

    const result = await repository.transaction(client, async () => {
      const row = await repository.lockArtifact(client, artifact);
      const time = now();
      if (row?.lease_token !== token) return null;
      const finish = async (outcome) => {
        await repository.settle(client, artifact, token, outcome, time);
        return outcome;
      };
      if (row.lease_expires_at <= time || !await repository.isEligible(client, described, row.file_identity)) {
        return finish(blocked(time, "CLAIM_OR_ELIGIBILITY_CHANGED", true));
      }
      let stat;
      try { stat = await inspectArtifact(described); } catch (error) {
        return finish(blocked(time, safeCode(error), true));
      }
      if (!stat) return finish(completed("ALREADY_ABSENT", true));
      if (stat.identity !== prepared.identity) {
        return finish({ ...failed("IDENTITY_CHANGED", "UNCERTAIN"), refund: true });
      }
      if (row.lease_expires_at <= now()) return finish(blocked(time, "LEASE_EXPIRED", true));
      // The filesystem guard spans both transactions, including a database connection loss.
      unlinkStarted = true;
      return finish(await removeArtifact(described.file, prepared.attempt, time));
    });
    logOutcome(artifact, result);
    return result;
  } catch (error) {
    if (token && !unlinkStarted) {
      // A known unstarted attempt does not consume its reservation when the database can record that fact.
      try { await repository.settle(client, artifact, token, blocked(now(), safeCode(error), true), now()); }
      catch {
        try { await recordUnstartedClaim(described, token); } catch (receiptError) {
          logger.error({ artifactKind: artifact.kind, code: safeCode(receiptError) },
            "Unstarted purge claim could not be recorded. Its outcome remains uncertain.");
        }
      }
    }
    throw error;
  } finally {
    try {
      if (releaseGuard) await releaseGuard();
    } catch (error) {
      logger.error({ artifactKind: artifact.kind, code: safeCode(error) }, "Purge guard requires review");
    } finally {
      client.release(client.purgeConnectionUncertain || undefined);
    }
  }
}

async function tryPurge(artifact, options) {
  if (!artifact) return null;
  try { return await attemptPurge(artifact, options); } catch (error) {
    logger.warn({ artifactKind: artifact.kind, jobId: artifact.jobId, code: safeCode(error) },
      "Purge outcome unavailable. Durable work will be checked again.");
    return null;
  }
}

async function handoffArtifact(artifact) {
  try {
    if (!describeArtifact(artifact)) throw Object.assign(new Error("Unknown artifact"), { code: "UNMANAGED_ARTIFACT" });
    await repository.enqueue(pool, artifact);
  } catch (error) {
    logger.error({ artifactKind: artifact.kind, jobId: artifact.jobId, code: safeCode(error) },
      "Could not record artifact cleanup. Preserving it for review.");
    return null;
  }
  return tryPurge(artifact);
}

async function runPurgeBatch({ now = systemClock } = {}) {
  const tasks = await repository.findDue(now(), BATCH_SIZE);
  for (const task of tasks) await tryPurge(task, { now });
}

module.exports = { BATCH_SIZE, sourceArtifact, enqueueSource, attemptPurge, tryPurge, handoffArtifact, runPurgeBatch };
