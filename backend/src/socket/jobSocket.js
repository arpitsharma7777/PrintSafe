const { getIo } = require("./socket");
const SOCKET_EVENTS = require("./socketEvents");
const logger = require("../utils/logger");
const pool = require("../config/db");

const emitToShop = (shopId, event, payload) => {
  const io = getIo();

  logger.info({
    event,
    shopId,
    jobId: payload?.job?.id,
    sessionId: payload?.job?.session_id,
  }, "Socket event emitted");

  if (shopId) {
    io.to("shop:" + shopId).emit(event, payload);
  } else {
    io.emit(event, payload);
  }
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
  emitJobCreated,
  emitJobPrinting,
  emitJobPrinted,
  emitJobDeleted,
  emitJobFailed,
};
