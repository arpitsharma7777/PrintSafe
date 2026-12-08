const connectionErrors = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "EAI_AGAIN",
  "08000", "08001", "08003", "08006", "53300", "57P01", "57P02", "57P03",
]);

const pgConnectionMessages = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
  "Connection terminated unexpectedly",
]);

function isDatabaseUnavailable(error) {
  if (connectionErrors.has(error?.code)) return true;
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(isDatabaseUnavailable);
  }
  return !error?.code && pgConnectionMessages.has(error?.message);
}

module.exports = { isDatabaseUnavailable };
