const express = require("express");
const { login, getMe } = require("./auth.service");
const { requireAuth } = require("../../middleware/auth.middleware");
const { sendSuccess } = require("../../utils/apiResponse");
const env = require("../../config/env");
const { getAuthConfig } = require("../../config/auth");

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

router.post("/login", async (req, res, next) => {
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
    return next(error);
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
