const { Pool } = require("pg");

const env = require("./env");
const logger = require("../utils/logger");
const { createSecureContext } = require("node:tls");

const requireTls = process.env.DATABASE_TLS_REQUIRED === "true";
let verifiedTls;
if (requireTls) {
  const url = URL.canParse(env.databaseUrl) && new URL(env.databaseUrl);
  const ca = process.env.DATABASE_SSL_CA_PEM;
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.port === "6543" ||
      !ca || [...url.searchParams.keys()].some(key => key.toLowerCase().startsWith("ssl"))) {
    throw new Error("Verified PostgreSQL requires a direct or session-pooler URL and a CA certificate");
  }
  try { createSecureContext({ ca }); } catch { throw new Error("Invalid PostgreSQL CA certificate"); }
  verifiedTls = { ca, rejectUnauthorized: true, servername: url.hostname };
}

const pool = new Pool({
  connectionString: env.databaseUrl,
  ...(verifiedTls && { ssl: verifiedTls, max: 3, statement_timeout: 8000, query_timeout: 10000 }),
  connectionTimeoutMillis: env.nodeEnv === "production" ? 2000 : 5000,
});

pool.on("error", (error) => {
  logger.warn({ code: error.code }, "Idle PostgreSQL connection was lost");
});

module.exports = pool;
