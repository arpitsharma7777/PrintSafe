const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const net = require("node:net");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { io: ioClient } = require("socket.io-client");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = randomBytes(32).toString("hex");
process.env.JWT_EXPIRES_IN = "1h";
const { getAuthConfig, signOperatorToken: signToken } = require("../src/config/auth");
const { verifyOperatorSession } = require("../src/modules/auth/operatorSessions");

const {
  initSocket,
  closeSocket,
  buildShopRoom,
  extractToken,
  verifySocketToken,
} = require("../src/socket/socket");
const { emitToShop } = require("../src/socket/jobSocket");
const fixtureConnections = new WeakMap();

const OPERATORS = {
  "op-a": { id: "op-a", shop_id: "shop-a", email: "a@shop.test", name: "Op A", is_active: true },
  "op-b": { id: "op-b", shop_id: "shop-b", email: "b@shop.test", name: "Op B", is_active: true },
  "op-inactive": { id: "op-inactive", shop_id: "shop-a", email: "x@shop.test", name: "X", is_active: false },
};

const loadOperatorById = async (id) => OPERATORS[id] || null;

const waitFor = (socket, event, timeoutMs = 2000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);

    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }

    socket.once(event, onEvent);
  });

const connectClient = (url, token) =>
  ioClient(url, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    auth: token ? { token } : {},
  });

const onceConnected = (socket, timeoutMs = 2000) =>
  new Promise((resolve, reject) => {
    if (socket.connected) return resolve();
    const timer = setTimeout(() => reject(new Error("connect timeout")), timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

/** Connect and wait for auto-join without racing shop:joined emission. */
const connectAndJoin = async (url, token) => {
  const client = connectClient(url, token);
  try {
    const [, joined] = await Promise.all([onceConnected(client), waitFor(client, "shop:joined", 3000)]);
    return { client, joined };
  } catch (error) {
    client.disconnect();
    throw error;
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const createTestServer = async (deps = {}) => {
  const server = http.createServer();
  const connections = new Set();
  fixtureConnections.set(server, connections);
  server.on("connection", connection => {
    connections.add(connection);
    connection.once("close", () => connections.delete(connection));
  });
  const io = initSocket(server, {
    loadOperatorById,
    ...deps,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return { server, io, url: `http://127.0.0.1:${port}` };
};

const shutdown = async (server, clients = []) => {
  for (const c of clients) {
    c.removeAllListeners();
    c.disconnect();
  }
  const stopped = closeSocket();
  for (const connection of fixtureConnections.get(server)) connection.destroy();
  await stopped;
};

test("test fixture shutdown closes its owned idle TCP connections", { timeout: 5000 }, async t => {
  const { server } = await createTestServer();
  const accepted = once(server, "connection");
  const client = net.connect(server.address().port, "127.0.0.1");
  t.after(() => client.destroy());
  const closed = once(client, "close");
  await accepted;
  await shutdown(server);
  await closed;
});

test("extractToken reads handshake.auth.token and Bearer headers", () => {
  assert.equal(extractToken({ auth: { token: "abc" } }), "abc");
  assert.equal(extractToken({ auth: { authorization: "Bearer xyz" } }), "xyz");
  assert.equal(extractToken({ headers: { authorization: "Bearer hdr" } }), "hdr");
  assert.equal(extractToken({ auth: {}, headers: {} }), null);
});

test("verifySocketToken rejects missing, invalid, and inactive operators", async () => {
  await assert.rejects(() => verifySocketToken(null, { loadOperatorById }), {
    message: "Authentication required",
  });
  await assert.rejects(() => verifySocketToken("not-a-jwt", { loadOperatorById }), {
    message: "Invalid or expired token",
  });

  const inactiveToken = signToken("op-inactive");
  await assert.rejects(
    () => verifySocketToken(inactiveToken, { loadOperatorById }),
    { message: "Operator not found or inactive" }
  );

  const unknownToken = signToken("missing-op");
  await assert.rejects(
    () => verifySocketToken(unknownToken, { loadOperatorById }),
    { message: "Operator not found or inactive" }
  );
});

test("verifySocketToken resolves operator shop_id from DB, not client input", async () => {
  const operator = await verifySocketToken(signToken("op-a"), {
    loadOperatorById,
  });
  assert.equal(operator.id, "op-a");
  assert.equal(operator.shop_id, "shop-a");
});

test("valid operator connects and auto-joins own shop room", async () => {
  const { server, url } = await createTestServer();

  try {
    const { client, joined } = await connectAndJoin(url, signToken("op-a"));
    assert.equal(joined.shopId, "shop-a");
    assert.equal(joined.room, buildShopRoom("shop-a"));
    await shutdown(server, [client]);
  } catch (err) {
    await shutdown(server, []);
    throw err;
  }
});

test("browser cookies authenticate only explicit operator sockets and enforce revocation", async t => {
  const revoked = new Set();
  const { server, url } = await createTestServer({
    loadOperatorById: async (id, digest) => revoked.has(digest) ? null : loadOperatorById(id),
  });
  const clients = [];
  t.after(() => shutdown(server, clients));

  const token = signToken("op-a");
  const cookie = `theme=dark; printsafe_token=${token}`;
  const connectBrowser = (operator, header = cookie) => {
    const client = ioClient(url, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      auth: operator ? { operator: true } : {},
      extraHeaders: { Cookie: header },
    });
    clients.push(client);
    return client;
  };

  const operator = connectBrowser(true);
  const joined = waitFor(operator, "shop:joined");
  operator.connect();
  assert.equal((await joined).room, buildShopRoom("shop-a"));

  const guest = connectBrowser(false);
  const connected = onceConnected(guest);
  guest.connect();
  await connected;
  const denied = waitFor(guest, "join:error");
  guest.emit("join", "shop-a");
  assert.equal((await denied).message, "Authentication required to join a shop room");

  revoked.add(verifyOperatorSession(token).digest);
  const expired = jwt.sign({ sub: "op-a", iat: Math.floor(Date.now() / 1000) - 10 },
    getAuthConfig().key, { algorithm: "HS256", expiresIn: 1 });
  for (const [header, expected] of [
    [cookie, "Operator not found or inactive"],
    ["theme=dark", "Authentication required"],
    ["printsafe_token=invalid", "Invalid or expired token"],
    [`printsafe_token=${expired}`, "Invalid or expired token"],
  ]) {
    const rejected = connectBrowser(true, header);
    const error = waitFor(rejected, "connect_error");
    rejected.connect();
    assert.equal((await error).message, expected);
  }
});

test("operator cannot join another shop room (join:error, no membership)", async () => {
  const { server, io, url } = await createTestServer();
  let clientA;
  let clientB;

  try {
    const a = await connectAndJoin(url, signToken("op-a"));
    clientA = a.client;
    const b = await connectAndJoin(url, signToken("op-b"));
    clientB = b.client;

    const errorPromise = waitFor(clientA, "join:error");
    clientA.emit("join", "shop-b");
    const joinError = await errorPromise;
    assert.equal(joinError.message, "Access denied for this shop");
    assert.equal(joinError.requestedShopId, "shop-b");
    assert.equal(joinError.allowedShopId, "shop-a");

    const roomA = io.sockets.adapter.rooms.get(buildShopRoom("shop-a"));
    const roomB = io.sockets.adapter.rooms.get(buildShopRoom("shop-b"));
    assert.ok(roomA && roomA.has(clientA.id), "client A should be in shop-a");
    assert.ok(roomB && roomB.has(clientB.id), "client B should be in shop-b");
    assert.ok(!roomB.has(clientA.id), "client A must not be in shop-b");
    assert.ok(!roomA.has(clientB.id), "client B must not be in shop-a");
  } finally {
    await shutdown(server, [clientA, clientB].filter(Boolean));
  }
});

test("unauthenticated socket cannot join a shop room", async () => {
  const { server, io, url } = await createTestServer();
  const anon = connectClient(url, null);

  try {
    await onceConnected(anon);

    const errorPromise = waitFor(anon, "join:error");
    anon.emit("join", "shop-a");
    const joinError = await errorPromise;
    assert.match(joinError.message, /Authentication required/i);

    const roomA = io.sockets.adapter.rooms.get(buildShopRoom("shop-a"));
    assert.ok(!roomA || !roomA.has(anon.id), "anonymous socket must not join shop-a");
  } finally {
    await shutdown(server, [anon]);
  }
});

test("invalid JWT is rejected at handshake", async () => {
  const { server, url } = await createTestServer();
  const client = connectClient(url, "invalid-token-value");

  try {
    await assert.rejects(() => onceConnected(client));
  } finally {
    await shutdown(server, [client]);
  }
});

test("Shop A does not receive Shop B events and vice versa", async () => {
  const { server, url } = await createTestServer();
  let clientA;
  let clientB;

  try {
    const a = await connectAndJoin(url, signToken("op-a"));
    clientA = a.client;
    const b = await connectAndJoin(url, signToken("op-b"));
    clientB = b.client;

    let bGotAEvent = false;
    let aGotBEvent = false;
    const markerA = { job: { id: "job-for-a", session_id: "s-a", status: "PENDING" } };
    const markerB = { job: { id: "job-for-b", session_id: "s-b", status: "PENDING" } };

    clientB.on("job:created", (payload) => {
      if (payload?.job?.id === "job-for-a") bGotAEvent = true;
    });
    clientA.on("job:created", (payload) => {
      if (payload?.job?.id === "job-for-b") aGotBEvent = true;
    });

    const aReceived = waitFor(clientA, "job:created");
    emitToShop("shop-a", "job:created", markerA);
    const payloadA = await aReceived;
    assert.equal(payloadA.job.id, "job-for-a");

    const bReceived = waitFor(clientB, "job:created");
    emitToShop("shop-b", "job:created", markerB);
    const payloadB = await bReceived;
    assert.equal(payloadB.job.id, "job-for-b");

    await sleep(150);
    assert.equal(bGotAEvent, false, "Shop B must not receive Shop A events");
    assert.equal(aGotBEvent, false, "Shop A must not receive Shop B events");
  } finally {
    await shutdown(server, [clientA, clientB].filter(Boolean));
  }
});

test("emitToShop with missing shopId does not broadcast", async () => {
  const { server, url } = await createTestServer();
  let clientA;
  let clientB;

  try {
    const a = await connectAndJoin(url, signToken("op-a"));
    clientA = a.client;
    const b = await connectAndJoin(url, signToken("op-b"));
    clientB = b.client;

    let received = false;
    const onAny = () => {
      received = true;
    };
    clientA.on("job:created", onAny);
    clientB.on("job:created", onAny);

    const result = emitToShop(null, "job:created", {
      job: { id: "orphan-job", session_id: "s-x" },
    });
    assert.equal(result, false);

    await sleep(150);
    assert.equal(received, false, "null shopId must not deliver events to any client");
  } finally {
    await shutdown(server, [clientA, clientB].filter(Boolean));
  }
});

test("join with own shopId succeeds and join with empty is ignored safely", async () => {
  const { server, url } = await createTestServer();
  let client;

  try {
    const connected = await connectAndJoin(url, signToken("op-a"));
    client = connected.client;

    const rejoined = waitFor(client, "shop:joined");
    client.emit("join", "shop-a");
    const payload = await rejoined;
    assert.equal(payload.shopId, "shop-a");

    client.emit("join", "");
    await sleep(100);
    assert.equal(client.connected, true);
  } finally {
    await shutdown(server, [client].filter(Boolean));
  }
});

test("an established operator socket leaves its shop when the credential expires", async () => {
  const { server, url } = await createTestServer();
  let client;
  try {
    const shortToken = jwt.sign({ sub: "op-a" }, getAuthConfig().key, { algorithm: "HS256", expiresIn: 4 });
    ({ client } = await connectAndJoin(url, shortToken));
    const reason = await waitFor(client, "disconnect", 5000);
    assert.equal(reason, "io server disconnect");
  } finally {
    await shutdown(server, [client].filter(Boolean));
  }
});

test("a socket whose operator changed shops cannot rejoin its former room", async () => {
  let current = OPERATORS["op-a"];
  const { server, url, io } = await createTestServer({ loadOperatorById: async () => current });
  let client;
  try {
    ({ client } = await connectAndJoin(url, signToken("op-a")));
    current = { ...current, shop_id: "shop-b" };
    const disconnected = waitFor(client, "disconnect");
    client.emit("join", "shop-a");
    assert.equal(await disconnected, "io server disconnect");
    assert.equal(io.sockets.adapter.rooms.has(buildShopRoom("shop-a")), false);
  } finally {
    await shutdown(server, [client].filter(Boolean));
  }
});

test("the periodic authorization check disconnects an idle revoked socket", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let available = true;
  const { server, url, io } = await createTestServer({
    loadOperatorById: async () => available ? OPERATORS["op-a"] : null,
  });
  let client;
  try {
    ({ client } = await connectAndJoin(url, signToken("op-a")));
    available = false;
    const disconnected = waitFor(client, "disconnect");
    t.mock.timers.tick(15_000);
    assert.equal(await disconnected, "io server disconnect");
    assert.equal(io.sockets.adapter.rooms.has(buildShopRoom("shop-a")), false);
  } finally {
    await shutdown(server, [client].filter(Boolean));
    t.mock.timers.reset();
  }
});
