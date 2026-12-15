const { createHash, randomBytes } = require("node:crypto");
const pool = require("../../config/db");
const AppError = require("../../utils/AppError");
const { digest, isKey } = require("./windowsHelperProtocol");

const invalidCode = () => new AppError("This pairing code is invalid, expired, or already used. Generate a new code in PrintSafe.", 400);
const hashCode = code => createHash("sha256").update(code).digest("hex");
const isCode = code => typeof code === "string" && code.length === 22 && /^[A-Za-z0-9_-]+$/.test(code);

async function createCode(operator) {
  const code = randomBytes(16).toString("base64url");
  const { rows: [ticket] } = await pool.query(
    `INSERT INTO windows_print_pairing_codes (operator_id, shop_id, code_digest, expires_at)
     SELECT o.id, s.id, $3, clock_timestamp() + interval '5 minutes'
     FROM operators o JOIN shops s ON s.id = o.shop_id
     WHERE o.id = $1 AND o.shop_id = $2 AND o.is_active AND s.is_active
     ON CONFLICT (operator_id) DO UPDATE SET shop_id = EXCLUDED.shop_id,
       code_digest = EXCLUDED.code_digest, expires_at = EXCLUDED.expires_at
     RETURNING expires_at AS "expiresAt"`, [operator.id, operator.shop_id, hashCode(code)]);
  if (!ticket) throw new AppError("Shop pairing is unavailable.", 403);
  return { code, ...ticket, validForSeconds: 300 };
}

async function redeemCode(code, token) {
  if (!isCode(code) || !isKey(token)) {
    throw invalidCode();
  }
  // Deletion and credential binding are one atomic statement. A racing request cannot reuse the ticket.
  const { rows: [shop] } = await pool.query(
    `WITH ticket AS (
       DELETE FROM windows_print_pairing_codes c USING operators o, shops s
       WHERE c.code_digest = $1 AND c.expires_at > clock_timestamp()
         AND o.id = c.operator_id AND o.shop_id = c.shop_id AND o.is_active
         AND s.id = c.shop_id AND s.is_active
       RETURNING c.operator_id AS id, c.shop_id, s.slug, s.name
     ), device AS (
       INSERT INTO windows_print_helpers (operator_id, pairing_digest, expires_at)
       SELECT id, $2, clock_timestamp() + interval '30 days' FROM ticket
       ON CONFLICT (operator_id) DO UPDATE SET pairing_digest = EXCLUDED.pairing_digest,
         expires_at = EXCLUDED.expires_at, last_seen = NULL, printers = '[]'
       RETURNING operator_id
     )
     SELECT id, shop_id, slug, name FROM ticket JOIN device ON device.operator_id = ticket.id`, [hashCode(code), digest(token)]);
  if (!shop) throw invalidCode();
  return shop;
}

async function revokePairing(operatorId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM windows_print_pairing_codes WHERE operator_id = $1", [operatorId]);
    await client.query("DELETE FROM windows_print_helpers WHERE operator_id = $1", [operatorId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function cancelPendingPairing(code, token) {
  if (!isCode(code) || !isKey(token)) throw invalidCode();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Match redemption's lock order. If redemption is racing, remove either the unused code
    // or the device created by that request, before confirming the disconnect.
    await client.query("DELETE FROM windows_print_pairing_codes WHERE code_digest=$1", [hashCode(code)]);
    const operator = await revokeCredential(token, client);
    await client.query("COMMIT");
    return operator;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function revokeCredential(token, db = pool) {
  if (!isKey(token)) throw new AppError("Windows helper pairing required.", 401);
  const { rows: [operator] } = await db.query(
    `DELETE FROM windows_print_helpers h USING operators o
     WHERE h.pairing_digest=$1 AND o.id=h.operator_id RETURNING o.id, o.shop_id`, [digest(token)]);
  return operator;
}

module.exports = { createCode, redeemCode, revokePairing, revokeCredential, cancelPendingPairing };
