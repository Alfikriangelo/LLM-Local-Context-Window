
import "server-only";
import { Pool } from "pg";

const globalForPg = globalThis as unknown as {
    pgPool?: Pool;
};

function createPool() {
    return new Pool({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT ?? 5433),
        database: process.env.DB_NAME,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD || undefined,
        max: 3,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
    });
}

export const pool = globalForPg.pgPool ?? createPool();

if (process.env.NODE_ENV !== "production") {
    globalForPg.pgPool = pool;
}
