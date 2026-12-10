const { verifyOperatorSession, loadSessionOperator } = require("../modules/auth/operatorSessions");
const AppError = require("../utils/AppError");
const pool = require("../config/db");
const { isValidUuid } = require("../utils/validators");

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

    let session;
    try {
      session = verifyOperatorSession(token);
    } catch {
      throw new AppError("Invalid or expired token", 401);
    }

    const operator = await loadSessionOperator(session.operatorId, session.digest);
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

const isShopSlug = value => typeof value === "string" && value.trim().length > 0 &&
  !value.includes("\0") && [...value].length <= 255;

const findShopByExactSlug = async slug => {
  const { rows } = await pool.query("SELECT id FROM shops WHERE slug = $1", [slug]);
  return rows[0];
};

const requireShopSlugAccess = async (req, res, next) => {
  try {
    if (!req.operator?.shop_id) {
      throw new AppError("Authentication required", 401);
    }

    const { shopSlug } = req.params;
    if (!isShopSlug(shopSlug)) throw new AppError("Invalid shop slug", 400);
    const shop = await findShopByExactSlug(shopSlug);
    if (!shop || shop.id !== req.operator.shop_id) {
      throw new AppError("Shop not found", 404);
    }

    req.shop = shop;
    return next();
  } catch (error) {
    return next(error);
  }
};

const requireShopHistoryAccess = async (req, res, next) => {
  try {
    const operatorShopId = req.operator?.shop_id;
    if (!operatorShopId) throw new AppError("Authentication required", 401);

    const query = req.query;
    const { shopId, shopSlug } = query;
    if (Object.keys(query).some(key => /^(?:shopId|shopSlug)\[/.test(key)) ||
        (shopId !== undefined && (typeof shopId !== "string" || !isValidUuid(shopId))) ||
        (shopSlug !== undefined && !isShopSlug(shopSlug))) {
      throw new AppError("Invalid shop selector", 400);
    }
    if (shopId !== undefined && shopId.toLowerCase() !== operatorShopId) {
      throw new AppError("Access denied for this shop", 403);
    }
    if (shopSlug !== undefined && (await findShopByExactSlug(shopSlug))?.id !== operatorShopId) {
      throw new AppError("Access denied for this shop", 403);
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
    if (typeof jobId !== "string" || !isValidUuid(jobId)) throw new AppError("Invalid job ID format", 400);

    const jobResult = await pool.query(
      `SELECT jobs.id, jobs.session_id, sessions.shop_id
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
  getBearerToken,
  requireAuth,
  requireShopSlugAccess,
  requireShopHistoryAccess,
  requireJobShopAccess,
};
