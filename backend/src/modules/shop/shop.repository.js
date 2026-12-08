const pool = require("../../config/db");

const SHOP_COLUMNS = `
  id,
  name,
  slug,
  phone,
  address,
  is_active,
  settings,
  created_at,
  updated_at
`;

const createShop = async ({ name, slug, phone, address, is_active = true, settings = {} }) => {
  const query = `
    INSERT INTO shops (name, slug, phone, address, is_active, settings, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
    RETURNING ${SHOP_COLUMNS};
  `;
  const result = await pool.query(query, [
    name,
    slug,
    phone,
    address,
    is_active,
    JSON.stringify(settings || {}),
  ]);
  return result.rows[0];
};

const findShopBySlug = async (slug) => {
  const query = `
    SELECT ${SHOP_COLUMNS}
    FROM shops
    WHERE slug = $1;
  `;
  const result = await pool.query(query, [slug]);
  return result.rows[0] || null;
};

const findShopById = async (id) => {
  const query = `
    SELECT ${SHOP_COLUMNS}
    FROM shops
    WHERE id = $1;
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

const updateShopProfile = async (shopId, { name, phone, address }) => {
  const query = `
    UPDATE shops
    SET
      name = COALESCE($2, name),
      phone = COALESCE($3, phone),
      address = COALESCE($4, address),
      updated_at = NOW()
    WHERE id = $1
    RETURNING ${SHOP_COLUMNS};
  `;
  const result = await pool.query(query, [shopId, name ?? null, phone ?? null, address ?? null]);
  return result.rows[0] || null;
};

const updateShopSettings = async (shopId, settingsPatch) => {
  const query = `
    UPDATE shops
    SET
      settings = COALESCE(settings, '{}'::jsonb) || $2::jsonb,
      updated_at = NOW()
    WHERE id = $1
    RETURNING ${SHOP_COLUMNS};
  `;
  const result = await pool.query(query, [shopId, JSON.stringify(settingsPatch || {})]);
  return result.rows[0] || null;
};

module.exports = {
  createShop,
  findShopBySlug,
  findShopById,
  updateShopProfile,
  updateShopSettings,
};
