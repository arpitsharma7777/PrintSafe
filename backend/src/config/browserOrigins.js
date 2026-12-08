const env = require("./env");

function configuredOrigin(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP or HTTPS URL`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${name} must be an absolute HTTP or HTTPS URL without credentials`);
  }
  return url.origin;
}

const permitted = new Set([
  configuredOrigin("FRONTEND_URL", env.frontendUrl),
  configuredOrigin("PUBLIC_BACKEND_URL", env.publicBackendUrl),
]);

const isAllowedOrigin = origin => typeof origin === "string" && permitted.has(origin);
const allowCorsOrigin = (origin, callback) => callback(null, isAllowedOrigin(origin));

module.exports = { isAllowedOrigin, allowCorsOrigin };
