const { createSecretKey, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");

const algorithm = "HS256";
const maxLifetimeSeconds = 7 * 24 * 60 * 60;
const secondsPerUnit = { s: 1, m: 60, h: 3600, d: 86400 };

function signingKey(secret) {
  if (typeof secret !== "string" || secret.length !== 64 || /[^0-9a-f]/i.test(secret)) {
    throw new Error("JWT_SECRET must be 64 hexadecimal characters from 32 cryptographically random bytes");
  }
  const bytes = Buffer.from(secret, "hex");
  const repeated = Array.from({ length: 16 }, (_, index) => index + 1)
    .some(period => bytes.every((byte, index) => byte === bytes[index % period]));
  const step = (bytes[1] - bytes[0] + 256) % 256;
  const sequential = bytes.every((byte, index) => byte === (bytes[0] + index * step) % 256);
  const printableText = bytes.every(byte => byte >= 32 && byte <= 126);
  if (repeated || sequential || printableText || new Set(bytes).size < 12) {
    throw new Error("JWT_SECRET has a weak pattern. Generate a new 32-byte random key");
  }
  return createSecretKey(bytes);
}

function lifetimeSeconds(value = "12h") {
  const match = /^(\d+)([smhd])?$/i.exec(value.trim());
  const seconds = match ? Number(match[1]) * secondsPerUnit[match[2]?.toLowerCase() || "s"] : NaN;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > maxLifetimeSeconds) {
    throw new Error("JWT_EXPIRES_IN must be 1 second through 7 days, as integer seconds or with s, m, h, or d");
  }
  return seconds;
}

function readAuthConfig(source) {
  return Object.freeze({ key: signingKey(source.JWT_SECRET), expiresInSeconds: lifetimeSeconds(source.JWT_EXPIRES_IN) });
}

let runtimeConfig;
function getAuthConfig() {
  return runtimeConfig ??= readAuthConfig(process.env);
}

function signOperatorToken(operatorId) {
  const { key, expiresInSeconds } = getAuthConfig();
  return jwt.sign({ sub: operatorId }, key, { algorithm, expiresIn: expiresInSeconds, jwtid: randomUUID() });
}

function verifyOperatorToken(token) {
  const now = Math.floor(Date.now() / 1000);
  const payload = jwt.verify(token, getAuthConfig().key, { algorithms: [algorithm], clockTimestamp: now });
  const { iat, exp } = payload;
  if (!Number.isSafeInteger(iat) || iat < 1 || iat > now || !Number.isSafeInteger(exp)
      || exp <= iat || exp - iat > maxLifetimeSeconds) {
    throw new Error("Invalid operator token lifetime");
  }
  return payload;
}

module.exports = { readAuthConfig, getAuthConfig, signOperatorToken, verifyOperatorToken };
