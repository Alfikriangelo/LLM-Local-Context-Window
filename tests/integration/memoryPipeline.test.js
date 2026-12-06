import assert from "node:assert/strict";
import { after, test } from "node:test";
import { pool } from "../../src/database/pool.js";
import { processCandidatePayload } from "../../src/memory/promoteCandidates.js";

let databaseReady = false;
let databaseError = null;

try {
  await pool.query("SELECT 1");
  databaseReady = true;
} catch (error) {
  databaseError = error.message;
}

const skip = databaseReady
  ? false
  : `database unavailable: ${databaseError}`;

function candidate(overrides) {
  return {
    id: "cand_test_1",
    contentHash: "hash-test-1",
    category: "issue",
    title: "Upload validation rejects valid image files",
    content:
      "The upload endpoint rejects valid image files because the MIME check runs before the extension check. This affects PNG and JPEG uploads.",
    confidence: 0.7,
    importance: 4,
    verification: "user_stated",
    candidateType: "user_intent",
    signals: ["user_message"],
    evidence: [
      {
        messageId: "message-1",
        role: "user",
        part: "text",
        quote: "Upload validation rejects valid image files",
      },
    ],
    ...overrides,
  };
}

test("promotion pipeline inserts, merges near-duplicates, filters quality, and supersedes", { skip }, async () => {
  const client = await pool.connect();
  const suffix = `${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const projectId = `test-project-${suffix}`;
  const sessionId = `test-session-${suffix}`;

  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO projects (id, directory) VALUES ($1, $2)",
      [projectId, `C:/tmp/${suffix}`]
    );
    await client.query(
      "INSERT INTO sessions (id, project_id, title) VALUES ($1, $2, $3)",
      [sessionId, projectId, "Synthetic integration session"]
    );

    for (const [messageId, type, text] of [
      ["message-1", "user", "Upload validation rejects valid image files"],
      ["message-2", "assistant", "The MIME check runs before the extension check."],
      ["message-3", "user", "Please check pagination duplicate rows"],
    ]) {
      await client.query(
        `INSERT INTO context_messages
           (session_id, message_id, project_id, message_type, content, content_text)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [
          sessionId,
          messageId,
          projectId,
          type,
          JSON.stringify([{ type: "text", text }]),
          text,
        ]
      );
    }

    const options = {
      apply: true,
      refreshTitles: false,
      supersedes: null,
      ids: [],
      categories: [],
      minConfidence: 0.55,
      minQuality: 0.25,
      dedupeMode: "merge",
      dedupeThreshold: 0.9,
      limit: 0,
      skipUnverified: false,
    };
    const state = { projects: new Map() };

    const first = await processCandidatePayload(
      client,
      {
        projectId,
        session: { id: sessionId },
        candidates: [candidate({})],
      },
      options,
      state
    );

    assert.equal(first.results[0].action, "inserted");
    assert.equal(first.results[0].sources, 1);

    const firstMemoryId = first.results[0].memoryId;
    const countAfterFirst = await client.query(
      "SELECT count(*)::int AS total FROM project_memories WHERE project_id = $1 AND status = 'active'",
      [projectId]
    );

    assert.equal(countAfterFirst.rows[0].total, 1);

    const second = await processCandidatePayload(
      client,
      {
        projectId,
        session: { id: sessionId },
        candidates: [
          candidate({
            id: "cand_test_2",
            contentHash: "hash-test-2",
            content:
              "The upload endpoint rejects valid image files because the MIME check runs before the extension check. This affects PNG and JPEG uploads. Retry handling is also missing.",
            evidence: [
              {
                messageId: "message-2",
                role: "assistant",
                part: "text",
                quote: "The MIME check runs before the extension check.",
              },
            ],
          }),
        ],
      },
      options,
      state
    );

    assert.equal(second.results[0].action, "merged");
    assert.equal(second.results[0].memoryId, firstMemoryId);
    assert.equal(second.results[0].sources, 1);

    const countAfterMerge = await client.query(
      "SELECT count(*)::int AS total FROM project_memories WHERE project_id = $1 AND status = 'active'",
      [projectId]
    );
    const sourcesAfterMerge = await client.query(
      "SELECT count(*)::int AS total FROM project_memory_sources WHERE memory_id = $1",
      [firstMemoryId]
    );

    assert.equal(countAfterMerge.rows[0].total, 1);
    assert.equal(sourcesAfterMerge.rows[0].total, 2);

    const lowQuality = await processCandidatePayload(
      client,
      {
        projectId,
        session: { id: sessionId },
        candidates: [
          candidate({
            id: "cand_test_3",
            contentHash: "hash-test-3",
            title: "Tool edit failed: lanjutkan",
            content: "Tool edit failed: lanjutkan",
            verification: "unverified",
            confidence: 0.4,
            importance: 2,
            evidence: [
              {
                messageId: "message-3",
                role: "user",
                part: "text",
                quote: "lanjutkan",
              },
            ],
          }),
        ],
      },
      options,
      state
    );

    assert.equal(lowQuality.results[0].action, "skipped");
    assert.ok(lowQuality.results[0].reasons.includes("low_quality"));

    const supersede = await processCandidatePayload(
      client,
      {
        projectId,
        session: { id: sessionId },
        candidates: [
          candidate({
            id: "cand_test_4",
            contentHash: "hash-test-4",
            title: "Pagination returns duplicate rows",
            content:
              "The pagination query returns duplicate rows because the ORDER BY column is not unique across pages.",
            evidence: [
              {
                messageId: "message-3",
                role: "user",
                part: "text",
                quote: "Please check pagination duplicate rows",
              },
            ],
          }),
        ],
      },
      { ...options, supersedes: String(firstMemoryId) },
      state
    );

    assert.equal(supersede.results[0].action, "inserted");

    const statuses = await client.query(
      "SELECT id, status FROM project_memories WHERE id = $1::bigint",
      [firstMemoryId]
    );

    assert.equal(statuses.rows[0].status, "superseded");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
});

after(async () => {
  await pool.end().catch(() => {});
});
