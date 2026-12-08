require("dotenv").config({ quiet: true });

const pool = require("./db");

const testDbConnection = async () => {
  try {
    await pool.query("SELECT 1");
    console.log("PostgreSQL connection verified (SELECT 1).");
  } catch (error) {
    console.error("PostgreSQL connection failed:", error.code || error.name);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
};

testDbConnection();
