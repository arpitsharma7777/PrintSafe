const { Server } = require("socket.io");
const cookieParser = require("cookie-parser");
const { getAuthConfig } = require("../config/auth");
const { loadSessionOperator, verifyOperatorSession } = require("../modules/auth/operatorSessions");
const { allowCorsOrigin, isAllowedOrigin } = require("../config/browserOrigins");
const logger = require("../utils/logger");

let io = null;

const buildShopRoom = (shopId) => `shop:${shopId}`;
const helperRoom = (operator) => `helper:${operator.shop_id}:${operator.id}`;
const notifyHelperChanged = (operator) => io?.to(helperRoom(operator)).emit("helper:changed");
const revocationRoom = digest => `operator-session:${digest}`;
const disconnectRevokedSession = digest => io?.in(revocationRoom(digest)).disconnectSockets(true);

const extractToken = (handshake) => {
  const auth = handshake?.auth || {};
  if (auth.token) return auth.token;
  if (typeof auth.authorization === "string" && auth.authorization.startsWith("Bearer ")) {
    return auth.authorization.slice(7);
  }
  const header = handshake?.headers?.authorization || "";
  if (header.startsWith("Bearer ")) return header.slice(7);
  return null;
};

/**
 * Verify a JWT and resolve the active operator (with shop_id).
 * Does not trust client-supplied shop ids.
 */
const authenticateSocket = async (
  token,
  { loadOperatorById = loadSessionOperator } = {}
) => {
  if (!token) {
    const err = new Error("Authentication required");
    err.status = 401;
    throw err;
  }

  let session;
  try {
    session = verifyOperatorSession(token);
  } catch {
    const err = new Error("Invalid or expired token");
    err.status = 401;
    throw err;
  }

  if (!session.operatorId) {
    const err = new Error("Invalid token payload");
    err.status = 401;
    throw err;
  }

  const operator = await loadOperatorById(session.operatorId, session.digest);
  if (!operator || !operator.is_active || !operator.shop_id) {
    const err = new Error("Operator not found or inactive");
    err.status = 401;
    throw err;
  }

  return {
    session,
    operator: {
      id: operator.id, shop_id: operator.shop_id,
      email: operator.email || null, name: operator.name || null,
    },
  };
};

const verifySocketToken = async (token, options) => (await authenticateSocket(token, options)).operator;

function watchOperatorSession(socket, session, shopId, loadOperatorById) {
  let checking;
  const check = () => checking ??= (async () => {
    let timer;
    try {
      const operator = await Promise.race([
        loadOperatorById(session.operatorId, session.digest),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Operator authorization check timed out")), 5000);
        }),
      ]);
      if (socket.connected && Date.now() < session.expiresAt &&
          operator?.is_active && operator.shop_id === shopId) return true;
    } catch {
      logger.warn({ socketId: socket.id }, "Socket authorization could not be refreshed");
    } finally {
      clearTimeout(timer);
      checking = undefined;
    }
    socket.disconnect(true);
    return false;
  })();
  const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, session.expiresAt - Date.now()));
  const refresh = setInterval(check, 15_000);
  socket.once("disconnect", () => {
    clearTimeout(expiry);
    clearInterval(refresh);
  });
  return check;
}

/**
 * Initialize Socket.IO with operator authentication and shop-room isolation.
 *
 * - Missing token → anonymous socket (cannot join any shop room).
 * - Valid JWT → socket.data.shopId from DB (never from client payload).
 * - "join" only succeeds for the operator's own shop_id.
 */
const initSocket = (httpServer, deps = {}) => {
  getAuthConfig();
  const loadOperatorById = deps.loadOperatorById || loadSessionOperator;
  io = new Server(httpServer, {
    cors: {
      origin: allowCorsOrigin,
      methods: ["GET", "POST"],
      credentials: true,
    },
    allowRequest: (request, callback) => {
      const { origin } = request.headers;
      callback(null, origin === undefined || isAllowedOrigin(origin));
    },
  });
  io.engine.use(cookieParser());

  io.use(async (socket, next) => {
    const cookieAuth = socket.handshake.auth?.operator === true;
    const token = extractToken(socket.handshake) ||
      (cookieAuth ? socket.request.cookies?.printsafe_token : null);

    if (!token) {
      if (cookieAuth) return next(new Error("Authentication required"));
      socket.data.operator = null;
      socket.data.shopId = null;
      socket.data.isAnonymous = true;
      return next();
    }

    try {
      const { operator, session } = await authenticateSocket(token, { loadOperatorById });
      socket.data.operator = operator;
      socket.data.operatorSession = session;
      socket.data.shopId = operator.shop_id;
      socket.data.isAnonymous = false;
      return next();
    } catch (error) {
      logger.warn({ socketId: socket.id, code: error.code, status: error.status }, "Socket authentication failed");
      return next(error.status === 401 ? error : new Error("Operator authentication unavailable"));
    }
  });

  io.on("connection", (socket) => {
    const operator = socket.data.operator || null;
    const shopId = socket.data.shopId || null;
    const isAnonymous = socket.data.isAnonymous === true;
    const session = socket.data.operatorSession;
    let checkSession;
    if (session) {
      socket.join(revocationRoom(session.digest));
      checkSession = watchOperatorSession(socket, session, shopId, loadOperatorById);
    }

    logger.info(
      { socketId: socket.id, operatorId: operator?.id, shopId, isAnonymous },
      "Socket connected"
    );

    const joinOwnShop = async () => {
      if (!await checkSession()) return;
      const room = buildShopRoom(shopId);
      socket.join(room);
      socket.join(helperRoom(operator));
      socket.emit("shop:joined", { shopId, room });
      logger.info(
        { socketId: socket.id, room, shopId, operatorId: operator?.id },
        "Socket joined own shop room"
      );
    };

    // Auto-join only the authenticated operator's shop room.
    if (!isAnonymous) {
      void joinOwnShop();
    }

    socket.on("join", (requestedShopId) => {
      if (isAnonymous || !shopId) {
        logger.warn(
          { socketId: socket.id, requestedShopId },
          "Rejected shop room join: unauthenticated socket"
        );
        socket.emit("join:error", {
          message: "Authentication required to join a shop room",
          requestedShopId: requestedShopId || null,
        });
        return;
      }

      if (!requestedShopId || requestedShopId === shopId) {
        void joinOwnShop();
        return;
      }

      logger.warn(
        { socketId: socket.id, operatorShopId: shopId, requestedShopId },
        "Rejected unauthorized shop room join"
      );
      socket.emit("join:error", {
        message: "Access denied for this shop",
        requestedShopId,
        allowedShopId: shopId,
      });
    });

    socket.on("disconnect", (reason) => {
      logger.info(
        { socketId: socket.id, reason, shopId },
        "Socket disconnected"
      );
      socket.data.operator = null;
      socket.data.operatorSession = null;
      socket.data.shopId = null;
    });
  });

  return io;
};

const getIo = () => {
  if (!io) {
    throw new Error("Socket.IO has not been initialized");
  }
  return io;
};

const closeSocket = async () => {
  if (!io) return;
  await io.close();
  io = null;
};

module.exports = {
  initSocket,
  getIo,
  closeSocket,
  buildShopRoom,
  extractToken,
  verifySocketToken,
  disconnectRevokedSession,
  notifyHelperChanged,
};
