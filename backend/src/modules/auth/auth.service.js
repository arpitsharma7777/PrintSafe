const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../../config/db");
const env = require("../../config/env");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");

const signToken = (operatorId) => {
  return jwt.sign({ sub: operatorId }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  });
};

const login = async (email, password) => {
  if (!email || !password) {
    throw new AppError("Email and password are required", 400);
  }

  const operatorResult = await pool.query(
    `SELECT id, shop_id, email, name, password_hash, is_active
     FROM operators
     WHERE email = $1`,
    [String(email).toLowerCase().trim()]
  );
  const operator = operatorResult.rows[0];

  if (!operator || !operator.is_active) {
    throw new AppError("Invalid email or password", 401);
  }

  const passwordOk = await bcrypt.compare(password, operator.password_hash);
  if (!passwordOk) {
    throw new AppError("Invalid email or password", 401);
  }

  const shopResult = await pool.query(
    `SELECT id, name, slug, phone, address, is_active, settings
     FROM shops WHERE id = $1`,
    [operator.shop_id]
  );
  const shop = shopResult.rows[0];

  const token = signToken(operator.id);
  logger.info({ operatorId: operator.id, shopId: operator.shop_id }, "Operator logged in");

  return {
    token,
    operator: {
      id: operator.id,
      shop_id: operator.shop_id,
      email: operator.email,
      name: operator.name,
    },
    shop: shop
      ? {
          ...shop,
          settings: typeof shop.settings === "string" ? JSON.parse(shop.settings) : (shop.settings || {}),
        }
      : null,
  };
};

const getMe = async (operatorId) => {
  const operatorResult = await pool.query(
    `SELECT id, shop_id, email, name, is_active FROM operators WHERE id = $1`,
    [operatorId]
  );
  const operator = operatorResult.rows[0];
  if (!operator) {
    throw new AppError("Operator not found", 404);
  }

  const shopResult = await pool.query(
    `SELECT id, name, slug, phone, address, is_active, settings
     FROM shops WHERE id = $1`,
    [operator.shop_id]
  );
  const shop = shopResult.rows[0];

  return {
    operator: {
      id: operator.id,
      shop_id: operator.shop_id,
      email: operator.email,
      name: operator.name,
    },
    shop: shop
      ? {
          ...shop,
          settings: typeof shop.settings === "string" ? JSON.parse(shop.settings) : (shop.settings || {}),
        }
      : null,
  };
};

module.exports = {
  login,
  getMe,
  signToken,
};
