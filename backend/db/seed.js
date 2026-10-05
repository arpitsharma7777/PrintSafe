require("dotenv").config();
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const pool = require("../src/config/db");
const logger = require("../src/utils/logger");

const seed = async () => {
  try {
    logger.info("Starting database seeding...");

    const insertShopQuery = `
      INSERT INTO shops (name, slug, phone, address, is_active, settings)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      ON CONFLICT (slug) DO NOTHING
      RETURNING id, name, slug, is_active;
    `;

    const result = await pool.query(insertShopQuery, [
      "ABC Digital Prints",
      "abc-digital-prints",
      "+1-555-0199",
      "123 Main St, Metro City",
      true,
      JSON.stringify({ preferredPrinter: null }),
    ]);

    if (result.rows.length > 0) {
      logger.info("Seeded shop: " + result.rows[0].name + " (" + result.rows[0].slug + ")");
    } else {
      logger.info("Shop 'abc-digital-prints' already exists. Seeding skipped.");
    }

    const shopResult = await pool.query(
      `SELECT id FROM shops WHERE slug = 'abc-digital-prints' LIMIT 1`
    );
    const shopId = shopResult.rows[0]?.id;

    if (shopId) {
      const operatorEmail = (process.env.OPERATOR_EMAIL || "operator@example.com").toLowerCase();
      const operatorPassword = process.env.OPERATOR_PASSWORD || "change-me";
      const passwordHash = await bcrypt.hash(operatorPassword, 10);

      const operatorResult = await pool.query(
        `
          INSERT INTO operators (shop_id, email, password_hash, name, is_active)
          VALUES ($1, $2, $3, $4, true)
          ON CONFLICT (email) DO NOTHING
          RETURNING id, email;
        `,
        [shopId, operatorEmail, passwordHash, "Shop Operator"]
      );

      if (operatorResult.rows.length > 0) {
        logger.info("Seeded operator: " + operatorResult.rows[0].email);
      } else {
        logger.info("Operator '" + operatorEmail + "' already exists.");
      }
    }
  } catch (err) {
    logger.error(err, "Database seeding failed");
    process.exit(1);
  } finally {
    await pool.end();
  }
};

seed();
