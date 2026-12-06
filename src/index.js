import { pool, checkDatabaseConnection } from "./database/pool.js";

async function main() {
  try {
    console.log("[Analytics] Checking database connection...");

    const database = await checkDatabaseConnection();

    console.log("[Analytics] Database connected successfully");
    console.log({
      database: database.database,
      username: database.username,
      version: database.version,
      checkedAt: database.checked_at,
    });
  } catch (error) {
    console.error("[Analytics] Database connection failed:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
