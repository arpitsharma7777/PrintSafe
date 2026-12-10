require("dotenv").config({ quiet: true });

try {
  require("./config/auth").getAuthConfig();
  require("./config/production").validateProduction(process.env);
} catch (error) {
  console.error(`Authentication configuration error: ${error.message}`);
  process.exit(1);
}

const logger = require("./utils/logger");
const { createServerLifecycle } = require("./serverLifecycle");

const lifecycle = createServerLifecycle();

// Register handlers before startup so an early signal still drains resources.
process.once("SIGINT", () => void lifecycle.shutdown("SIGINT"));
process.once("SIGTERM", () => void lifecycle.shutdown("SIGTERM"));

lifecycle.start().catch((error) => {
  logger.error(error, "Server startup failed");
  void lifecycle.shutdown("startup failure", { exitCode: 1 });
});
