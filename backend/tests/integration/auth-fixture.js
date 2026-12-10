const http = require("node:http");
const path = require("node:path");

if (!process.connected) throw new Error("Auth fixture requires a supervisor IPC channel");

function diagnose(event) {
  if (process.connected) process.send({ type: "fixture-diagnostic", event }, () => {});
}

diagnose("fixture-bootstrap");

const listen = http.Server.prototype.listen;
let listening = false;
let stopping = false;

function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 3000).unref();
  if (listening) process.emit("SIGTERM");
}

process.once("disconnect", shutdown);
http.Server.prototype.listen = function (port, callback) {
  diagnose("http-listener-started");
  this.once("listening", () => {
    diagnose("http-listening");
    listening = true;
    if (!process.connected && !stopping) return shutdown();
    if (stopping) return process.emit("SIGTERM");
    process.send({ port: this.address().port }, error => {
      if (error) shutdown();
    });
  });
  return listen.call(this, Number(port), "127.0.0.1", callback);
};

diagnose("fixture-entry-loading-started");
const fixtureSource = path.join(process.cwd(), "auth-backend", "src");
if (process.env.NODE_ENV === "production") {
  // The rotated-key check exercises production HTTP cookies on the Windows test host.
  // The full production entry point requires a dedicated Linux document mount.
  const { createServerLifecycle } = require(path.join(fixtureSource, "serverLifecycle"));
  const lifecycle = createServerLifecycle({
    env: { port: 0, nodeEnv: "test" },
    startCleanupWorker: () => ({ stop() {}, async drain() {} }),
  });
  process.once("SIGTERM", () => void lifecycle.shutdown("fixture finished"));
  lifecycle.start().catch(() => lifecycle.shutdown("fixture failed", { exitCode: 1 }));
} else {
  require(path.join(fixtureSource, "server.js"));
}
diagnose("fixture-entry-loading-completed");
