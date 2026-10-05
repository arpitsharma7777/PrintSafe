require("dotenv").config();
const fs = require("fs");
const path = require("path");
const pool = require("../src/config/db");
const logger = require("../src/utils/logger");

const migrate = async () => {
  try {
    logger.info("Initializing database migrations...");

    // 1. Create migration schema table if not exists
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 2. Read migrations directory
    const migrationsDir = path.join(__dirname, "migrations");
    const files = fs.readdirSync(migrationsDir)
      .filter(file => file.endsWith(".sql"))
      .sort();

    // 3. Check if we need to seed the baseline migration (001)
    // If the 'sessions' table already exists, mark 001 as already executed.
    const checkTableResult = await pool.query(`
      SELECT EXISTS (
        SELECT FROM pg_tables 
        WHERE schemaname = 'public' 
        AND tablename = 'sessions'
      );
    `);
    
    if (checkTableResult.rows[0].exists) {
      await pool.query(`
        INSERT INTO schema_migrations (filename) 
        VALUES ('001_create_sessions_and_jobs.sql')
        ON CONFLICT DO NOTHING;
      `);
      logger.info("Database baseline detected. Marked 001_create_sessions_and_jobs.sql as executed.");
    }

    // 4. Get already executed migrations
    const { rows } = await pool.query("SELECT filename FROM schema_migrations");
    const executedFiles = new Set(rows.map(r => r.filename));

    // 5. Run pending migrations
    for (const file of files) {
      if (!executedFiles.has(file)) {
        logger.info(`Running migration: ${file}`);
        const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
        
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
          await client.query("COMMIT");
          logger.info(`Successfully executed migration: ${file}`);
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      }
    }
    logger.info("All database migrations are successfully applied.");
  } catch (err) {
    logger.error(err, "Database migration failed");
    process.exit(1);
  } finally {
    await pool.end();
  }
};

migrate();
