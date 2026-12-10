const assert = require("node:assert/strict");
const test = require("node:test");
const { randomBytes } = require("node:crypto");
const { storageConfig } = require("../src/config/storage");
const { validateProduction } = require("../src/config/production");

const cloud = {
  PRINTSAFE_CLOUD_PROFILE: "synthetic", PRINTSAFE_STORAGE_DRIVER: "s3",
  PRINT_EXECUTION_MODE: "disabled", SHOP_REGISTRATION_MODE: "invite",
  S3_ENDPOINT: "https://store.fixture.invalid/storage/v1/s3", S3_BUCKET: "fixture-bucket",
  S3_REGION: "fixture", S3_ACCESS_KEY_ID: "fixture-id", S3_SECRET_ACCESS_KEY: "fixture-secret",
};

test("synthetic configuration requires explicit S3 and keeps native printing disabled", () => {
  assert.deepEqual(storageConfig({}), { driver: "filesystem" });
  assert.throws(() => storageConfig({ ...cloud, PRINTSAFE_STORAGE_DRIVER: undefined }), /explicit S3 driver/);
  assert.throws(() => storageConfig({ ...cloud, PRINT_EXECUTION_MODE: "windows-local" }), /no native printing/);
  assert.equal(storageConfig({ ...cloud, PRINT_EXECUTION_MODE: "browser" }).driver, "s3");
  assert.throws(() => storageConfig({ ...cloud, SHOP_REGISTRATION_MODE: "public" }), /REGISTRATION_EMAIL_PROVIDER/);
  assert.throws(() => storageConfig({ ...cloud, S3_ENDPOINT: "http://store.fixture.invalid/" }), /Invalid private S3/);
});

test("synthetic upload defaults are bounded and admission is paused", () => {
  const config = storageConfig(cloud);
  assert.equal(config.admissionsEnabled, false);
  assert.equal(config.maxPdfBytes, 2 * 1024 * 1024);
  assert.equal(config.maxOutstandingBytes, 100 * 1024 * 1024);
  assert.equal(config.maxConcurrentUploads, 1);
  assert.equal(config.pdfWorkers, 1);
  assert.throws(() => storageConfig({ ...cloud, CLOUD_MAX_PDF_BYTES: "3000000" }), /CLOUD_MAX_PDF_BYTES/);
  assert.throws(() => storageConfig({ ...cloud, CLOUD_ADMISSIONS_ENABLED: "yes" }), /CLOUD_ADMISSIONS_ENABLED/);
});

test("production synthetic profile requires TLS and authenticated Redis", () => {
  const settings = { ...cloud, NODE_ENV: "production", PORT: "10000",
    DATABASE_URL: "postgresql://db.fixture.invalid/postgres", DATABASE_TLS_REQUIRED: "true",
    REDIS_URL: "rediss://default:fixture@redis.fixture.invalid:6379",
    FRONTEND_URL: "https://app.fixture.invalid", PUBLIC_BACKEND_URL: "https://app.fixture.invalid" };
  assert.doesNotThrow(() => validateProduction(settings));
  assert.doesNotThrow(() => validateProduction({ ...settings, PRINT_EXECUTION_MODE: "browser" }));
  assert.throws(() => validateProduction({ ...settings, DATABASE_TLS_REQUIRED: "false" }), /DATABASE_TLS_REQUIRED/);
  assert.throws(() => validateProduction({ ...settings, NODE_TLS_REJECT_UNAUTHORIZED: "0" }), /NODE_TLS_REJECT_UNAUTHORIZED/);
  assert.throws(() => validateProduction({ ...settings, REDIS_URL: "redis://redis.fixture.invalid" }), /REDIS_URL/);
});

test("production public registration requires a synthetic profile and separate valid email credentials", () => {
  const settings = { ...cloud, NODE_ENV: "production", PORT: "10000", SHOP_REGISTRATION_MODE: "public",
    DATABASE_URL: "postgresql://db.fixture.invalid/postgres", DATABASE_TLS_REQUIRED: "true",
    REDIS_URL: "rediss://default:fixture@redis.fixture.invalid:6379",
    FRONTEND_URL: "https://app.fixture.invalid", PUBLIC_BACKEND_URL: "https://app.fixture.invalid",
    REGISTRATION_EMAIL_PROVIDER: "brevo", BREVO_API_KEY: "xkeysib-" + randomBytes(24).toString("hex"),
    BREVO_SENDER_EMAIL: "sender@fixture.invalid", REGISTRATION_OTP_SECRET: randomBytes(32).toString("hex") };
  assert.doesNotThrow(() => validateProduction(settings));
  assert.throws(() => validateProduction({ ...settings, PRINTSAFE_CLOUD_PROFILE: undefined }), /SHOP_REGISTRATION_MODE/);
  assert.throws(() => validateProduction({ ...settings, REGISTRATION_EMAIL_PROVIDER: undefined }), /SHOP_REGISTRATION_MODE/);
  assert.throws(() => validateProduction({ ...settings, BREVO_API_KEY: "wrong" }), /BREVO_API_KEY/);
  assert.throws(() => validateProduction({ ...settings, BREVO_SENDER_EMAIL: "wrong" }), /BREVO_SENDER_EMAIL/);
  assert.throws(() => validateProduction({ ...settings, JWT_SECRET: settings.REGISTRATION_OTP_SECRET }), /separate/);
  assert.throws(() => validateProduction({ ...settings, REGISTRATION_OTP_SECRET: "a".repeat(64) }), /weak pattern/);
});
