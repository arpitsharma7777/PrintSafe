const { createHash } = require("node:crypto");
const pool = require("../../config/db");
const { verifyOperatorToken } = require("../../config/auth");

function verifyOperatorSession(token) {
  const claims = verifyOperatorToken(token);
  const signature = Buffer.from(token.split(".")[2], "base64url");
  const digest = createHash("sha256").update(signature).digest("hex");
  return { operatorId: claims.sub, expiresAt: claims.exp * 1000, digest };
}

async function loadSessionOperator(operatorId, digest) {
  const { rows } = await pool.query(
    `SELECT id, shop_id, email, name, is_active FROM operators
     WHERE id = $1 AND NOT EXISTS (
       SELECT 1 FROM operator_session_revocations WHERE token_digest = decode($2, 'hex')
     )`,
    [operatorId, digest],
  );
  return rows[0];
}

async function revokeOperatorSessions(tokens) {
  const revoked = new Map();
  for (const token of new Set(tokens.filter(Boolean))) {
    let session;
    try {
      session = verifyOperatorSession(token);
    } catch {
      continue;
    }
    revoked.set(session.digest, session.expiresAt);
  }
  if (revoked.size === 0) return [];
  await pool.query(
    `WITH expired AS (
       DELETE FROM operator_session_revocations WHERE token_digest IN (
         SELECT token_digest FROM operator_session_revocations
         WHERE expires_at < clock_timestamp() - INTERVAL '1 minute'
         ORDER BY expires_at LIMIT 128
       )
     )
     INSERT INTO operator_session_revocations (token_digest, expires_at)
     SELECT decode(digest, 'hex'), to_timestamp(expires_ms / 1000)
     FROM unnest($1::text[], $2::bigint[]) AS tokens(digest, expires_ms)
     ON CONFLICT (token_digest) DO NOTHING`,
    [[...revoked.keys()], [...revoked.values()]],
  );
  return [...revoked.keys()];
}

module.exports = { verifyOperatorSession, loadSessionOperator, revokeOperatorSessions };
