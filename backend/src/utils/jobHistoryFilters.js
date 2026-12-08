const AppError = require("./AppError");

const invalid = name => new AppError(`Invalid history ${name}.`, 400);
const statuses = ["PENDING", "PRINTING", "PRINTED", "FAILED", "DELETED"];

function positiveInteger(value, name, maximum, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9]\d{0,8}$/.test(value) || Number(value) > maximum) throw invalid(name);
  return Number(value);
}

function timestamp(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) throw invalid(name);
  const date = new Date(value);
  const day = new Date(value.slice(0, 10));
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(day.getTime()) ||
      day.toISOString().slice(0, 10) !== value.slice(0, 10)) throw invalid(name);
  return date;
}

function jobHistoryFilters(query) {
  const { status, from, to, search, page, limit } = query;
  if (Object.keys(query).some(name => /^(?:status|from|to|search|page|limit)\[/.test(name))) throw invalid("filter");
  if (status !== undefined && !statuses.includes(status)) throw invalid("status");
  if (search !== undefined && (typeof search !== "string" || search.length > 255 || search.includes("\0"))) throw invalid("search");
  const lower = timestamp(from, "start date");
  const upper = timestamp(to, "end date");
  if (lower && upper && lower > upper) throw invalid("date range");
  return {
    status, from: lower?.toISOString(), to: upper?.toISOString(), search,
    page: positiveInteger(page, "page", 1_000_000, 1),
    limit: positiveInteger(limit, "limit", 100, 20),
  };
}

module.exports = jobHistoryFilters;
