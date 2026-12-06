import { pool } from "@/lib/db";
import { connection, NextRequest } from "next/server";

type SourceRow = {
  id: string;
  memory_id: string;
  context_message_id: string;
  source_role: string;
  created_at: string;
  session_id: string | null;
  session_title: string | null;
  message_id: string | null;
  message_type: string | null;
  content_text: string | null;
  content: unknown | null;
};

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connection();

  try {
    const { id } = await params;
    const memoryId = Number(id);

    if (!Number.isFinite(memoryId)) {
      return Response.json({ error: "Invalid memory id" }, { status: 400 });
    }

    const memoryResult = await pool.query(
      `SELECT
        m.id,
        m.project_id,
        p.directory AS project_directory,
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
        m.updated_at
       FROM project_memories m
       LEFT JOIN projects p ON p.id = m.project_id
       WHERE m.id = $1`,
      [memoryId]
    );

    if (!memoryResult.rowCount) {
      return Response.json({ error: "Memory not found" }, { status: 404 });
    }

    const memory = memoryResult.rows[0];

    const sourcesResult = await pool.query<SourceRow>(
      `SELECT
        s.id,
        s.memory_id,
        s.context_message_id,
        s.source_role,
        s.created_at,
        cm.session_id,
        cm.message_id,
        cm.message_type,
        cm.content_text,
        cm.content,
        ses.title AS session_title
       FROM project_memory_sources s
       JOIN context_messages cm ON cm.id = s.context_message_id
       LEFT JOIN sessions ses ON ses.id = cm.session_id
       WHERE s.memory_id = $1
       ORDER BY s.created_at ASC`,
      [memoryId]
    );

    return Response.json({
      memory,
      sources: sourcesResult.rows,
      sourceCount: sourcesResult.rows.length,
    });
  } catch (error) {
    console.error("Memory detail API error:", error);
    return Response.json(
      { error: "Failed to load memory detail" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  await connection();

  try {
    const { id } = await params;
    const memoryId = Number(id);

    if (!Number.isFinite(memoryId)) {
      return Response.json({ error: "Invalid memory id" }, { status: 400 });
    }

    const body = await request.json();
    const { status, metadata } = body;

    if (status && !["active", "superseded", "archived"].includes(status)) {
      return Response.json({ error: "Invalid status" }, { status: 400 });
    }

    const now = new Date().toISOString();
    const updateParts: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    if (status) {
      updateParts.push(`status = $${paramIndex++}`);
      values.push(status);

      if (status === "superseded") {
        updateParts.push(`valid_until = $${paramIndex++}`);
        values.push(now);
      }
    }

    if (metadata !== undefined) {
      updateParts.push(`metadata = $${paramIndex++}`);
      values.push(JSON.stringify(metadata));
    }

    updateParts.push(`updated_at = $${paramIndex++}`);
    values.push(now);

    values.push(memoryId);

    const result = await pool.query(
      `UPDATE project_memories
       SET ${updateParts.join(", ")}
       WHERE id = $${paramIndex}
       RETURNING id, status, updated_at`,
      values
    );

    if (!result.rowCount) {
      return Response.json({ error: "Memory not found" }, { status: 404 });
    }

    return Response.json({ ok: true, memory: result.rows[0] });
  } catch (error) {
    console.error("Memory patch API error:", error);
    return Response.json(
      { error: "Failed to update memory" },
      { status: 500 }
    );
  }
}
