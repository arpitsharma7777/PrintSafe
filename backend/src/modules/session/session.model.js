const pool = require("../../config/db");
const env = require("../../config/env");

const createSession = async (shopId) => {
  const query = `
    INSERT INTO sessions (shop_id, expires_at)
    VALUES ($1, NOW() + ($2::int * INTERVAL '1 minute'))
    RETURNING id, shop_id, status, expires_at, created_at;
  `;

  const values = [shopId, env.sessionTtlMinutes];

  const result = await pool.query(query, values);

  return result.rows[0];
};

const findSessionById = async (sessionId) => {
  const query = `
    SELECT id, shop_id, status, expires_at, closed_at, created_at, updated_at
    FROM sessions
    WHERE id = $1;
  `;

  const values = [sessionId];

  const result = await pool.query(query, values);

  return result.rows[0] || null;
};

module.exports = {
  createSession,
  findSessionById,
};

