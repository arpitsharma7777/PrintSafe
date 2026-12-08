const logger = require("../utils/logger");
const AppError = require("../utils/AppError");

const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let statusCode = 500;
  let message = "Internal Server Error";
  if (err instanceof AppError && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode <= 599) {
    statusCode = err.statusCode;
    message = err.message;
  } else if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON request body.";
  } else if (err.type === "entity.too.large") {
    statusCode = 413;
    message = "Request body is too large.";
  } else if (err instanceof URIError && err.status === 400) {
    statusCode = 400;
    message = "Invalid request path.";
  }
  const code = typeof err.code === "string" && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : undefined;
  logger[statusCode >= 500 ? "error" : "warn"]({ statusCode, code, requestId: req.id }, "API request failed");
  return res.status(statusCode).json({ success: false, message });
};

module.exports = errorHandler;
