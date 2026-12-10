const test = require("node:test");
const assert = require("node:assert/strict");
const { validateProduction } = require("../src/config/production");

test("single-origin beta configuration rejects missing dependencies, public signup and unsafe values", () => {
  const config = {
    NODE_ENV: "production", PORT: "10000", DATABASE_URL: "postgres://db/fixture", REDIS_URL: "redis://cache",
    FRONTEND_URL: "https://beta.example.test", PUBLIC_BACKEND_URL: "https://beta.example.test",
    PRINT_EXECUTION_MODE: "disabled", SHOP_REGISTRATION_MODE: "invite",
  };
  assert.doesNotThrow(() => validateProduction(config));
  for (const [key, value] of [["DATABASE_URL", ""], ["REDIS_URL", undefined], ["SHOP_REGISTRATION_MODE", "public"],
    ["FRONTEND_URL", "http://beta.example.test"], ["PUBLIC_BACKEND_URL", "https://other.example.test"],
    ["PRINT_EXECUTION_MODE", "printer"], ["PORT", "65536"], ["SESSION_TTL_MINUTES", "-1"],
    ["JOB_RATE_LIMIT_MAX", "Infinity"], ["SEED_DEMO_OPERATOR", "true"]]) {
    assert.throws(() => validateProduction({ ...config, [key]: value }), { message: "Invalid production setting: " + key });
  }
});

test("production rate limits deny admission on a stalled Redis reply", async () => {
  const env = require("../src/config/env");
  const redis = require("../src/config/redis");
  const previous = env.nodeEnv;
  const active = redis.isRedisActive;
  env.nodeEnv = "production";
  redis.isRedisActive = () => true;
  try {
    const { ResilientRedisStore } = require("../src/middleware/rateLimit.middleware");
    const store = new ResilientRedisStore();
    assert.equal(store.memoryStore, null);
    store.redisStore.increment = () => new Promise(() => {});
    await assert.rejects(store.increment("synthetic"), { statusCode: 503 });
  } finally {
    redis.isRedisActive = active;
    env.nodeEnv = previous;
  }
});
