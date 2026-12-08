require("dotenv").config();
const pool = require("../src/config/db");
const logger = require("../src/utils/logger");

const verify = async () => {
  try {
    logger.info("Executing database verification query...");

    const countQuery = "SELECT COUNT(*) FROM shops;";
    const countResult = await pool.query(countQuery);
    const totalShops = countResult.rows[0].count;

    const listQuery = "SELECT name, slug, is_active, created_at, updated_at FROM shops ORDER BY created_at ASC;";
    const listResult = await pool.query(listQuery);

    // Verify sessions count and sessions with null shop_id
    const totalSessionsRes = await pool.query("SELECT COUNT(*) FROM sessions;");
    const totalSessions = totalSessionsRes.rows[0].count;

    const nullShopSessionsRes = await pool.query("SELECT COUNT(*) FROM sessions WHERE shop_id IS NULL;");
    const nullShopSessions = nullShopSessionsRes.rows[0].count;

    // Verify session foreign key integrity
    const mappedSessionsRes = await pool.query(`
      SELECT s.id as session_id, sh.name as shop_name 
      FROM sessions s 
      JOIN shops sh ON s.shop_id = sh.id;
    `);

    console.log("\n================ DATABASE SHAPE VERIFICATION ================");
    console.log(`Total Shops Found: ${totalShops}`);
    console.log(`Total Sessions Found: ${totalSessions}`);
    console.log(`Sessions with NULL shop_id: ${nullShopSessions} (Expected: 0)\n`);
    
    if (listResult.rows.length > 0) {
      console.log(String("").padEnd(70, "-"));
      console.log(
        "Shop Name".padEnd(25) + 
        " | " + "Slug".padEnd(25) + 
        " | " + "Is Active".padEnd(10)
      );
      console.log(String("").padEnd(70, "-"));
      
      listResult.rows.forEach(shop => {
        console.log(
          shop.name.padEnd(25) + 
          " | " + shop.slug.padEnd(25) + 
          " | " + String(shop.is_active).padEnd(10)
        );
      });
      console.log(String("").padEnd(70, "-"));
    } else {
      console.log("No shops registered in the database.");
    }

    if (mappedSessionsRes.rows.length > 0) {
      console.log("\nActive Session -> Shop Mappings:");
      console.log(String("").padEnd(70, "-"));
      mappedSessionsRes.rows.slice(0, 5).forEach(mapping => {
        console.log(`Session #${mapping.session_id.substring(0, 8)}... -> Mapped to: ${mapping.shop_name}`);
      });
      if (mappedSessionsRes.rows.length > 5) {
        console.log(`... and ${mappedSessionsRes.rows.length - 5} more sessions.`);
      }
      console.log(String("").padEnd(70, "-"));
    }
    console.log("=============================================================\n");

  } catch (err) {
    logger.error(err, "Verification query failed");
    process.exit(1);
  } finally {
    await pool.end();
  }
};

verify();
