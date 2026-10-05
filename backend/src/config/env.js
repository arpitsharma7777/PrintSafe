const env = {
  port: process.env.PORT || 5000,
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
  publicBackendUrl: process.env.PUBLIC_BACKEND_URL || `http://localhost:${process.env.PORT || 5000}`,
  nodeEnv: process.env.NODE_ENV || "development",
  databaseUrl: process.env.DATABASE_URL,
  sessionTtlMinutes: Number(process.env.SESSION_TTL_MINUTES) || 15,
  sessionRateLimitWindowMs: Number(process.env.SESSION_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  sessionRateLimitMax: Number(process.env.SESSION_RATE_LIMIT_MAX) || 20,
  jobRateLimitWindowMs: Number(process.env.JOB_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  jobRateLimitMax: Number(process.env.JOB_RATE_LIMIT_MAX) || 10,
  redisUrl: process.env.REDIS_URL || "redis://localhost:6379",
  jwtSecret: process.env.JWT_SECRET || "dev-insecure-jwt-secret-change-me",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "12h",
};

module.exports = env;
