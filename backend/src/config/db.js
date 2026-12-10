const { Pool } = require("pg");

const env = require("./env");
const logger = require("../utils/logger");

const pool = new Pool({
  connectionString: env.databaseUrl,
  connectionTimeoutMillis: env.nodeEnv === "production" ? 2000 : 5000,
});

pool.on("error", (error) => {
  logger.warn({ code: error.code }, "Idle PostgreSQL connection was lost");
});

module.exports = pool;
