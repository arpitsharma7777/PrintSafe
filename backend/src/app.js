require("./config/auth").getAuthConfig();

const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const pinoHttp = require("pino-http");
const crypto = require("crypto");
const logger = require("./utils/logger");
const { allowCorsOrigin, isAllowedOrigin } = require("./config/browserOrigins");
const AppError = require("./utils/AppError");

const healthRoutes = require("./modules/health/health.routes");
const notFound = require("./middleware/notFound.middleware");
const errorHandler = require("./middleware/errorHandler.middleware");
const sessionRoutes = require("./modules/session/session.routes");
const jobRoutes = require("./modules/jobs/jobs.routes");
const shopRoutes = require("./modules/shop/shop.routes");
const shopByIdRoutes = require("./modules/shop/shop.byId.routes");
const printerRoutes = require("./modules/printer/printer.routes");
const authRoutes = require("./modules/auth/auth.routes");

const app = express();

app.use(pinoHttp({
  logger,
  genReqId: (req) => {
    return req.headers["x-request-id"] || req.headers["x-correlation-id"] || crypto.randomUUID();
  }
}));
app.use(cors({
  origin: allowCorsOrigin,
  credentials: true,
}));
app.use(cookieParser());
app.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (isAllowedOrigin(origin)) return next();
  if (origin !== undefined || req.get("sec-fetch-site") || Object.hasOwn(req.cookies, "printsafe_token")) {
    return next(new AppError("Request origin is not allowed", 403));
  }
  return next();
});
app.use(express.json());

app.use("/s", shopRoutes);
app.use("/api/shops/by-id", shopByIdRoutes);
app.use("/api/shops", shopRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/printers", printerRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/health", healthRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
