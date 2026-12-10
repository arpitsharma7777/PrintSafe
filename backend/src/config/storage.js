const { createHash } = require("node:crypto");

function storageConfig(env = process.env) {
  const driver = env.PRINTSAFE_STORAGE_DRIVER ?? "filesystem";
  if (env.PRINTSAFE_CLOUD_PROFILE === "synthetic" && driver !== "s3") {
    throw new Error("Synthetic cloud storage requires an explicit S3 driver");
  }
  if (driver === "filesystem") return { driver };
  if (driver !== "s3" || env.PRINTSAFE_CLOUD_PROFILE !== "synthetic" ||
      !["disabled", "browser"].includes(env.PRINT_EXECUTION_MODE) || !["invite", "disabled", "public"].includes(env.SHOP_REGISTRATION_MODE)) {
    throw new Error("S3 storage requires the synthetic cloud profile, no native printing and restricted registration");
  }
  if (env.SHOP_REGISTRATION_MODE === "public") require("./registrationEmail").registrationEmailConfig(env);
  const endpoint = URL.canParse(env.S3_ENDPOINT) && new URL(env.S3_ENDPOINT);
  if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !env.S3_REGION || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.S3_BUCKET ?? "") ||
      !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw new Error("Invalid private S3 storage configuration");
  }
  if (env.CLOUD_ADMISSIONS_ENABLED !== undefined && !["true", "false"].includes(env.CLOUD_ADMISSIONS_ENABLED)) {
    throw new Error("Invalid CLOUD_ADMISSIONS_ENABLED");
  }
  function limit(name, maximum) {
    const value = env[name] ?? String(maximum);
    if (!/^[1-9][0-9]*$/.test(value) || Number(value) > maximum) throw new Error("Invalid " + name);
    return Number(value);
  }
  return {
    driver,
    endpoint: endpoint.href,
    scope: createHash("sha256")
      .update(JSON.stringify([endpoint.href.replace(/\/$/, ""), env.S3_REGION, env.S3_BUCKET])).digest("hex"),
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    admissionsEnabled: env.CLOUD_ADMISSIONS_ENABLED === "true",
    maxConcurrentUploads: limit("CLOUD_MAX_CONCURRENT_UPLOADS", 1),
    pdfWorkers: limit("CLOUD_PDF_WORKERS", 1),
    maxPdfBytes: limit("CLOUD_MAX_PDF_BYTES", 2 * 1024 * 1024),
    maxOutstandingBytes: limit("CLOUD_MAX_OUTSTANDING_BYTES", 100 * 1024 * 1024),
  };
}

const objectPrefix = "printsafe/v1/";
const isObjectKey = (key) => typeof key === "string" && key.startsWith(objectPrefix);
module.exports = { storageConfig, isObjectKey, objectPrefix };
