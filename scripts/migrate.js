import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "../src/database/pool.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "migrations");

async function main() {
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();

  if (!files.length) {
    console.log("[Migrate] No migrations found.");
    return;
  }

  for (const file of files) {
    const sql = await readFile(path.join(migrationsDir, file), "utf8");

    process.stdout.write(`[Migrate] ${file} ... `);
    await pool.query(sql);
    console.log("ok");
  }

  console.log(`[Migrate] Applied ${files.length} migration files.`);
}

main()
  .catch((error) => {
    console.error("\n[Migrate] Failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
