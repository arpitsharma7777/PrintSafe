const jwt = require("jsonwebtoken");
const AppError = require("../utils/AppError");
const env = require("../config/env");
const pool = require("../config/db");

const getBearerToken = (req) => {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) {
    return header.slice(7);
  }
  return req.cookies?.printsafe_token || null;
};

const requireAuth = async (req, res, next) => {
  try {
    const token = getBearerToken(req);
    if (!token) {
      throw new AppError("Authentication required", 401);
    }

    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch {
      throw new AppError("Invalid or expired token", 401);
    }

    const operatorResult = await pool.query(
      `SELECT id, shop_id, email, name, is_active FROM operators WHERE id = $1`,
      [payload.sub]
    );
    const operator = operatorResult.rows[0];
    if (!operator || !operator.is_active) {
      throw new AppError("Operator not found or inactive", 401);
    }

    req.operator = {
      id: operator.id,
      shop_id: operator.shop_id,
      email: operator.email,
      name: operator.name,
    };

    return next();
  } catch (error) {
    return next(error);
  }
};

const requireShopAccess = async (req, res, next) => {
  try {
    if (!req.operator) {
      throw new AppError("Authentication required", 401);
    }

    const shopSlug = req.params.shopSlug || req.query.shopSlug || req.body?.shopSlug;
    const shopId = req.params.shopId || req.query.shopId || req.body?.shopId || req.operator.shop_id;

    if (shopId) {
      const shopResult = await pool.query(
        `SELECT id, slug FROM shops WHERE id = $1 OR slug = $2`,
        [shopId, shopSlug || ""]
      );
      const shop = shopResult.rows.find(
        (row) => row.id === shopId || (shopSlug && row.slug === shopSlug)
      ) || shopResult.rows[0];

      if (!shop) {
        throw new AppError("Shop not found", 404);
      }

      if (shop.id !== req.operator.shop_id) {
        throw new AppError("Access denied for this shop", 403);
      }

      req.shop = shop;
    } else if (shopSlug) {
      const shopResult = await pool.query(
        `SELECT id, slug FROM shops WHERE slug = $1`,
        [shopSlug]
      );
      const shop = shopResult.rows[0];
      if (!shop) {
        throw new AppError("Shop not found", 404);
      }
      if (shop.id !== req.operator.shop_id) {
        throw new AppError("Access denied for this shop", 403);
      }
      req.shop = shop;
    }

    return next();
  } catch (error) {
    return next(error);
  }
};

const requireJobShopAccess = async (req, res, next) => {
  try {
    if (!req.operator) {
      throw new AppError("Authentication required", 401);
    }

    const { jobId } = req.params;
    if (!jobId) {
      return next();
    }

    const jobResult = await pool.query(
      `SELECT jobs.id, sessions.shop_id
       FROM jobs
       INNER JOIN sessions ON jobs.session_id = sessions.id
       WHERE jobs.id = $1`,
      [jobId]
    );
    const job = jobResult.rows[0];
    if (!job) {
      throw new AppError("Job not found", 404);
    }
    if (job.shop_id !== req.operator.shop_id) {
      throw new AppError("Access denied for this job", 403);
    }

    req.job = job;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  requireAuth,
  requireShopAccess,
  requireJobShopAccess,
};
