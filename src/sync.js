import { pool } from "./database/pool.js";
import { runIncrementalSync } from "./collectors/ingest.js";

async function main() {
  try {
    await runIncrementalSync();
  } catch (error) {
    console.error("[Analytics] Sync failed:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();