const { getIo, buildShopRoom } = require("./socket");
const SOCKET_EVENTS = require("./socketEvents");
const logger = require("../utils/logger");
const pool = require("../config/db");

/**
 * Emit a job event to a single shop room only.
 * Never broadcasts globally — missing shopId drops the event.
 */
const emitToShop = (shopId, event, payload) => {
  if (!shopId) {
    logger.error(
      {
        event,
        jobId: payload?.job?.id,
        sessionId: payload?.job?.session_id,
      },
      "Skipped socket emit: missing shopId (global broadcast disabled)"
    );
    return false;
  }

  const io = getIo();

  logger.info(
    {
      event,
      shopId,
      jobId: payload?.job?.id,
      sessionId: payload?.job?.session_id,
    },
    "Socket event emitted"
  );

  io.to(buildShopRoom(shopId)).emit(event, payload);
  return true;
};

const resolveShopId = async (job) => {
  if (job?.shop_id) return job.shop_id;
  if (!job?.session_id) return null;
  try {
    const result = await pool.query(
      `SELECT shop_id FROM sessions WHERE id = $1`,
      [job.session_id]
    );
    return result.rows[0]?.shop_id || null;
  } catch {
    return null;
  }
};

const emitJobCreated = (job) => {
  resolveShopId(job).then((shopId) => emitToShop(shopId, SOCKET_EVENTS.JOB_CREATED, { job }));
};

const emitJobPrinted = (job) => {
  resolveShopId(job).then((shopId) => emitToShop(shopId, SOCKET_EVENTS.JOB_PRINTED, { job }));
};

const emitJobDeleted = (job) => {
  resolveShopId(job).then((shopId) => emitToShop(shopId, SOCKET_EVENTS.JOB_DELETED, { job }));
};

const emitJobPrinting = (job) => {
  resolveShopId(job).then((shopId) => emitToShop(shopId, SOCKET_EVENTS.JOB_PRINTING, { job }));
};

const emitJobFailed = (job) => {
  resolveShopId(job).then((shopId) => emitToShop(shopId, SOCKET_EVENTS.JOB_FAILED, { job }));
};

module.exports = {
  emitToShop,
  emitJobCreated,
  emitJobPrinting,
  emitJobPrinted,
  emitJobDeleted,
  emitJobFailed,
};
