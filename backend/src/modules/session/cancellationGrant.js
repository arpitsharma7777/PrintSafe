const { createHmac, timingSafeEqual } = require("node:crypto");
const { getAuthConfig } = require("../../config/auth");

const createCancellationGrant = sessionId => createHmac("sha256", getAuthConfig().key)
  .update("printsafe/customer-session-cancel/v1\0")
  .update(sessionId.toLowerCase())
  .digest("hex");

function hasCancellationGrant(sessionId, grant) {
  if (typeof grant !== "string" || !/^[0-9a-f]{64}$/.test(grant)) return false;
  return timingSafeEqual(Buffer.from(grant, "hex"), Buffer.from(createCancellationGrant(sessionId), "hex"));
}

module.exports = { createCancellationGrant, hasCancellationGrant };
