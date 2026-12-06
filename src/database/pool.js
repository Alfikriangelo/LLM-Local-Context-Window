import pg from "pg";
import { env } from "../config/env.js";

const { Pool } = pg;

export const pool = new Pool({
  host: env.database.host,
  port: env.database.port,
  database: env.database.name,
  user: env.database.user,
  password: env.database.password,
  ssl: env.database.ssl ? { rejectUnauthorized: true } : false,

  max: 3,
  min: 0,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
  query_timeout: 12000,
});

pool.on("error", (error) => {
  console.error("[Database] Unexpected pool error:", error.message);
});

export async function checkDatabaseConnection() {
  const result = await pool.query(`
    SELECT
      current_database() AS database,
      current_user AS username,
      version() AS version,
      NOW() AS checked_at
  `);

  return result.rows[0];
}
