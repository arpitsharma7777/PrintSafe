const http = require("node:http");
const path = require("node:path");

if (!process.connected) throw new Error("Auth fixture requires a supervisor IPC channel");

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
  this.once("listening", () => {
    listening = true;
    if (!process.connected && !stopping) return shutdown();
    if (stopping) return process.emit("SIGTERM");
    process.send({ port: this.address().port }, error => {
      if (error) shutdown();
    });
  });
  return listen.call(this, Number(port), "127.0.0.1", callback);
};

require(path.join(process.cwd(), "auth-backend", "src", "server.js"));
