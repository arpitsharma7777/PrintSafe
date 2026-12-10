const { createHmac, randomBytes, randomInt } = require("node:crypto");
const { getRedisClient, isRedisActive } = require("../../config/redis");
const { registrationEmailConfig } = require("../../config/registrationEmail");
const AppError = require("../../utils/AppError");

const ttl = 600;
const cooldown = 60;
const attempts = 5;
const unavailable = () => new AppError("Email verification is temporarily unavailable. Try again later.", 503);
const mac = (key, value) => createHmac("sha256", key).update(value).digest("hex");
const mailbox = (key, email) => `printsafe:v1:signup:{${mac(key, "address\0" + email)}}`;

// All keys for one mailbox share the same Redis hash tag. Reserve before the external request.
const reserve = `
  if redis.call('EXISTS', KEYS[2]) ~= 0 then return 0 end
  local count = tonumber(redis.call('GET', KEYS[3]) or '0')
  if count >= 3 then return 0 end
  if redis.call('INCR', KEYS[3]) == 1 then redis.call('EXPIRE', KEYS[3], 3600) end
  redis.call('SET', KEYS[2], '1', 'EX', ARGV[4])
  redis.call('DEL', KEYS[1])
  redis.call('HSET', KEYS[1], 'id', ARGV[1], 'digest', ARGV[2], 'state', 'pending', 'tries', 0)
  redis.call('EXPIRE', KEYS[1], ARGV[3])
  return 1`;

const activate = `
  if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] or redis.call('HGET', KEYS[1], 'state') ~= 'pending' then return 0 end
  redis.call('HSET', KEYS[1], 'state', 'active')
  return 1`;

const consume = `
  if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] then return 'expired' end
  local state = redis.call('HGET', KEYS[1], 'state')
  if state == 'locked' then return 'locked' end
  if state ~= 'active' then return 'expired' end
  local expected = redis.call('HGET', KEYS[1], 'digest')
  if expected == ARGV[2] then
    redis.call('HDEL', KEYS[1], 'digest')
    redis.call('HSET', KEYS[1], 'state', 'used')
    return 'verified'
  end
  if redis.call('HINCRBY', KEYS[1], 'tries', 1) >= tonumber(ARGV[3]) then
    redis.call('HDEL', KEYS[1], 'digest')
    redis.call('HSET', KEYS[1], 'state', 'locked')
    return 'locked'
  end
  return 'invalid'`;

async function run(script, keys, args) {
  if (!isRedisActive()) throw unavailable();
  let timer;
  try {
    const command = getRedisClient().sendCommand(["EVAL", script, String(keys.length), ...keys, ...args]);
    return await Promise.race([command, new Promise((_, reject) => {
      timer = setTimeout(() => reject(unavailable()), 2000);
    })]);
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

async function sendVerificationEmail({ apiKey, sender }, email, otp) {
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { name: "PrintSafe", email: sender }, to: [{ email }],
        subject: "Your PrintSafe registration code",
        textContent: `Your PrintSafe registration code is ${otp}. It expires in 10 minutes. If you did not request it, you can ignore this email.`,
      }),
    });
    if (response.status !== 201) {
      await response.body?.cancel();
      throw unavailable();
    }
    const result = await response.json();
    if (typeof result.messageId !== "string" || !result.messageId) throw unavailable();
  } catch {
    // The provider may have accepted a timed-out request. Leave the code inactive and never retry the POST.
    throw unavailable();
  }
}

async function requestCode(email) {
  const config = registrationEmailConfig();
  const prefix = mailbox(config.key, email);
  const challenge = prefix + ":challenge";
  const id = randomBytes(24).toString("base64url");
  const otp = String(randomInt(100_000_000)).padStart(8, "0");
  const digest = mac(config.key, `code\0${id}\0${email}\0${otp}`);
  const reserved = await run(reserve, [challenge, prefix + ":cooldown", prefix + ":hour"],
    [id, digest, String(ttl), String(cooldown)]);
  if (reserved !== 1) throw new AppError("Wait before requesting another code.", 429);
  await sendVerificationEmail(config, email, otp);
  if (await run(activate, [challenge], [id]) !== 1) throw unavailable();
  return { challengeId: id, expiresIn: ttl, resendAfter: cooldown };
}

async function verifyCode(email, id, otp) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(id) || typeof otp !== "string" || !/^\d{8}$/.test(otp)) {
    throw new AppError("Enter the eight-digit code from your email.", 400);
  }
  const { key } = registrationEmailConfig();
  const digest = mac(key, `code\0${id}\0${email}\0${otp}`);
  const result = await run(consume, [mailbox(key, email) + ":challenge"], [id, digest, String(attempts)]);
  if (result === "verified") return;
  if (result === "locked") throw new AppError("Too many code attempts. Request a new code.", 429);
  if (result === "invalid") throw new AppError("The verification code is incorrect.", 400);
  if (result === "expired") throw new AppError("This verification code is no longer active. Request a new code.", 410);
  throw unavailable();
}

module.exports = { requestCode, verifyCode };
