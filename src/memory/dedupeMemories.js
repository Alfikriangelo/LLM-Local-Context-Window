import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pool } from "../database/pool.js";
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  buildMemoryProfile,
  chooseCanonical,
  isNearDuplicate,
  memorySimilarity,
  qualityScore,
} from "./quality.js";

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
      "Usage: node src/memory/dedupeMemories.js [options]",
      "",
      "Options:",
      "  --project <id|directory>  Only one project",
      "  --threshold <0-1>         Similarity threshold (default 0.9)",
      "  --limit <n>               Max duplicate groups to process",
      "  --apply                   Write changes (default: dry-run)",
      "  --json                    Print the plan as JSON",
      "  --quiet                   Summary only",
    ].join("\n")
  );
}

const NUMBER_PATTERN = /^\d+$/;

function groupMemories(memories) {
  const byProject = new Map();

  for (const memory of memories) {
    const key = String(memory.projectId ?? memory.project_id);
    const list = byProject.get(key) ?? [];

    list.push(memory);
    byProject.set(key, list);
  }

  return byProject;
}

export function buildDuplicateGroups(memories, threshold = DEFAULT_SIMILARITY_THRESHOLD) {
  const groups = [];

  for (const [projectId, list] of groupMemories(memories)) {
    const parent = list.map((_, index) => index);
    const find = (value) => {
      while (parent[value] !== value) {
        parent[value] = parent[parent[value]];
        value = parent[value];
      }

      return value;
    };
    const union = (left, right) => {
      const a = find(left);
      const b = find(right);

      if (a !== b) parent[b] = a;
    };

    for (let left = 0; left < list.length; left++) {
      for (let right = left + 1; right < list.length; right++) {
        if (!isNearDuplicate(list[left], list[right], threshold)) continue;

        union(left, right);
      }
    }

    const buckets = new Map();

    list.forEach((memory, index) => {
      const key = find(index);
      const bucket = buckets.get(key) ?? [];

      bucket.push(memory);
      buckets.set(key, bucket);
    });

    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;

      const canonical = chooseCanonical(bucket);
      const duplicates = bucket
        .filter((memory) => String(memory.id) !== String(canonical.id))
        .map((memory) => ({
          memory,
          similarity: memorySimilarity(canonical, memory),
        }))
        .sort((left, right) => right.similarity - left.similarity);

      groups.push({
        projectId,
        canonical,
        duplicates,
        canonicalQuality: qualityScore(canonical),
      });
    }
  }

  return groups.sort(
    (left, right) => right.duplicates.length - left.duplicates.length
  );
}

function describeGroup(group) {
  return {
    projectId: group.projectId,
    canonical: {
      id: group.canonical.id,
      title: group.canonical.title,
      quality: Number(group.canonicalQuality.toFixed(4)),
      sourceCount: Number(group.canonical.sourceCount ?? 0),
    },
    duplicates: group.duplicates.map((item) => ({
      id: item.memory.id,
      title: item.memory.title,
      similarity: Number(item.similarity.toFixed(4)),
      quality: Number(qualityScore(item.memory).toFixed(4)),
      sourceCount: Number(item.memory.sourceCount ?? 0),
    })),
  };
}

async function loadMemories(client, project) {
  const params = [];
  let where = "WHERE m.status = 'active'";

  if (project) {
    params.push(project);
    where += " AND (m.project_id = $1 OR p.directory = $1)";
  }

  const result = await client.query(
    `SELECT
       m.id,
       m.project_id,
       m.category,
       m.title,
       m.content,
       m.confidence,
       m.importance,
       m.metadata,
       m.valid_from,
       (m.metadata->>'verification') AS verification,
       (
         SELECT count(*)
         FROM project_memory_sources s
         WHERE s.memory_id = m.id
       ) AS source_count
     FROM project_memories m
     LEFT JOIN projects p ON p.id = m.project_id
     ${where}`,
    params
  );

  return result.rows.map((row) =>
    buildMemoryProfile({
      ...row,
      projectId: row.project_id,
      sourceCount: Number(row.source_count),
    })
  );
}

async function moveSources(client, canonicalId, duplicateId) {
  const inserted = await client.query(
    `INSERT INTO project_memory_sources (memory_id, context_message_id, source_role)
     SELECT $1, context_message_id, source_role
     FROM project_memory_sources
     WHERE memory_id = $2
     ON CONFLICT (memory_id, context_message_id)
     DO UPDATE SET source_role =
       CASE
         WHEN excluded.source_role = 'origin' THEN 'origin'
         ELSE project_memory_sources.source_role
       END`,
    [canonicalId, duplicateId]
  );

  await client.query(
    "DELETE FROM project_memory_sources WHERE memory_id = $1",
    [duplicateId]
  );

  return inserted.rowCount;
}

export async function applyDuplicateGroups(client, groups) {
  let superseded = 0;
  let movedSources = 0;

  for (const group of groups) {
    const canonicalId = group.canonical.id;
    const now = new Date().toISOString();
    const mergedFrom = group.duplicates.map((item) => item.memory.id);

    for (const item of group.duplicates) {
      const duplicate = item.memory;
      const duplicateMeta = await client.query(
        "SELECT metadata FROM project_memories WHERE id = $1::bigint FOR UPDATE",
        [duplicate.id]
      );

      if (!duplicateMeta.rowCount) continue;

      const metadata = {
        ...(duplicateMeta.rows[0]?.metadata ?? {}),
        merged_into: canonicalId,
        superseded_by: canonicalId,
        superseded_at: now,
        superseded_reason: `Near-duplicate merged into memory ${canonicalId}`,
        merge_similarity: Number(item.similarity.toFixed(4)),
        merge_algorithm: "quality-v1",
      };

      movedSources += await moveSources(client, canonicalId, duplicate.id);

      await client.query(
        `UPDATE project_memories
         SET status = 'superseded',
             valid_until = NOW(),
             metadata = $2::jsonb,
             updated_at = NOW()
         WHERE id = $1::bigint`,
        [duplicate.id, JSON.stringify(metadata)]
      );

      superseded++;
    }

    const canonicalMeta = await client.query(
      "SELECT metadata FROM project_memories WHERE id = $1::bigint FOR UPDATE",
      [canonicalId]
    );
    const metadata = {
      ...(canonicalMeta.rows[0]?.metadata ?? {}),
      merged_from: [
        ...new Set([
          ...(canonicalMeta.rows[0]?.metadata?.merged_from ?? []),
          ...mergedFrom,
        ]),
      ].slice(-100),
      merged_at: now,
      merge_algorithm: "quality-v1",
      quality: Number(qualityScore(group.canonical).toFixed(4)),
    };

    await client.query(
      `UPDATE project_memories
       SET confidence = GREATEST(confidence, $2),
           importance = GREATEST(importance, $3),
           metadata = $4::jsonb,
           updated_at = NOW()
       WHERE id = $1::bigint`,
      [
        canonicalId,
        Number(group.canonical.confidence),
        Number(group.canonical.importance),
        JSON.stringify(metadata),
      ]
    );
  }

  return { groups: groups.length, superseded, movedSources };
}

function summarizeByProject(groups) {
  const summary = {};

  for (const group of groups) {
    summary[group.projectId] ??= { groups: 0, duplicates: 0 };
    summary[group.projectId].groups++;
    summary[group.projectId].duplicates += group.duplicates.length;
  }

  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const project = typeof args.project === "string" ? args.project : null;
  const apply = args.apply === true;
  const json = args.json === true;
  const quiet = args.quiet === true;
  const limit = args.limit === undefined ? 0 : Number(args.limit);
  const threshold =
    args.threshold === undefined
      ? DEFAULT_SIMILARITY_THRESHOLD
      : Number(args.threshold);

  if (project && !NUMBER_PATTERN.test(project) && !project.trim()) {
    throw new Error("Invalid --project");
  }

  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("Invalid --limit");
  }

  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error("Invalid --threshold");
  }

  const client = await pool.connect();

  try {
    const memories = await loadMemories(client, project);
    let groups = buildDuplicateGroups(memories, threshold);

    if (limit) groups = groups.slice(0, limit);

    const plan = groups.map(describeGroup);

    if (json) {
      console.log(JSON.stringify({ threshold, groups: plan }, null, 2));
    } else if (!quiet) {
      for (const group of plan) {
        console.log(
          `\n[Memory] ${group.canonical.id} (quality ${group.canonical.quality}, sources ${group.canonical.sourceCount})`
        );

        for (const duplicate of group.duplicates) {
          console.log(
            `  <- ${duplicate.id} similarity=${duplicate.similarity} quality=${duplicate.quality} ${duplicate.title}`
          );
        }
      }
    }

    console.log("\n[Memory] Duplicate groups:", groups.length);
    console.log(
      "[Memory] Memories to supersede:",
      groups.reduce((total, group) => total + group.duplicates.length, 0)
    );
    console.log("[Memory] By project:", summarizeByProject(groups));
    console.log("[Memory] Mode:", apply ? "APPLY" : "DRY-RUN");

    if (apply && groups.length) {
      const outputDir = path.resolve("logs", "memory-dedupe");

      await mkdir(outputDir, { recursive: true });
      await writeFile(
        path.join(outputDir, `dedupe-${Date.now()}.json`),
        JSON.stringify({ threshold, generatedAt: new Date().toISOString(), groups: plan }, null, 2),
        "utf8"
      );

      await client.query("BEGIN");
      const result = await applyDuplicateGroups(client, groups);
      await client.query("COMMIT");

      console.log("[Memory] Applied:", result);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error) => {
    console.error("[Memory] Dedupe failed:", error.message);
    process.exitCode = 1;
  });
}
