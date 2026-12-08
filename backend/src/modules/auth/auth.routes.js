const express = require("express");
const { login, getMe } = require("./auth.service");
const { requireAuth } = require("../../middleware/auth.middleware");
const { sendSuccess } = require("../../utils/apiResponse");
const env = require("../../config/env");
const { getAuthConfig } = require("../../config/auth");
const logger = require("../../utils/logger");
const AppError = require("../../utils/AppError");
const { loginRateLimiter } = require("../../middleware/rateLimit.middleware");

const router = express.Router();

const cookieOptions = () => {
  const isProd = env.nodeEnv === "production";
  return {
    httpOnly: true,
    sameSite: isProd ? "none" : "lax",
    secure: isProd,
    maxAge: getAuthConfig().expiresInSeconds * 1000,
  };
};

router.post("/login", loginRateLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    const result = await login(email, password);

    res.cookie("printsafe_token", result.token, cookieOptions());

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

router.post("/logout", (req, res) => {
  res.clearCookie("printsafe_token");
  return sendSuccess(res, 200, "Logout successful", null);
});

router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const result = await getMe(req.operator.id);
    return sendSuccess(res, 200, "Operator fetched successfully", result);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
