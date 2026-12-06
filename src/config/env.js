import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

loadEnv({ path: path.join(projectRoot, ".env"), quiet: true });

function required(name) {
  const value = process.env[name];

  if (!value || !value.trim()) {
    throw new Error(`Environment variable ${name} is required`);
  }

  return value.trim();
}

const port = Number(process.env.DB_PORT ?? 5433);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("DB_PORT must be a valid port number");
}

const sslValue = (process.env.DB_SSL ?? "false").toLowerCase();

if (!["true", "false"].includes(sslValue)) {
  throw new Error("DB_SSL must be true or false");
}

export const env = Object.freeze({
  database: {
    host: required("DB_HOST"),
    port,
    name: required("DB_NAME"),
    user: required("DB_USER"),
    password: process.env.DB_PASSWORD || undefined,
    ssl: sslValue === "true",
  },
});
