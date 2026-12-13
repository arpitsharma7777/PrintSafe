const rateLimit = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");
const { MemoryStore } = require("express-rate-limit");
const env = require("../config/env");
const { isRedisActive, getRedisClient } = require("../config/redis");
const logger = require("../utils/logger");
const AppError = require("../utils/AppError");
// Render ingress also has an internal service path. Share each production
// endpoint's budget until a trusted client-address boundary is proven on staging.
const productionKeys = env.nodeEnv === "production" ? { keyGenerator: () => "beta" } : {};

/**
 * Resilient rate-limit store that dynamically routes commands to RedisStore if Redis is connected,
 * or gracefully falls back to local MemoryStore during outages.
 */
class ResilientRedisStore {
  constructor(options = {}) {
    this.memoryStore = env.nodeEnv === "production" || options.fallback === false ? null : new MemoryStore();
    this.redisStore = new RedisStore({
      sendCommand: async (...args) => {
        if (!isRedisActive()) {
          throw new Error("Redis connection is inactive");
        }
        return await getRedisClient().sendCommand(args);
      },
      prefix: options.prefix || "printsafe:v1:rl:",
    });
  }

  init(options) {
    this.memoryStore?.init(options);
    Promise.resolve(this.redisStore.init(options)).catch((error) => {
      logger.warn(error, "Redis rate limit store failed to initialize scripts.");
    });
  }

  async increment(key) {
    if (isRedisActive()) {
      let timer;
      try {
        const result = this.redisStore.increment(key);
        if (env.nodeEnv !== "production") return await result;
        // A ready socket can stall after writing its command. Bound the HTTP decision too.
        return await Promise.race([result, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Rate limit deadline elapsed")), 2000);
        })]);
      } catch (error) {
        if (!this.memoryStore) throw new AppError("Request limit service temporarily unavailable.", 503);
        logger.error(error, "Redis rate limit increment failed. Falling back to MemoryStore.", { key });
      } finally { clearTimeout(timer); }
    }
    if (!this.memoryStore) throw new AppError("Request limit service temporarily unavailable.", 503);
    return await this.memoryStore.increment(key);
  }

  async decrement(key) {
    if (isRedisActive()) {
      try {
        await this.redisStore.decrement(key);
        return;
      } catch (error) {
        logger.error(error, "Redis rate limit decrement failed. Falling back to MemoryStore.", { key });
      }
    }
    await this.memoryStore?.decrement(key);
  }

  async resetKey(key) {
    if (isRedisActive()) {
      try {
        await this.redisStore.resetKey(key);
        return;
      } catch (error) {
        logger.error(error, "Redis rate limit resetKey failed. Falling back to MemoryStore.", { key });
      }
    }
    await this.memoryStore?.resetKey(key);
  }
}

/**
 * Rate limiter for session creation endpoint (POST /api/sessions)
 */
const sessionRateLimiter = rateLimit({
  ...productionKeys,
  windowMs: env.sessionRateLimitWindowMs,
  max: env.sessionRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  store: new ResilientRedisStore({
    prefix: "printsafe:v1:rl:session:",
  }),
  handler: (req, res, next, options) => {
    return res.status(options.statusCode).json({
      success: false,
      message: "Too many sessions created from this IP. Please try again later.",
    });
  },
});

/**
 * Rate limiter for job/upload creation endpoint (POST /api/jobs)
 */
const jobRateLimiter = rateLimit({
  ...productionKeys,
  windowMs: env.jobRateLimitWindowMs,
  max: env.jobRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  store: new ResilientRedisStore({
    prefix: "printsafe:v1:rl:job:",
  }),
  handler: (req, res, next, options) => {
    return res.status(options.statusCode).json({
      success: false,
      message: "Too many upload attempts from this IP. Please try again later.",
    });
  },
});

/**
 * Rate limiter for printer list querying (GET /api/printers)
 */
const printerRateLimiter = rateLimit({
  ...productionKeys,
  windowMs: 60 * 1000, // 1 minute
  max: 15, // limit each IP to 15 requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  store: new ResilientRedisStore({
    prefix: "printsafe:v1:rl:printer:",
  }),
  handler: (req, res, next, options) => {
    return res.status(options.statusCode).json({
      success: false,
      message: "Too many printer queries from this IP. Please try again later.",
    });
  },
});

function limitPublicRequests(name, windowMs, limit, message, { fallback = true, keyGenerator } = {}) {
  return rateLimit({
    ...productionKeys,
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    ...(keyGenerator && { keyGenerator }),
    store: new ResilientRedisStore({ prefix: `printsafe:v1:rl:${name}:`, fallback }),
    handler: (req, res, next, options) => res.status(options.statusCode).json({ success: false, message }),
  });
}

const loginRateLimiter = limitPublicRequests("login", 15 * 60_000, 15,
  "Too many sign-in attempts. Please try again later.");
const registrationRateLimiter = limitPublicRequests("shop-registration", 15 * 60_000, 5,
  "Too many registration attempts. Please try again later.");
const publicRegistrationIpLimiter = limitPublicRequests("public-registration-ip", 15 * 60_000, 5,
  "Too many registration attempts. Please try again later.", { fallback: false });
const publicRegistrationGlobalLimiter = limitPublicRequests("public-registration-global", 24 * 60 * 60_000, 20,
  "The shop registration limit was reached. Try again later.", { fallback: false, keyGenerator: () => "all" });
const registrationVerificationLimiter = limitPublicRequests("registration-verify", 60_000, 60,
  "Too many verification attempts. Try again later.", { fallback: false });
const publicReadRateLimiter = limitPublicRequests("public-read", 60_000, 120,
  "Too many requests. Please try again later.");
const browserPrintRateLimiter = limitPublicRequests("browser-print", 60_000, 30,
  "Too many browser printing requests. Please try again later.", { fallback: false });
const helperRedeemLimiter = limitPublicRequests("helper-redeem", 60_000, 30,
  "Too many pairing attempts. Try again in a minute.", { fallback: false });
const helperOperatorLimiter = limitPublicRequests("helper-operator", 60_000, 30,
  "Too many helper requests. Try again in a minute.", { fallback: false, keyGenerator: req => req.operator.id });
const qrRateLimiter = limitPublicRequests("qr-image", 60_000, 30,
  "Too many QR code requests. Please try again later.");

module.exports = {
  sessionRateLimiter,
  jobRateLimiter,
  printerRateLimiter,
  loginRateLimiter,
  registrationRateLimiter,
  publicRegistrationIpLimiter,
  publicRegistrationGlobalLimiter,
  registrationVerificationLimiter,
  publicReadRateLimiter,
  browserPrintRateLimiter,
  helperRedeemLimiter,
  helperOperatorLimiter,
  qrRateLimiter,
  ResilientRedisStore,
};
