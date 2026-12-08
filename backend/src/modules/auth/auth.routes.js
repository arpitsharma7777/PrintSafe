const express = require("express");
const { login, getMe } = require("./auth.service");
const { getBearerToken, requireAuth } = require("../../middleware/auth.middleware");
const { revokeOperatorSessions } = require("./operatorSessions");
const { isDatabaseUnavailable } = require("../../config/databaseAvailability");
const { disconnectRevokedSession } = require("../../socket/socket");
const { sendSuccess } = require("../../utils/apiResponse");
const env = require("../../config/env");
const { getAuthConfig } = require("../../config/auth");
const logger = require("../../utils/logger");
const AppError = require("../../utils/AppError");
const { loginRateLimiter, registrationRateLimiter } = require("../../middleware/rateLimit.middleware");
const { registrationEnabled, registerShop } = require("./registration.service");

const router = express.Router();

const requireRegistrationEnabled = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!registrationEnabled()) return next(new AppError("Shop registration is unavailable.", 404));
  return next();
};

router.head("/register", requireRegistrationEnabled, (req, res) => res.sendStatus(204));
router.post("/register", requireRegistrationEnabled, registrationRateLimiter, async (req, res, next) => {
  try {
    await registerShop(req.body);
    return sendSuccess(res, 201, "Shop registered. Sign in to finish setup.", null);
  } catch (error) {
    if (isDatabaseUnavailable(error)) return next(new AppError("Registration is temporarily unavailable.", 503));
    return next(error);
  }
});

const cookieOptions = () => {
  const isProd = env.nodeEnv === "production";
  return {
    httpOnly: true,
    sameSite: isProd ? "none" : "lax",
    secure: isProd,
  };
};

router.post("/login", loginRateLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    const result = await login(email, password);

    res.set("Cache-Control", "no-store");
    res.cookie("printsafe_token", result.token, {
      ...cookieOptions(),
      maxAge: getAuthConfig().expiresInSeconds * 1000,
    });

    return sendSuccess(res, 200, "Login successful", {
      token: result.token,
      operator: result.operator,
      shop: result.shop,
    });
  } catch (error) {
    if (error instanceof AppError) return next(error);
    logger.error({ code: error.code, type: error.name }, "Unexpected login failure");
    return next(new AppError("Internal Server Error", 500));
  }
});

router.post("/logout", async (req, res, next) => {
  try {
    const revoked = await revokeOperatorSessions([getBearerToken(req), req.cookies?.printsafe_token]);
    for (const digest of revoked) disconnectRevokedSession(digest);
    res.clearCookie("printsafe_token", cookieOptions());
    return sendSuccess(res, 200, "Logout successful", null);
  } catch (error) {
    if (isDatabaseUnavailable(error)) return next(new AppError("Sign-out is temporarily unavailable.", 503));
    logger.error({ code: error.code, type: error.name }, "Unexpected operator session revocation failure");
    return next(new AppError("Internal Server Error", 500));
  }
});

router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const result = await getMe(req.operator.id);
    res.set("Cache-Control", "no-store");
    return sendSuccess(res, 200, "Operator fetched successfully", result);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
