const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");
const { io: ioClient } = require("socket.io-client");

const {
  initSocket,
  closeSocket,
  buildShopRoom,
  extractToken,
  verifySocketToken,
} = require("../src/socket/socket");
const { emitToShop } = require("../src/socket/jobSocket");
const env = require("../src/config/env");

const SECRET = env.jwtSecret || "dev-insecure-jwt-secret-change-me";

const OPERATORS = {
  "op-a": { id: "op-a", shop_id: "shop-a", email: "a@shop.test", name: "Op A", is_active: true },
  "op-b": { id: "op-b", shop_id: "shop-b", email: "b@shop.test", name: "Op B", is_active: true },
  "op-inactive": { id: "op-inactive", shop_id: "shop-a", email: "x@shop.test", name: "X", is_active: false },
};

const loadOperatorById = async (id) => OPERATORS[id] || null;

const signToken = (operatorId) => jwt.sign({ sub: operatorId }, SECRET, { expiresIn: "1h" });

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
  const joinedPromise = waitFor(client, "shop:joined", 3000);
  await onceConnected(client);
  const joined = await joinedPromise;
  return { client, joined };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const createTestServer = async (deps = {}) => {
  const server = http.createServer();
  const io = initSocket(server, {
    loadOperatorById,
    jwtSecret: SECRET,
    corsOrigin: true,
    ...deps,
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  return { server, io, url: `http://127.0.0.1:${port}` };
};

const shutdown = async (server, clients = []) => {
  for (const c of clients) {
    c.removeAllListeners();
    c.disconnect();
  }
  await closeSocket();
  await new Promise((resolve) => server.close(resolve));
};

test("extractToken reads handshake.auth.token and Bearer headers", () => {
  assert.equal(extractToken({ auth: { token: "abc" } }), "abc");
  assert.equal(extractToken({ auth: { authorization: "Bearer xyz" } }), "xyz");
  assert.equal(extractToken({ headers: { authorization: "Bearer hdr" } }), "hdr");
  assert.equal(extractToken({ auth: {}, headers: {} }), null);
});

test("verifySocketToken rejects missing, invalid, and inactive operators", async () => {
  await assert.rejects(() => verifySocketToken(null, { loadOperatorById, jwtSecret: SECRET }), {
    message: "Authentication required",
  });
  await assert.rejects(() => verifySocketToken("not-a-jwt", { loadOperatorById, jwtSecret: SECRET }), {
    message: "Invalid or expired token",
  });

  const inactiveToken = signToken("op-inactive");
  await assert.rejects(
    () => verifySocketToken(inactiveToken, { loadOperatorById, jwtSecret: SECRET }),
    { message: "Operator not found or inactive" }
  );

  const unknownToken = signToken("missing-op");
  await assert.rejects(
    () => verifySocketToken(unknownToken, { loadOperatorById, jwtSecret: SECRET }),
    { message: "Operator not found or inactive" }
  );
});

test("verifySocketToken resolves operator shop_id from DB, not client input", async () => {
  const operator = await verifySocketToken(signToken("op-a"), {
    loadOperatorById,
    jwtSecret: SECRET,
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
