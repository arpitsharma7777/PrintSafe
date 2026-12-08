const { Server } = require("socket.io");
const { getAuthConfig, verifyOperatorToken } = require("../config/auth");
const pool = require("../config/db");
const { allowCorsOrigin, isAllowedOrigin } = require("../config/browserOrigins");
const logger = require("../utils/logger");

let io = null;

const buildShopRoom = (shopId) => `shop:${shopId}`;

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

const defaultLoadOperatorById = async (operatorId) => {
  const result = await pool.query(
    `SELECT id, shop_id, email, name, is_active FROM operators WHERE id = $1`,
    [operatorId]
  );
  return result.rows[0] || null;
};

/**
 * Verify a JWT and resolve the active operator (with shop_id).
 * Does not trust client-supplied shop ids.
 */
const verifySocketToken = async (
  token,
  { loadOperatorById = defaultLoadOperatorById } = {}
) => {
  if (!token) {
    const err = new Error("Authentication required");
    err.status = 401;
    throw err;
  }

  let payload;
  try {
    payload = verifyOperatorToken(token);
  } catch {
    const err = new Error("Invalid or expired token");
    err.status = 401;
    throw err;
  }

  if (!payload?.sub) {
    const err = new Error("Invalid token payload");
    err.status = 401;
    throw err;
  }

  const operator = await loadOperatorById(payload.sub);
  if (!operator || !operator.is_active || !operator.shop_id) {
    const err = new Error("Operator not found or inactive");
    err.status = 401;
    throw err;
  }

  return {
    id: operator.id,
    shop_id: operator.shop_id,
    email: operator.email || null,
    name: operator.name || null,
  };
};

/**
 * Initialize Socket.IO with operator authentication and shop-room isolation.
 *
 * - Missing token → anonymous socket (cannot join any shop room).
 * - Valid JWT → socket.data.shopId from DB (never from client payload).
 * - "join" only succeeds for the operator's own shop_id.
 */
const initSocket = (httpServer, deps = {}) => {
  getAuthConfig();
  const loadOperatorById = deps.loadOperatorById || defaultLoadOperatorById;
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

  io.use(async (socket, next) => {
    const token = extractToken(socket.handshake);

    if (!token) {
      socket.data.operator = null;
      socket.data.shopId = null;
      socket.data.isAnonymous = true;
      return next();
    }

    try {
      const operator = await verifySocketToken(token, { loadOperatorById });
      socket.data.operator = operator;
      socket.data.shopId = operator.shop_id;
      socket.data.isAnonymous = false;
      return next();
    } catch (error) {
      logger.warn(
        { socketId: socket.id, message: error.message },
        "Socket authentication failed"
      );
      return next(error);
    }
  });

  io.on("connection", (socket) => {
    const operator = socket.data.operator || null;
    const shopId = socket.data.shopId || null;
    const isAnonymous = socket.data.isAnonymous === true;

    logger.info(
      { socketId: socket.id, operatorId: operator?.id, shopId, isAnonymous },
      "Socket connected"
    );

    const joinOwnShop = () => {
      if (!shopId) {
        socket.emit("join:error", {
          message: "Authentication required to join a shop room",
        });
        return;
      }

      const room = buildShopRoom(shopId);
      socket.join(room);
      socket.emit("shop:joined", { shopId, room });
      logger.info(
        { socketId: socket.id, room, shopId, operatorId: operator?.id },
        "Socket joined own shop room"
      );
    };

    // Auto-join only the authenticated operator's shop room.
    if (!isAnonymous) {
      joinOwnShop();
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
        joinOwnShop();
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
};
