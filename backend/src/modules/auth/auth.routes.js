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
const { loginRateLimiter, registrationRateLimiter, publicRegistrationIpLimiter,
  publicRegistrationGlobalLimiter, registrationVerificationLimiter } = require("../../middleware/rateLimit.middleware");
const { registrationMode, requiresRegistrationEmail, normalizeEmail, registerShop } = require("./registration.service");
const { requestCode } = require("./registrationOtp");

const router = express.Router();

const isLoopback = address => address === "::1" || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(address);

function getRegistrationMode(req, res, next) {
  res.set("Cache-Control", "no-store");
  const mode = registrationMode();
  res.locals.registrationMode = mode === "public" && process.env.NODE_ENV !== "production" &&
    (!isLoopback(req.socket.remoteAddress) || !isLoopback(req.socket.localAddress)) ? "disabled" : mode;
  res.locals.requiresEmailVerification = res.locals.registrationMode === "public" && requiresRegistrationEmail();
  next();
}

function limitPublicSignup(req, res, next) {
  return publicRegistrationIpLimiter(req, res, error => error ? next(error) : publicRegistrationGlobalLimiter(req, res, next));
}

router.head("/register", getRegistrationMode, (req, res) => res.sendStatus(
  res.locals.registrationMode === "disabled" ? 404 : 204));
router.get("/register", getRegistrationMode, (req, res) => sendSuccess(
  res, 200, "Shop registration mode", { mode: res.locals.registrationMode,
    requiresEmailVerification: res.locals.requiresEmailVerification }));
router.post("/register/code", getRegistrationMode, (req, res, next) => {
  if (!res.locals.requiresEmailVerification) return next(new AppError("Email verification is unavailable.", 404));
  return limitPublicSignup(req, res, next);
}, async (req, res) => {
  if (!req.body || Object.keys(req.body).some(key => key !== "email")) {
    throw new AppError("Enter a valid email address.", 400);
  }
  const challenge = await requestCode(normalizeEmail(req.body.email));
  return sendSuccess(res, 202, "If delivery is available, check your email for the code.", challenge);
});
router.post("/register", getRegistrationMode, (req, res, next) => {
  const mode = res.locals.registrationMode;
  if (mode === "disabled") return next(new AppError("Shop registration is unavailable.", 404));
  if (mode === "invite") return registrationRateLimiter(req, res, next);
  return res.locals.requiresEmailVerification ? registrationVerificationLimiter(req, res, next) : limitPublicSignup(req, res, next);
}, async (req, res, next) => {
  const verifyEmail = res.locals.requiresEmailVerification;
  try {
    if (verifyEmail) {
      const { challengeId, otp, ...body } = req.body ?? {};
      await registerShop(body, "public", { challengeId, otp });
    } else {
      await registerShop(req.body, res.locals.registrationMode);
    }
    return sendSuccess(res, 201, verifyEmail ? "Email confirmed. Continue to sign in." : "Shop registered. Sign in to finish setup.", null);
  } catch (error) {
    if (verifyEmail && error.statusCode === 409) {
      return sendSuccess(res, 201, "Email confirmed. Continue to sign in.", null);
    }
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
