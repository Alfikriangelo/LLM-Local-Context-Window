import { pool } from "@/lib/db";
import { connection, NextRequest } from "next/server";

function isValidDate(value: string | null): value is string {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
}

function numericRow(row: Record<string, unknown>) {
    return Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
            key,
            typeof value === "string" && value.trim() !== "" &&
                !Number.isNaN(Number(value))
                ? Number(value)
                : value,
        ])
    );
}

export async function GET(request: NextRequest) {
    // Read at request time; this route must not be prerendered.
    await connection();

    try {
        const params = request.nextUrl.searchParams;
        const all = params.get("all") === "true";
        const fromParam = params.get("from");
        const toParam = params.get("to");

        let from: string | null = null;
        let to: string | null = null;

        if (!all) {
            if (fromParam || toParam) {
                if (!isValidDate(fromParam) || !isValidDate(toParam)) {
                    return Response.json(
                        { error: "Invalid date range. Use YYYY-MM-DD." },
                        { status: 400 }
                    );
                }

                if (fromParam > toParam) {
                    return Response.json(
                        { error: "Start date must not be after end date." },
                        { status: 400 }
                    );
                }

                from = fromParam;
                to = toParam;
            }
        }

        const dateFilter = all
            ? ""
            : from
                ? "WHERE usage_date BETWEEN $1::date AND $2::date"
                : "WHERE usage_date >= CURRENT_DATE - INTERVAL '29 days'";

        const eventDateFilter = all
            ? ""
            : from
                ? "WHERE (ue.occurred_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN $1::date AND $2::date"
                : "WHERE (ue.occurred_at AT TIME ZONE 'Asia/Jakarta')::date >= CURRENT_DATE - INTERVAL '29 days'";

        const queryParams = from && to ? [from, to] : [];

        const [summary, daily, models, projects] = await Promise.all([
            pool.query(
                `
          SELECT
            COALESCE(SUM(request_count), 0) AS requests,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
            COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
            COALESCE(SUM(total_cost), 0) AS total_cost
          FROM v_daily_usage
          ${dateFilter}
        `,
                queryParams
            ),

            pool.query(
                `
          SELECT
            usage_date,
            SUM(request_count) AS requests,
            SUM(input_tokens) AS input_tokens,
            SUM(output_tokens) AS output_tokens
          FROM v_daily_usage
          ${dateFilter}
          GROUP BY usage_date
          ORDER BY usage_date
        `,
                queryParams
            ),

            pool.query(
                `
          SELECT
            provider_id,
            model_id,
            SUM(request_count) AS request_count,
            SUM(input_tokens) AS input_tokens,
            SUM(output_tokens) AS output_tokens,
            SUM(cache_read_tokens) AS cache_read_tokens,
            SUM(total_cost) AS total_cost
          FROM v_daily_usage
          ${dateFilter}
          GROUP BY provider_id, model_id
          ORDER BY SUM(input_tokens + output_tokens) DESC
          LIMIT 8
        `,
                queryParams
            ),

            pool.query(
                `
          SELECT
            p.id AS project_id,
            p.directory,
            COUNT(ue.id) AS request_count,
            COALESCE(SUM(ue.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(ue.output_tokens), 0) AS output_tokens,
            COALESCE(SUM(ue.cost), 0) AS total_cost
          FROM usage_events ue
          LEFT JOIN projects p ON p.id = ue.project_id
          ${eventDateFilter}
          GROUP BY p.id, p.directory
          ORDER BY
            COALESCE(SUM(ue.input_tokens), 0) +
            COALESCE(SUM(ue.output_tokens), 0) DESC
          LIMIT 8
        `,
                queryParams
            ),
        ]);

        return Response.json({
            period: {
                from: from ?? (all ? null : "last-30-days"),
                to: to ?? (all ? null : "today"),
                all,
            },
            summary: numericRow(summary.rows[0]),
            daily: daily.rows.map(numericRow),
            models: models.rows.map(numericRow),
            projects: projects.rows.map(numericRow),
        });
    } catch (error) {
        console.error("Overview API error:", error);

        return Response.json(
            { error: "Failed to load analytics data" },
            { status: 500 }
        );
    }
}