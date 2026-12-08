require("dotenv").config();

const pool = require("../../config/db");
const { createSession } = require("./session.model");

const testCreateSession = async () => {
  try {
    // 1. Fetch test shop ID
    const shopResult = await pool.query("SELECT id FROM shops WHERE slug = 'abc-digital-prints' LIMIT 1;");
    if (shopResult.rows.length === 0) {
      throw new Error("Test shop 'abc-digital-prints' not found in database. Run db:seed first.");
    }
    const shopId = shopResult.rows[0].id;

    // 2. Create session with shopId
    const session = await createSession(shopId);
    console.log("Session created successfully with shop ownership:", session);
  } catch (error) {
    console.error("Failed to create session:", error.message);
  } finally {
    await pool.end();
  }
};

testCreateSession();
