const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");
const { io } = require("socket.io-client");

test("HTTP and Socket.IO allow configured browser origins and preserve server-client access", async t => {
  const frontend = "https://frontend.printsafe.test";
  const publicBackend = "https://api.printsafe.test";
  const foreign = "https://untrusted.printsafe.test";
  process.env.FRONTEND_URL = frontend;
  process.env.PUBLIC_BACKEND_URL = publicBackend + "/";
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  const auth = require("../src/modules/auth/auth.service");
  const login = t.mock.method(auth, "login", async () => ({ token: "synthetic", operator: {}, shop: {} }));
  loadFakePrinter();
  const server = http.createServer(require("../src/app"));
  const { initSocket, closeSocket } = require("../src/socket/socket");
  initSocket(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(closeSocket);
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, method, headers) {
    const response = await fetch(base + path, { method, headers, signal: AbortSignal.timeout(5000) });
    await response.text();
    return response;
  }
  const loginPath = "/api/auth/login";
  const preflight = await request(loginPath, "OPTIONS", {
    Origin: frontend, "Access-Control-Request-Method": "POST",
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), frontend);
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
  const rejectedPreflight = await request(loginPath, "OPTIONS", {
    Origin: foreign, "Access-Control-Request-Method": "POST",
  });
  assert.equal(rejectedPreflight.headers.get("access-control-allow-origin"), null);
  for (const headers of [{ Origin: foreign }, { Origin: "null" },
    { Cookie: "printsafe_token=synthetic" }, { "Sec-Fetch-Site": "cross-site" }]) {
    const response = await request(loginPath, "POST", headers);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal(login.mock.callCount(), 0);
  for (const headers of [{ Origin: frontend }, { Origin: publicBackend }, {}]) {
    assert.equal((await request(loginPath, "POST", headers)).status, 200);
  }
  assert.equal(login.mock.callCount(), 3);

  async function contactSocket(origin, expectedEvent) {
    const socket = io(base, {
      transports: ["websocket"], autoConnect: false, forceNew: true, reconnection: false, timeout: 3000,
      ...(origin ? { extraHeaders: { Origin: origin } } : {}),
    });
    try {
      const result = new Promise(resolve => {
        for (const event of ["connect", "connect_error"]) socket.once(event, () => resolve(event));
      });
      socket.connect();
      assert.equal(await result, expectedEvent);
    } finally {
      socket.disconnect();
    }
  }
  await contactSocket(frontend, "connect");
  await contactSocket(undefined, "connect");
  await contactSocket(foreign, "connect_error");
  const polling = "/socket.io/?EIO=4&transport=polling";
  assert.equal((await request(polling, "GET", { Origin: foreign })).status, 403);
});
