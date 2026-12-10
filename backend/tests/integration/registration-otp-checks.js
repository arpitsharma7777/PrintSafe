const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");

function mockBrevo() {
  const config = {
    SHOP_REGISTRATION_MODE: "public", REGISTRATION_EMAIL_PROVIDER: "brevo",
    BREVO_API_KEY: "xkeysib-" + randomBytes(24).toString("hex"), BREVO_SENDER_EMAIL: "sender@fixture.invalid",
    REGISTRATION_OTP_SECRET: randomBytes(32).toString("hex"),
  };
  Object.assign(process.env, config);
  const original = global.fetch;
  const fake = { sent: [], fail: false };
  global.fetch = (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return original(input, options);
    assert.ok(url.href === "https://api.brevo.com/v3/smtp/email" && options.method === "POST" &&
      options.redirect === "error" && options.headers["api-key"] === config.BREVO_API_KEY);
    const body = JSON.parse(options.body);
    const otp = body.textContent.match(/\b\d{8}\b/)?.[0];
    assert.ok(body.sender.email === config.BREVO_SENDER_EMAIL && body.to.length === 1 && otp && !body.subject.includes(otp));
    fake.sent.push({ email: body.to[0].email, otp });
    return Promise.resolve(Response.json(fake.fail ? { message: config.BREVO_API_KEY } : { messageId: "mock" },
      { status: fake.fail ? 503 : 201 }));
  };
  return fake;
}

async function verifyRegistrationOtp({ request, json, pool, cache, mockBrevo: fake }) {
  const endpoint = "/api/auth/register";
  const redis = cache.getRedisClient();
  const input = { ownerName: "Synthetic owner", shopName: "Hosted OTP flow", email: "verified@fixture.invalid",
    password: randomBytes(24).toString("base64url") };
  const post = (body, headers = {}) => ({ method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers } });
  const status = async (route, code, opts) => {
    const response = await request(route, code, opts);
    const parsed = await response.json();
    assert.ok(!JSON.stringify(parsed).includes(process.env.BREVO_API_KEY));
    return parsed;
  };
  const prefix = email => `printsafe:v1:signup:{${createHmac("sha256", Buffer.from(process.env.REGISTRATION_OTP_SECRET, "hex"))
    .update("address\0" + email).digest("hex")}}`;
  const issue = email => json(endpoint + "/code", 202, post({ email }));
  const redeem = (source, challengeId, otp, code) => status(endpoint, code, post({ ...source, challengeId, otp }));
  const count = async () => (await pool.query("SELECT count(*)::int AS n FROM operators")).rows[0].n;
  const resetShortLimit = () => redis.del("printsafe:v1:rl:public-registration-ip:beta");

  assert.deepEqual(await json(endpoint, 200), { mode: "public", requiresEmailVerification: true });
  await status(endpoint, 400, post(input));
  await status(endpoint + "/code", 403, post({ email: input.email }, { Origin: "https://untrusted.fixture.invalid" }));
  assert.equal(await count(), 0);
  assert.equal(fake.sent.length, 0);

  const first = await issue(input.email.toUpperCase());
  const otp = fake.sent.at(-1).otp;
  const challenge = prefix(input.email) + ":challenge";
  const record = await redis.hGetAll(challenge);
  assert.equal(record.state, "active");
  assert.equal(record.id, first.challengeId);
  assert.match(record.digest, /^[a-f0-9]{64}$/);
  assert.ok(!Object.values(record).includes(otp) && !JSON.stringify(first).includes('"otp"'));
  assert.ok(await redis.pTTL(challenge) > 0 && first.expiresIn === 600 && first.resendAfter === 60);
  await status(endpoint + "/code", 429, post({ email: input.email }));
  assert.equal(fake.sent.length, 1);
  await redeem({ ...input, email: "different@fixture.invalid" }, first.challengeId, otp, 410);
  const wrong = (otp[0] === "0" ? "1" : "0") + otp.slice(1);
  for (let i = 0; i < 4; i++) await redeem(input, first.challengeId, wrong, 400);
  await redeem(input, first.challengeId, wrong, 429);
  await redeem(input, first.challengeId, otp, 429);
  assert.equal(await count(), 0);

  // Move only the disposable mailbox's timers forward so this test doesn't sleep for 10 minutes.
  await redis.del(prefix(input.email) + ":cooldown");
  const short = await issue(input.email);
  await redeem(input, first.challengeId, otp, 410);
  await redis.pExpire(challenge, 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  await redeem(input, short.challengeId, fake.sent.at(-1).otp, 410);
  await redis.del(prefix(input.email) + ":cooldown");
  const latest = await issue(input.email);
  const current = fake.sent.at(-1).otp;
  async function concurrentRedemption() {
    try { await redeem(input, latest.challengeId, current, 201); return 201; }
    catch (error) {
      if (error.code === "HTTP_STATUS" && error.status === 410) return 410;
      throw error;
    }
  }
  const concurrent = await Promise.all([concurrentRedemption(), concurrentRedemption()]);
  assert.deepEqual(concurrent.sort(), [201, 410]);
  assert.equal(await count(), 1);
  assert.equal(await redis.hGet(challenge, "digest"), null);
  await redis.del(prefix(input.email) + ":cooldown");
  await status(endpoint + "/code", 429, post({ email: input.email }));

  await resetShortLimit();
  await redis.del([prefix(input.email) + ":cooldown", prefix(input.email) + ":hour"]);
  const repeated = await issue(input.email.toUpperCase());
  const outcome = await redeem({ ...input, email: input.email.toUpperCase(), shopName: "Must roll back" },
    repeated.challengeId, fake.sent.at(-1).otp, 201);
  assert.equal(outcome.message, "Email confirmed. Continue to sign in.");
  assert.equal((await pool.query("SELECT 1 FROM shops WHERE name='Must roll back'")).rowCount, 0);
  assert.equal(await count(), 1);

  fake.fail = true;
  const failureEmail = "provider-failure@fixture.invalid";
  await status(endpoint + "/code", 503, post({ email: failureEmail }));
  fake.fail = false;
  const failed = await redis.hGetAll(prefix(failureEmail) + ":challenge");
  assert.equal(failed.state, "pending");
  await redeem({ ...input, email: failureEmail }, failed.id, fake.sent.at(-1).otp, 410);
  assert.equal(await count(), 1);
  const sent = fake.sent.length;
  const daily = "printsafe:v1:rl:public-registration-global:all";
  await redis.set(daily, "20", { EX: 60 });
  await status(endpoint + "/code", 429, post({ email: "quota@fixture.invalid" }));
  await redis.del(daily);
  assert.equal(fake.sent.length, sent);

  const login = await request("/api/auth/login", 200, post({ email: input.email, password: input.password }));
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /; HttpOnly/i);
  assert.match(cookie, /; Secure/i);
  const { data: { token, shop } } = await login.json();
  const headers = { Authorization: "Bearer " + token };
  assert.equal((await json("/api/auth/me", 200, { headers })).shop.id, shop.id);
  await json(`/api/shops/${shop.slug}/settings`, 200, { ...post({ completeOnboarding: true }, headers), method: "PATCH" });
  assert.equal((await json("/api/auth/me", 200, { headers })).shop.settings.onboardingPending, false);
  const qr = await request(`/api/shops/${shop.slug}/qr`, 200);
  assert.equal(qr.headers.get("content-type"), "image/png");
  await qr.arrayBuffer();

  process.env.SHOP_REGISTRATION_MODE = "invite";
  assert.deepEqual(await json(endpoint, 200), { mode: "invite", requiresEmailVerification: false });
  await status(endpoint + "/code", 404, post({ email: input.email }));
  const inviteEmail = "invited@fixture.invalid";
  const { code: invitationCode } = await require("../../src/modules/auth/registration.service").createInvitation(inviteEmail);
  await status(endpoint, 201, post({ ...input, email: inviteEmail, invitationCode }));
  assert.equal(fake.sent.length, sent);

  process.env.SHOP_REGISTRATION_MODE = "public";
  await cache.disconnectRedis();
  await status(endpoint + "/code", 503, post({ email: "redis-outage@fixture.invalid" }));
  await redeem(input, latest.challengeId, current, 503);
  assert.equal(fake.sent.length, sent);
  assert.equal(await count(), 2);
  await cache.connectRedis();
  for (let i = 0; i < 40 && !cache.isRedisActive(); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(cache.isRedisActive());
  console.log("Hosted OTP passed: mock-only email, protected digest, expiry, resend, lockout, replay and concurrency, neutral duplicates, quotas, provider/Redis outage, secure signin and invite fallback.");
  return { id: shop.id, headers };
}

module.exports = { mockBrevo, verifyRegistrationOtp };
