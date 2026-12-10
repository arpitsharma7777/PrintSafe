const http = require("node:http");
const logger = require("./utils/logger");
const env = require("./config/env");
const pool = require("./config/db");
const { connectRedis, disconnectRedis } = require("./config/redis");
const { initSocket, closeSocket } = require("./socket/socket");
const { startCleanupWorker } = require("./modules/cleanup/cleanup.worker");

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10000;

/**
 * Owns startup and shutdown ordering for one backend process.
 *
 * Startup connects Redis before loading the app so rate-limit stores initialize
 * against an active connection. Shutdown stops new cleanup ticks, closes
 * Socket.IO, drains the active cleanup sweep and HTTP requests, then closes the
 * data clients. A forced timeout exits without releasing durable print
 * ownership; unresolved print attempts remain protected in PostgreSQL.
 */
function createServerLifecycle(overrides = {}) {
  const deps = {
    http,
    logger,
    env,
    pool,
    connectRedis,
    disconnectRedis,
    initSocket,
    closeSocket,
    startCleanupWorker,
    createApp: () => require("./app"),
    exit: (code) => process.exit(code),
    shutdownTimeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
    ...overrides,
  };

  let httpServer = null;
  let cleanup = null;
  let startPromise = null;
  let shutdownPromise = null;
  let shuttingDown = false;

  const closeHttp = () => new Promise((resolve) => {
    if (!httpServer) return resolve();
    try {
      httpServer.close(() => resolve());
      if (typeof httpServer.closeIdleConnections === "function") {
        httpServer.closeIdleConnections();
      }
    } catch {
      resolve();
    }
  });

  const start = () => {
    if (startPromise) return startPromise;
    startPromise = (async () => {
      if (shuttingDown) return null;

      if (deps.env.nodeEnv === "production") {
        await require("./config/production").verifyFrontendBuild();
        if (require("./config/storage").storageConfig().driver === "filesystem") {
          await require("./modules/jobs/fileStorage").verifyPrivateStorage();
        }
      }
      await deps.connectRedis();
      if (shuttingDown) return null;

      const app = deps.createApp();
      httpServer = deps.http.createServer(app);
      deps.initSocket(httpServer);
      cleanup = deps.startCleanupWorker();
      if (shuttingDown) return null;

      await new Promise((resolve, reject) => {
        const onError = (error) => {
          httpServer.off("error", onError);
          reject(error);
        };
        httpServer.once("error", onError);
        const bind = deps.env.nodeEnv === "production" ? ["0.0.0.0"] : [];
        httpServer.listen(deps.env.port, ...bind, () => {
          httpServer.off("error", onError);
          deps.logger.info(`Server running on port ${deps.env.port}`);
          resolve();
        });
      });
      return httpServer;
    })();
    return startPromise;
  };

  const shutdown = (reason = "shutdown", { exitCode = 0 } = {}) => {
    if (shutdownPromise) return shutdownPromise;

    shuttingDown = true;
    shutdownPromise = new Promise((resolve) => {
      let settled = false;
      let timer;

      const finish = (code) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        deps.exit(code);
        resolve(code);
      };

      timer = setTimeout(() => {
        deps.logger.error("Graceful shutdown timed out. Forcing exit.");
        finish(1);
      }, deps.shutdownTimeoutMs);

      void (async () => {
        deps.logger.info(`Received ${reason}. Starting graceful shutdown...`);
        try {
          if (startPromise) await startPromise.catch(() => {});
          if (cleanup) cleanup.stop();

          const httpClosed = closeHttp();
          await deps.closeSocket();
          if (cleanup) await cleanup.drain();
          await httpClosed;

          await deps.disconnectRedis();
          await deps.pool.end();

          deps.logger.info("Graceful shutdown completed. Exiting process.");
          finish(exitCode);
        } catch (error) {
          deps.logger.error(error, "Graceful shutdown failed");
          finish(1);
        }
      })();
    });
    return shutdownPromise;
  };

  return {
    start,
    shutdown,
    get httpServer() {
      return httpServer;
    },
    get cleanup() {
      return cleanup;
    },
  };
}

module.exports = { createServerLifecycle, DEFAULT_SHUTDOWN_TIMEOUT_MS };
