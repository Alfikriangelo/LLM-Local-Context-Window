
import { pool } from "@/lib/db";

export async function GET() {
    try {
        const result = await pool.query(`
      SELECT
        current_database() AS database,
        current_user AS database_user,
        (SELECT COUNT(*) FROM usage_events) AS total_requests,
        (SELECT COUNT(*) FROM sessions) AS total_sessions,
        (SELECT COUNT(*) FROM projects) AS total_projects
    `);

        return Response.json({
            status: "connected",
            data: result.rows[0],
        });
    } catch (error) {
        console.error("Database health check failed:", error);

        return Response.json(
            { status: "error", message: "Database connection failed" },
            { status: 500 }
        );
    }
}
