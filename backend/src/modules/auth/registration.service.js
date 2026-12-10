const { createHash, randomBytes } = require("node:crypto");
const bcrypt = require("bcryptjs");
const pool = require("../../config/db");
const AppError = require("../../utils/AppError");
const { registrationEmailConfig } = require("../../config/registrationEmail");

const requiresRegistrationEmail = (source = process.env) =>
  source.NODE_ENV === "production" || source.REGISTRATION_EMAIL_PROVIDER !== undefined;

function registrationMode(source = process.env) {
  const mode = source.SHOP_REGISTRATION_MODE;
  if (mode === undefined) return source.SHOP_REGISTRATION_ENABLED === "true" ? "invite" : "disabled";
  if (mode === "invite") return mode;
  if (mode === "public") {
    const hosted = source.NODE_ENV === "production" && source.PRINTSAFE_CLOUD_PROFILE === "synthetic" &&
      source.PRINTSAFE_STORAGE_DRIVER === "s3";
    if (!hosted && !["development", "test"].includes(source.NODE_ENV)) return "disabled";
    if (requiresRegistrationEmail(source)) {
      try { registrationEmailConfig(source); } catch { return "disabled"; }
    }
    return mode;
  }
  return "disabled";
}
const invalidInvite = () => new AppError("This invitation is invalid or unavailable for that email.", 403);
const digest = code => createHash("sha256").update(code).digest();
const usableInvite = `code_digest = $1 AND email = $2 AND revoked_at IS NULL
  AND redeemed_at IS NULL AND expires_at > clock_timestamp()`;
const fieldNames = new Set(["ownerName", "shopName", "email", "password"]);

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 255 ||
      !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email)) {
    throw new AppError("Enter a valid email address.", 400);
  }
  return email;
}

function normalizeName(value, label) {
  const name = typeof value === "string" ? value.trim().normalize("NFC") : "";
  if (!name || [...name].length > 100 || /\p{Cc}/u.test(name)) {
    throw new AppError(`Enter a ${label} of 1 to 100 characters.`, 400);
  }
  return name;
}

function readRegistration(body, mode) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => !fieldNames.has(key) && !(mode === "invite" && key === "invitationCode"))) {
    throw new AppError("Registration contains unsupported fields.", 400);
  }
  const email = normalizeEmail(body.email);
  const ownerName = normalizeName(body.ownerName, "owner name");
  const shopName = normalizeName(body.shopName, "shop name");
  const { password } = body;
  if (typeof password !== "string" || [...password].length < 12 || bcrypt.truncates(password) ||
      !password.trim() || password.includes("\0")) {
    throw new AppError("Use at least 12 characters and at most 72 UTF-8 bytes for your password.", 400);
  }
  let codeDigest;
  if (mode === "invite") {
    const code = typeof body.invitationCode === "string" ? body.invitationCode.trim() : "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw invalidInvite();
    codeDigest = digest(code);
  }
  return { email, ownerName, shopName, password, codeDigest };
}

function invitationHours(value = "24") {
  if (!/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > 168) {
    throw new Error("SHOP_INVITATION_TTL_HOURS must be an integer from 1 through 168");
  }
  return Number(value);
}

async function createInvitation(email) {
  const hours = invitationHours(process.env.SHOP_INVITATION_TTL_HOURS);
  const code = randomBytes(32).toString("base64url");
  const { rows: [invitation] } = await pool.query(
    `INSERT INTO shop_registration_invites (email, code_digest, expires_at)
     VALUES ($1, $2, NOW() + make_interval(hours => $3))
     RETURNING id, expires_at`, [normalizeEmail(email), digest(code), hours]);
  return { ...invitation, code };
}

async function listInvitations() {
  const { rows } = await pool.query(
    `SELECT id, created_at, expires_at, revoked_at, redeemed_at
     FROM shop_registration_invites ORDER BY created_at DESC, id DESC LIMIT 100`);
  return rows;
}

async function revokeInvitation(id) {
  const { rowCount } = await pool.query(
    `UPDATE shop_registration_invites SET revoked_at = clock_timestamp()
     WHERE id = $1 AND revoked_at IS NULL AND redeemed_at IS NULL`, [id]);
  return rowCount === 1;
}

const shopSlugBase = name => name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/g, "") || "shop";

async function createShop(client, name) {
  const base = shopSlugBase(name);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomBytes(6).toString("hex")}`;
    const { rows: [shop] } = await client.query(
      `INSERT INTO shops (name, slug, settings)
       VALUES ($1, $2, '{"onboardingPending": true}')
       ON CONFLICT (slug) DO NOTHING RETURNING id`, [name, slug]);
    if (shop) return shop;
  }
  throw new AppError("Could not reserve a shop address. Please retry.", 503);
}

async function registerShop(body, mode, challenge) {
  if (mode !== "invite" && mode !== "public") throw new AppError("Shop registration is unavailable.", 404);
  const { email, ownerName, shopName, password, codeDigest } = readRegistration(body, mode);
  if (mode === "public" && requiresRegistrationEmail()) {
    await require("./registrationOtp").verifyCode(email, challenge?.challengeId, challenge?.otp);
  }
  const inviteValues = [codeDigest, email];
  if (codeDigest) {
    const available = await pool.query(`SELECT 1 FROM shop_registration_invites WHERE ${usableInvite}`, inviteValues);
    if (!available.rowCount) throw invalidInvite();
  }
  const passwordHash = await bcrypt.hash(password, 10);

  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    if (codeDigest) {
      const claimed = await client.query(
        `UPDATE shop_registration_invites SET redeemed_at = clock_timestamp() WHERE ${usableInvite} RETURNING id`,
        inviteValues);
      if (!claimed.rowCount) throw invalidInvite();
    }
    const shop = await createShop(client, shopName);
    const account = await client.query(
      `INSERT INTO operators (shop_id, email, password_hash, name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (lower(regexp_replace(email, '^[[:space:]]+|[[:space:]]+$', '', 'g'))) DO NOTHING RETURNING id`,
      [shop.id, email, passwordHash, ownerName]);
    if (!account.rowCount) throw new AppError("An operator account already uses this email. Sign in or contact your administrator.", 409);
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

module.exports = { registrationMode, requiresRegistrationEmail, normalizeEmail, createInvitation, listInvitations,
  revokeInvitation, registerShop };
