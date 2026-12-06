import { pool } from "@/lib/db";
import { connection, NextRequest } from "next/server";

type MemoryRow = {
  id: string;
  project_id: string;
  category: string;
  title: string;
  content: string;
  confidence: number;
  importance: number;
  status: string;
  content_hash: string;
  metadata: unknown;
  valid_from: string | null;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
  source_count: number;
};

export async function GET(request: NextRequest) {
  await connection();

  try {
    const params = request.nextUrl.searchParams;
    const project = params.get("project") || null;
    const category = params.get("category") || null;
    const status = params.get("status") || "active";
    const search = params.get("search") || null;
    const minConfidence = Number(params.get("min-confidence") ?? 0);
    const limit = Math.max(
      1,
      Math.min(100, Number(params.get("limit") ?? 50))
    );
    const offset = Math.max(0, Number(params.get("offset") ?? 0));

    const values: unknown[] = [];
    const conditions: string[] = [];

    values.push(status);
    conditions.push(`m.status = $${values.length}`);

    if (project) {
      values.push(project);
      conditions.push(`m.project_id = $${values.length}`);
    }

    if (category) {
      values.push(category);
      conditions.push(`m.category = $${values.length}`);
    }

    if (minConfidence > 0) {
      values.push(minConfidence);
      conditions.push(`m.confidence >= $${values.length}`);
    }

    if (search) {
      values.push(`%${search}%`);
      conditions.push(
        `(m.title ILIKE $${values.length} OR m.content ILIKE $${values.length})`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const countResult = await pool.query(
      `SELECT count(*) AS total FROM project_memories m ${where}`,
      values
    );
    const total = Number(countResult.rows[0].total);

    const dataValues = [...values];
    dataValues.push(limit, offset);

    const result = await pool.query<MemoryRow>(
      `SELECT
        m.id,
        m.project_id,
        m.category,
        m.title,
        m.content,
        m.confidence,
        m.importance,
        m.status,
        m.content_hash,
        m.metadata,
        m.valid_from,
        m.valid_until,
        m.created_at,
        m.updated_at,
        (
          SELECT count(*)
          FROM project_memory_sources s
          WHERE s.memory_id = m.id
        ) AS source_count
       FROM project_memories m
       ${where}
       ORDER BY m.updated_at DESC
       LIMIT $${dataValues.length - 1}
       OFFSET $${dataValues.length}`,
      dataValues
    );

    const projectsResult = await pool.query(
      `SELECT DISTINCT p.id, p.directory
       FROM projects p
       JOIN project_memories m ON m.project_id = p.id
       ${where}
       ORDER BY p.directory`,
      values
    );

    const categoriesResult = await pool.query(
      `SELECT DISTINCT m.category
       FROM project_memories m
       ${where}
       ORDER BY m.category`,
      values
    );

    return Response.json({
      total,
      limit,
      offset,
      count: result.rows.length,
      items: result.rows,
      filters: {
        projects: projectsResult.rows,
        categories: categoriesResult.rows,
      },
    });
  } catch (error) {
    console.error("Memories API error:", error);
    return Response.json(
      { error: "Failed to load memories" },
      { status: 500 }
    );
  }
}
