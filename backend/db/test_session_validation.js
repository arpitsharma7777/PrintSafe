require("dotenv").config();
const pool = require("../src/config/db");
const { createSession } = require("../src/modules/session/session.service");
const { createShop } = require("../src/modules/shop/shop.service");
const logger = require("../src/utils/logger");

const testValidation = async () => {
  try {
    logger.info("Starting E2E Session Validation Tests...");

    // 1. Fetch the active seeded shop
    const shopResult = await pool.query("SELECT id FROM shops WHERE slug = 'abc-digital-prints' LIMIT 1;");
    const activeShopId = shopResult.rows[0].id;

    // Test Case 1: Session creation succeeds for active shop
    logger.info("Test Case 1: Active Shop Session Creation");
    const activeSession = await createSession(activeShopId);
    console.log("🟢 SUCCESS: Active shop session created:", activeSession.id);

    // Test Case 2: Session creation fails for non-existent shop ID
    logger.info("Test Case 2: Non-existent Shop Session Creation");
    const fakeShopId = "00000000-0000-0000-0000-000000000000";
    try {
      await createSession(fakeShopId);
      console.log("🔴 FAIL: Allowed session creation for non-existent shop!");
    } catch (err) {
      console.log(`🟢 SUCCESS: Rejected non-existent shop. Error: ${err.message} (Status: ${err.statusCode})`);
    }

    // Test Case 3: Session creation fails for inactive shop ID
    logger.info("Test Case 3: Inactive Shop Session Creation");
    // Create a temporary inactive shop
    const inactiveShop = await createShop({
      name: "Temporary Inactive Prints",
      slug: "temp-inactive-prints",
      phone: "123",
      address: "Address",
      is_active: false
    });
    
    try {
      await createSession(inactiveShop.id);
      console.log("🔴 FAIL: Allowed session creation for inactive shop!");
    } catch (err) {
      console.log(`🟢 SUCCESS: Rejected inactive shop. Error: ${err.message} (Status: ${err.statusCode})`);
    }

    // Clean up temporary shop
    await pool.query("DELETE FROM shops WHERE id = $1", [inactiveShop.id]);
    logger.info("Cleaned up temporary shop.");

  } catch (err) {
    logger.error(err, "Test suite execution crashed");
    process.exit(1);
  } finally {
    await pool.end();
  }
};

testValidation();
