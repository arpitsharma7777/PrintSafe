const express = require("express");
const { sendSuccess } = require("../../utils/apiResponse");
const AppError = require("../../utils/AppError");
const { isValidUuid } = require("../../utils/validators");
const { createSession, getEligibleSession } = require("./session.service");
const { closeSession } = require("./session.close.service");
const { sessionRateLimiter, publicReadRateLimiter } = require("../../middleware/rateLimit.middleware");
const { requireAuth } = require("../../middleware/auth.middleware");
const { createCancellationGrant, hasCancellationGrant } = require("./cancellationGrant");

const router = express.Router();

router.post("/", sessionRateLimiter, async (req, res, next) => {
  try {
    const { shopId } = req.body;

    if (!shopId) {
      throw new AppError("Shop ID is required", 400);
    }

    if (!isValidUuid(shopId)) {
      throw new AppError("Invalid Shop ID format", 400);
    }

    const session = await createSession(shopId);

    res.setHeader("Cache-Control", "no-store");
    return sendSuccess(res, 201, "Session created successfully", {
      session,
      cancellationGrant: createCancellationGrant(session.id),
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/:sessionId", publicReadRateLimiter, async (req, res, next) => {
  try {
    const { sessionId } = req.params;

    if (!isValidUuid(sessionId)) {
      throw new AppError("Invalid session ID format", 400);
    }

    const session = await getEligibleSession(sessionId);

    return sendSuccess(res, 200, "Session fetched successfully", {
      session,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return next(error);
  }
});

async function respondToClosure(req, res, next) {
  try {
    const shopId = req.operator ? req.operator.shop_id ?? null : undefined;
    const closed = await closeSession(req.params.sessionId, shopId);
    if (!closed) {
      throw new AppError("Session not found", 404);
    }

    return sendSuccess(res, 200, "Session closed successfully", {
      session: closed,
    });
  } catch (error) {
    return next(error);
  }
}

router.patch("/:sessionId/close", publicReadRateLimiter, (req, res, next) => {
  const { sessionId } = req.params;
  if (!isValidUuid(sessionId)) return next(new AppError("Invalid session ID format", 400));
  const grant = req.get("x-printsafe-cancel");
  if (grant === undefined) return requireAuth(req, res, next);
  if (!hasCancellationGrant(sessionId, grant)) {
    return next(new AppError("Invalid session cancellation grant", 403));
  }
  return next();
}, respondToClosure);

module.exports = router;
