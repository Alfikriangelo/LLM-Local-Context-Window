import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pool } from "../database/pool.js";
import { containsSecret } from "./redact.js";

const ALLOWED_CATEGORIES = new Set([
  "architecture",
  "technology",
  "convention",
  "decision",
  "implementation",
  "issue",
  "workflow",
  "general",
]);

const ALLOWED_VERIFICATIONS = new Set([
  "user_stated",
  "tool_observed",
  "unverified",
]);

function parseArgs(argv) {
  const args = {};

  for (let index = 0; index < argv.length; index++) {
    const current = argv[index];

    if (!current.startsWith("--")) continue;

    const key = current.slice(2);
    const next = argv[index + 1];

    if (next && !next.startsWith("--")) {
      args[key] = next;
      index++;
    } else {
      args[key] = true;
    }
  }

  return args;
}

function printUsage() {
  console.log(
    [
      "Usage: node src/memory/promoteCandidates.js --file <json|directory> [options]",
      "",
      "Options:",
      "  --ids <id,id>            Only promote these candidate IDs",
      "  --category <a,b>         Only these categories",
      "  --min-confidence <0-1>   Minimum confidence (default 0.55)",
      "  --limit <n>              Max candidates per file",
      "  --apply                  Write to database (default: dry-run)",
      "  --test-rollback          Apply then roll back (SQL validation)",
      "  --refresh-titles         Update title of duplicate memories",
      "  --skip-unverified        Skip candidates with verification=unverified",
      "  --supersedes <id>        Mark an existing active memory as superseded by this one",
      "  --quiet                  Hide per-candidate output",
    ].join("\n")
  );
}

function toList(value) {
  if (typeof value !== "string") return [];

  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function cleanText(value, maxLength = 4000) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

async function collectFiles(target) {
  const resolved = path.resolve(target);
  const info = await stat(resolved);

  if (info.isFile()) return [resolved];

  const entries = await readdir(resolved, { withFileTypes: true });

  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".json") &&
        !entry.name.startsWith("_")
    )
    .map((entry) => path.join(resolved, entry.name));
}

function validateCandidate(candidate, options) {
  const reasons = [];

  if (!candidate?.id) reasons.push("missing_id");
  if (!candidate?.contentHash) reasons.push("missing_content_hash");
  if (!ALLOWED_CATEGORIES.has(candidate?.category)) {
    reasons.push(`bad_category:${candidate?.category}`);
  }
  if (!ALLOWED_VERIFICATIONS.has(candidate?.verification)) {
    reasons.push(`bad_verification:${candidate?.verification}`);
  }
  if (!cleanText(candidate?.title)) reasons.push("empty_title");
  if (!cleanText(candidate?.content)) reasons.push("empty_content");
  if (!Array.isArray(candidate?.evidence) || !candidate.evidence.length) {
    reasons.push("no_evidence");
  }

  const confidence = Number(candidate?.confidence);

  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    reasons.push("bad_confidence");
  } else if (confidence < options.minConfidence) {
    reasons.push("below_min_confidence");
  }

  const importance = Number(candidate?.importance);

  if (!Number.isInteger(importance) || importance < 1 || importance > 5) {
    reasons.push("bad_importance");
  }

  if (options.ids.length && !options.ids.includes(candidate?.id)) {
    reasons.push("id_not_selected");
  }

  if (options.categories.length && !options.categories.includes(candidate?.category)) {
    reasons.push("category_not_selected");
  }

  if (options.skipUnverified && candidate?.verification === "unverified") {
    reasons.push("unverified_skipped");
  }

  if (
    containsSecret(candidate?.title) ||
    containsSecret(candidate?.content) ||
    (Array.isArray(candidate?.evidence) &&
      candidate.evidence.some((item) => containsSecret(item?.quote)))
  ) {
    reasons.push("secret_pattern");
  }

  return reasons;
}

async function loadSession(client, sessionId) {
  const result = await client.query(
    `SELECT s.id, s.title, s.project_id, p.directory
     FROM sessions s
     LEFT JOIN projects p ON p.id = s.project_id
     WHERE s.id = $1`,
    [sessionId]
  );

  return result.rows[0] ?? null;
}

async function resolveEvidence(client, sessionId, evidence) {
  const messageIds = [
    ...new Set(
      (Array.isArray(evidence) ? evidence : [])
        .map((item) => item?.messageId)
        .filter((value) => typeof value === "string" && value)
    ),
  ];

  if (!messageIds.length) return new Map();

  const result = await client.query(
    `SELECT id, message_id
     FROM context_messages
     WHERE session_id = $1 AND message_id = ANY($2::text[])`,
    [sessionId, messageIds]
  );

  return new Map(result.rows.map((row) => [row.message_id, String(row.id)]));
}

function buildSourceRole(evidence) {
  return evidence?.role === "user" ? "origin" : "supporting";
}

async function promoteCandidate(
  client,
  { candidate, session, evidenceMap, apply, refreshTitles, supersedes }
) {
  const title = cleanText(candidate.title, 300);
  const content = cleanText(candidate.content, 4000);

  const metadata = {
    candidateId: candidate.id,
    candidateType: candidate.candidateType ?? null,
    verification: candidate.verification,
    signals: Array.isArray(candidate.signals) ? candidate.signals : [],
    sessionId: session.id,
    sessionTitle: session.title ?? null,
    extractorVersion: 1,
    promotedAt: new Date().toISOString(),
  };

  let version = 1;

  if (!apply) {
    return {
      action: "would_insert",
      memoryId: null,
      sources: evidenceMap.size,
    };
  }

  // Jika ada --supersedes, ambil data memori lama untuk versioning.
  if (supersedes) {
    const old = await client.query(
      `SELECT id, version, metadata
       FROM project_memories
       WHERE id = $1::bigint AND project_id = $2 AND status = 'active'
       LIMIT 1`,
      [supersedes, session.project_id]
    );

    if (old.rowCount) {
      version = Number(old.rows[0].version) + 1;
    }
  }

  metadata.supersedes = supersedes ?? null;

  const insert = await client.query(
    `INSERT INTO project_memories (
       project_id,
       category,
       title,
       content,
       confidence,
       importance,
       status,
       content_hash,
       version,
       metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9::jsonb)
     ON CONFLICT (project_id, content_hash) WHERE status = 'active'
     DO NOTHING
     RETURNING id`,
    [
      session.project_id,
      candidate.category,
      title,
      content,
      Number(candidate.confidence),
      Number(candidate.importance),
      candidate.contentHash,
      version,
      JSON.stringify(metadata),
    ]
  );

  let memoryId = insert.rows[0]?.id ?? null;
  let action = "inserted";

  if (!memoryId) {
    const existing = await client.query(
      `SELECT id
       FROM project_memories
       WHERE project_id = $1 AND content_hash = $2 AND status = 'active'
       LIMIT 1`,
      [session.project_id, candidate.contentHash]
    );

    memoryId = existing.rows[0]?.id ?? null;
    action = "duplicate";
  }

  if (!memoryId) {
    return { action: "skipped", memoryId: null, sources: 0 };
  }

  // Tandai memori lama sebagai digantikan (superseded) dengan referensi ke memori baru.
  if (supersedes && memoryId) {
    const oldMeta = await client.query(
      `SELECT metadata FROM project_memories WHERE id = $1::bigint`,
      [supersedes]
    );
    const merged = {
      ...(oldMeta.rows[0]?.metadata ?? {}),
      superseded_by: memoryId,
      superseded_at: new Date().toISOString(),
      superseded_reason: `Superseded by new memory candidate ${candidate.id}`,
    };
    await client.query(
      `UPDATE project_memories
       SET status = 'superseded',
           valid_until = NOW(),
           metadata = $2::jsonb,
           updated_at = NOW()
       WHERE id = $1::bigint`,
      [supersedes, JSON.stringify(merged)]
    );
  }

  let titleUpdated = false;

  if (action === "duplicate" && refreshTitles) {
    const update = await client.query(
      `UPDATE project_memories
       SET title = $2, updated_at = NOW()
       WHERE id = $1 AND title IS DISTINCT FROM $2`,
      [memoryId, title]
    );

    titleUpdated = update.rowCount > 0;
  }

  let sources = 0;

  for (const evidence of candidate.evidence) {
    const contextMessageId = evidenceMap.get(evidence?.messageId);

    if (!contextMessageId) continue;

    const sourceInsert = await client.query(
      `INSERT INTO project_memory_sources (memory_id, context_message_id, source_role)
       VALUES ($1, $2, $3)
       ON CONFLICT (memory_id, context_message_id) DO NOTHING`,
      [memoryId, contextMessageId, buildSourceRole(evidence)]
    );

    sources += sourceInsert.rowCount;
  }

  return { action, memoryId, sources, titleUpdated };
}

async function processFile(client, file, options) {
  const raw = await readFile(file, "utf8");
  const payload = JSON.parse(raw);

  const sessionId = payload?.session?.id;

  if (!sessionId) {
    return { file, error: "missing_session_id", results: [] };
  }

  const session = await loadSession(client, sessionId);

  if (!session) {
    return { file, error: "session_not_found", results: [] };
  }

  if (payload.projectId && payload.projectId !== session.project_id) {
    return { file, error: "project_mismatch", results: [] };
  }

  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  const selected = [];

  for (const candidate of candidates) {
    const reasons = validateCandidate(candidate, options);

    if (reasons.length) {
      selected.push({ candidate, reasons });
      continue;
    }

    selected.push({ candidate, reasons: [] });
  }

  const promotable = selected.filter((item) => !item.reasons.length);
  const limited = options.limit ? promotable.slice(0, options.limit) : promotable;
  const results = [];

  for (const item of selected) {
    if (item.reasons.length) {
      results.push({
        id: item.candidate.id,
        action: "skipped",
        reasons: item.reasons,
        category: item.candidate.category,
        confidence: Number(item.candidate.confidence),
        title: item.candidate.title,
      });
    }
  }

  for (const item of limited) {
    const candidate = item.candidate;
    const evidenceMap = await resolveEvidence(
      client,
      session.id,
      candidate.evidence
    );

    if (!evidenceMap.size) {
      results.push({
        id: candidate.id,
        action: "skipped",
        reasons: ["evidence_not_in_archive"],
      });
      continue;
    }

    const result = await promoteCandidate(client, {
      candidate,
      session,
      evidenceMap,
      apply: options.apply,
      refreshTitles: options.refreshTitles,
      supersedes: options.supersedes,
    });

    results.push({
      id: candidate.id,
      action: result.action,
      memoryId: result.memoryId,
      sources: result.sources,
      titleUpdated: result.titleUpdated,
      category: candidate.category,
      confidence: Number(candidate.confidence),
      title: candidate.title,
      supersedes: options.supersedes,
      missingEvidence:
        candidate.evidence.length - evidenceMap.size,
    });
  }

  const overflow = promotable.slice(limited.length).map((item) => ({
    id: item.candidate.id,
    action: "skipped",
    reasons: ["over_limit"],
    category: item.candidate.category,
    confidence: Number(item.candidate.confidence),
    title: item.candidate.title,
  }));

  return { file, session, results: [...results, ...overflow] };
}

function summarize(results) {
  return results.reduce((counts, result) => {
    counts[result.action] = (counts[result.action] ?? 0) + 1;
    return counts;
  }, {});
}

function summarizeReasons(results) {
  return results
    .filter((result) => result.action === "skipped" && result.reasons?.length)
    .flatMap((result) => result.reasons)
    .reduce((counts, reason) => {
      counts[reason] = (counts[reason] ?? 0) + 1;
      return counts;
    }, {});
}

function summarizeCategories(results) {
  return results.reduce((counts, result) => {
    if (!result.category) return counts;

    counts[result.category] ??= {};
    counts[result.category][result.action] =
      (counts[result.category][result.action] ?? 0) + 1;

    return counts;
  }, {});
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = typeof args.file === "string" ? args.file : null;

  if (!file) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  const options = {
    apply: args.apply === true || args["test-rollback"] === true,
    testRollback: args["test-rollback"] === true,
    refreshTitles: args["refresh-titles"] === true,
    ids: toList(args.ids),
    categories: toList(args.category),
    minConfidence:
      args["min-confidence"] === undefined
        ? 0.55
        : Number(args["min-confidence"]),
    limit: args.limit === undefined ? 0 : Number(args.limit),
    skipUnverified: args["skip-unverified"] === true,
    supersedes: typeof args.supersedes === "string" ? args.supersedes : null,
    quiet: args.quiet === true,
  };

  if (!Number.isFinite(options.minConfidence)) {
    throw new Error("Invalid --min-confidence");
  }

  if (!Number.isInteger(options.limit) || options.limit < 0) {
    throw new Error("Invalid --limit");
  }

  if (options.supersedes && !/^\d+$/.test(options.supersedes)) {
    throw new Error("Invalid --supersedes: harus berupa ID memori (angka)");
  }

  const files = await collectFiles(file);
  const client = await pool.connect();
  const allResults = [];

  try {
    await client.query("BEGIN");

    for (const current of files) {
      const output = await processFile(client, current, options);

      if (!options.quiet) {
        console.log(`\n[Memory] File: ${path.relative(process.cwd(), current)}`);
      }

      if (output.error) {
        console.log(
          `[Memory] Skipped file ${path.basename(current)}: ${output.error}`
        );
        allResults.push({ id: path.basename(current), action: "skipped" });
        continue;
      }

      if (!options.quiet) {
        console.log(
          `[Memory] Session: ${output.session.title ?? "(untitled)"} (${
            output.session.id
          })`
        );
      }

      for (const result of output.results) {
        allResults.push(result);

        if (options.quiet) continue;

        if (!["would_insert", "inserted", "duplicate"].includes(result.action)) {
          continue;
        }

        console.log(
          `  ${result.action.padEnd(12, " ")} ${result.id} conf=${Number(
            result.confidence
          ).toFixed(2)} sources=${result.sources}${
            result.titleUpdated ? " title=refreshed" : ""
          } ${result.title}`
        );
      }

      if (options.quiet) continue;

      const reasons = summarizeReasons(output.results);

      if (Object.keys(reasons).length) {
        console.log(
          "  skipped:",
          Object.entries(reasons)
            .map(([reason, count]) => `${reason}=${count}`)
            .join(", ")
        );
      }

      console.log("[Memory] File summary:", summarize(output.results));
    }

    if (options.apply && !options.testRollback) {
      await client.query("COMMIT");
    } else {
      await client.query("ROLLBACK");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const mode = options.testRollback
    ? "TEST-ROLLBACK"
    : options.apply
      ? "APPLY"
      : "DRY-RUN";

  console.log("\n[Memory] Mode:", mode);
  console.log("[Memory] Total summary:", summarize(allResults));
  console.log("[Memory] By category:", summarizeCategories(allResults));
}

main()
  .catch((error) => {
    console.error("[Memory] Failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
