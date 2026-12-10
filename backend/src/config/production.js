function validateProduction(settings) {
  if (settings.NODE_ENV !== "production") return;
  function requireSetting(name, valid) {
    if (!valid) throw new Error("Invalid production setting: " + name);
  }
  for (const [name, protocols] of [
    ["DATABASE_URL", ["postgres:", "postgresql:"]], ["REDIS_URL", ["redis:", "rediss:"]],
    ["FRONTEND_URL", ["https:"]], ["PUBLIC_BACKEND_URL", ["https:"]],
  ]) {
    const value = settings[name];
    const url = URL.canParse(value) && new URL(value);
    requireSetting(name, url && protocols.includes(url.protocol) && url.hostname &&
      (url.protocol !== "https:" || url.origin === value));
  }
  requireSetting("PUBLIC_BACKEND_URL", settings.FRONTEND_URL === settings.PUBLIC_BACKEND_URL);
  requireSetting("PORT", /^[1-9]\d{0,4}$/.test(settings.PORT) && Number(settings.PORT) <= 65535);
  for (const [name, maximum] of Object.entries({
    SESSION_TTL_MINUTES: 60, SESSION_RATE_LIMIT_WINDOW_MS: 86400000,
    JOB_RATE_LIMIT_WINDOW_MS: 86400000, SESSION_RATE_LIMIT_MAX: 1000, JOB_RATE_LIMIT_MAX: 1000,
  })) {
    const value = settings[name];
    requireSetting(name, value === undefined || (/^[1-9]\d*$/.test(value) && Number(value) <= maximum));
  }
  requireSetting("PRINT_EXECUTION_MODE", ["disabled", "browser"].includes(settings.PRINT_EXECUTION_MODE) ||
    (process.platform === "win32" && settings.PRINT_EXECUTION_MODE === "windows-local"));
  requireSetting("SHOP_REGISTRATION_MODE", ["invite", "disabled"].includes(settings.SHOP_REGISTRATION_MODE) ||
    (settings.SHOP_REGISTRATION_MODE === "public" && settings.PRINTSAFE_CLOUD_PROFILE === "synthetic" &&
      settings.PRINTSAFE_STORAGE_DRIVER === "s3" && settings.REGISTRATION_EMAIL_PROVIDER === "brevo"));
  requireSetting("SEED_DEMO_OPERATOR", settings.SEED_DEMO_OPERATOR !== "true");
  if (require("./storage").storageConfig(settings).driver === "s3") {
    requireSetting("DATABASE_TLS_REQUIRED", settings.DATABASE_TLS_REQUIRED === "true");
    requireSetting("NODE_TLS_REJECT_UNAUTHORIZED", settings.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
    const redis = new URL(settings.REDIS_URL);
    requireSetting("REDIS_URL", redis.protocol === "rediss:" && Boolean(redis.password));
  }
}

const path = require("node:path");
const fs = require("node:fs/promises");
const frontendDist = path.resolve(__dirname, "../../../frontend/dist");

async function verifyFrontendBuild() {
  const assets = await fs.readdir(path.join(frontendDist, "assets"));
  if (!assets.some(name => /^pdf\.worker.*\.mjs$/.test(name))) throw new Error("Missing built PDF worker");
  const index = await fs.readFile(path.join(frontendDist, "index.html"), "utf8");
  const entry = index.match(/<script\b[^>]*\bsrc="\/assets\/([\w.-]+\.js)"/);
  if (!entry || !assets.includes(entry[1])) throw new Error("Missing built frontend entry");
  await Promise.all(["jbig2.wasm", "openjpeg.wasm"].map(name =>
    fs.access(path.join(frontendDist, "wasm", name), fs.constants.R_OK)));
}

module.exports = { validateProduction, verifyFrontendBuild, frontendDist };
