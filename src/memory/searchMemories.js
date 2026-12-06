import { pathToFileURL } from "node:url";
import { pool } from "../database/pool.js";
import {
  DEFAULT_MIN_QUALITY,
  buildMemoryProfile,
  qualityScore,
} from "./quality.js";

const DEFAULT_LIMIT = 8;
const DEFAULT_TOKEN_BUDGET = 1200;
const DEFAULT_MIN_CONFIDENCE = 0.5;
const CHARS_PER_TOKEN = 4;
const RECENCY_HALF_LIFE_DAYS = 90;
const CANDIDATE_POOL = 200;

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
      "Usage: node src/memory/searchMemories.js --query <text> [options]",
      "",
      "Options:",
      "  --project <id|directory|auto>  Filter by project (auto = current directory)",
      "  --category <a,b>          Filter categories",
      "  --limit <n>               Max memories (default 8)",
      "  --token-budget <n>        Approx token budget (default 1200)",
      "  --min-confidence <0-1>    Minimum confidence (default 0.5)",
      "  --min-quality <0-1>       Minimum quality score (default 0.25)",
      "  --json                    Output JSON instead of markdown",
      "  --stdin                   Read query text from stdin",
      "  --list-projects           List known projects and exit",
      "",
      "Examples:",
      "  npm run memory:search -- --query \"authentication error\"",
      "  npm run memory:search -- --query \"upload\" --project <project-id>",
      "  npm run memory:search -- --query \"migration\" --category issue --json",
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

function toNumber(value, fallback) {
  if (value === undefined) return fallback;

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : fallback;
}

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
}

export function recencyScore(validFrom, now = Date.now()) {
  if (!validFrom) return 0;

  const timestamp = new Date(validFrom).getTime();

  if (!Number.isFinite(timestamp)) return 0;

  const ageDays = Math.max(0, (now - timestamp) / 86_400_000);

  return Math.exp(-ageDays / RECENCY_HALF_LIFE_DAYS);
}

export function combineScore({
  ftsRank = 0,
  importance = 3,
  confidence = 0.5,
  quality = 0,
  validFrom,
  now = Date.now(),
}) {
  const fts = Math.min(1, Math.max(0, Number(ftsRank) * 4));
  const importanceScore = Math.min(1, Math.max(0, Number(importance) / 5));
  const confidenceScore = Math.min(1, Math.max(0, Number(confidence)));
  const qualityScoreValue = Math.min(1, Math.max(0, Number(quality)));
  const recency = recencyScore(validFrom, now);

  return (
    0.5 * fts +
    0.2 * importanceScore +
    0.15 * confidenceScore +
    0.05 * recency +
    0.1 * qualityScoreValue
  );
}

export function recentScore({
  importance = 3,
  confidence = 0.5,
  quality = 0,
  validFrom,
  now = Date.now(),
}) {
  const importanceScore = Math.min(1, Math.max(0, Number(importance) / 5));
  const confidenceScore = Math.min(1, Math.max(0, Number(confidence)));
  const qualityScoreValue = Math.min(1, Math.max(0, Number(quality)));
  const recency = recencyScore(validFrom, now);

  return (
    0.4 * importanceScore +
    0.25 * confidenceScore +
    0.15 * recency +
    0.2 * qualityScoreValue
  );
}

export function buildBundle(memories, tokenBudget = DEFAULT_TOKEN_BUDGET) {
  const items = [];
  let used = 0;

  for (const memory of memories) {
    const headerTokens = estimateTokens(memory.title) + 14;
    const remaining = tokenBudget - used - headerTokens;

    if (remaining <= 20) break;

    const content = String(memory.content ?? "");
    const contentTokens = estimateTokens(content);
    let body = content;
    let truncated = false;

    if (contentTokens > remaining) {
      body = `${content.slice(0, Math.max(0, remaining * CHARS_PER_TOKEN - 3)).trimEnd()}...`;
      truncated = true;
    }

    const tokens = headerTokens + estimateTokens(body);

    items.push({ ...memory, content: body, truncated, tokens });
    used += tokens;
  }

  return { items, totalTokens: used };
}

async function listProjects() {
  const result = await pool.query(
    `SELECT p.id, p.directory, count(m.id) AS memories
     FROM projects p
     LEFT JOIN project_memories m
       ON m.project_id = p.id AND m.status = 'active'
     GROUP BY p.id, p.directory
     HAVING count(m.id) > 0
     ORDER BY count(m.id) DESC, p.directory`
  );

  if (!result.rowCount) {
    console.log("[Memory] No projects with memories.");
    return;
  }

  for (const row of result.rows) {
    console.log(`${row.id} | ${row.memories} | ${row.directory ?? "(no directory)"}`);
  }
}

async function resolveProject(value) {
  if (!value) return null;

  if (value === "auto") {
    const cwd = process.cwd().replace(/\\/g, "/").toLowerCase();
    const result = await pool.query(
      "SELECT id, directory FROM projects WHERE directory IS NOT NULL"
    );
    const matches = result.rows
      .filter((row) =>
        cwd.startsWith(String(row.directory).replace(/\\/g, "/").toLowerCase())
      )
      .sort(
        (left, right) =>
          String(right.directory).length - String(left.directory).length
      );

    if (!matches.length) {
      throw new Error(
        `No project matches current directory: ${process.cwd()}`
      );
    }

    return matches[0];
  }

  const exact = await pool.query(
    "SELECT id, directory FROM projects WHERE id = $1",
    [value]
  );

  if (exact.rowCount) return exact.rows[0];

  const normalized = String(value).replace(/\\/g, "/");
  const matches = await pool.query(
    `SELECT id, directory
     FROM projects
     WHERE replace(directory, '\\', '/') ILIKE $1
     ORDER BY directory`,
    [`%${normalized}%`]
  );

  if (!matches.rowCount) {
    throw new Error(`Project not found: ${value}`);
  }

  if (matches.rowCount > 1) {
    const list = matches.rows
      .map((row) => `${row.id} (${row.directory})`)
      .join(", ");

    throw new Error(`Ambiguous project "${value}": ${list}`);
  }

  return matches.rows[0];
}

export async function searchMemories({
  query,
  projectId,
  categories,
  minConfidence,
  minQuality = DEFAULT_MIN_QUALITY,
  limit,
  expandQuery = true,
}) {
  const params = [
    query,
    projectId,
    categories.length ? categories : null,
    minConfidence,
    CANDIDATE_POOL,
  ];

  const ftsPromise = pool.query(
    `WITH search AS (
       SELECT plainto_tsquery('simple', $1) AS query
     )
     SELECT
       m.id,
       m.project_id,
       m.category,
       m.title,
       m.content,
       m.confidence,
       m.importance,
       m.metadata,
       m.valid_from,
       m.updated_at,
       ts_rank_cd(
         to_tsvector('simple', m.title || ' ' || m.content),
         search.query
       ) AS fts_rank,
       (
         SELECT count(*)
         FROM project_memory_sources s
         WHERE s.memory_id = m.id
       ) AS source_count
     FROM project_memories m, search
     WHERE m.status = 'active'
       AND ($2::text IS NULL OR m.project_id = $2)
       AND ($3::text[] IS NULL OR m.category = ANY($3::text[]))
       AND m.confidence >= $4
       AND (
         $1 = ''
         OR to_tsvector('simple', m.title || ' ' || m.content) @@ search.query
       )
     ORDER BY
       fts_rank DESC,
       m.importance DESC,
       m.confidence DESC,
       m.updated_at DESC
     LIMIT $5`,
    params
  );

  const likePattern = query
    ? `%${query.replace(/[\\%_]/g, "\\$&")}%`
    : null;

  const likePromise = likePattern
    ? pool.query(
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
           m.updated_at,
           0::real AS fts_rank,
           (
             SELECT count(*)
             FROM project_memory_sources s
             WHERE s.memory_id = m.id
           ) AS source_count
         FROM project_memories m
         WHERE m.status = 'active'
           AND $1::text <> ''
           AND ($2::text IS NULL OR m.project_id = $2)
           AND ($3::text[] IS NULL OR m.category = ANY($3::text[]))
           AND m.confidence >= $4
           AND (m.title ILIKE $6 OR m.content ILIKE $6)
         ORDER BY m.importance DESC, m.confidence DESC, m.updated_at DESC
         LIMIT $5`,
        [...params, likePattern]
      )
    : Promise.resolve({ rows: [] });

  const [ftsResult, likeResult] = await Promise.all([
    ftsPromise,
    likePromise,
  ]);

  const now = Date.now();
  const merged = new Map();

  for (const row of ftsResult.rows) {
    merged.set(String(row.id), { ...row, matchType: "fts" });
  }

  for (const row of likeResult.rows) {
    const key = String(row.id);

    if (!merged.has(key)) {
      merged.set(key, { ...row, matchType: "like" });
    }
  }

  const scored = [...merged.values()]
    .map((row) => {
      const profile = buildMemoryProfile({
        ...row,
        sourceCount: Number(row.source_count),
      });
      const quality = qualityScore(profile);

      return {
        ...row,
        ftsRank: Number(row.fts_rank),
        confidence: Number(row.confidence),
        sourceCount: Number(row.source_count),
        quality,
        score: query
          ? combineScore({
              ftsRank: Number(row.fts_rank),
              importance: row.importance,
              confidence: Number(row.confidence),
              quality,
              validFrom: row.valid_from,
              now,
            })
          : recentScore({
              importance: row.importance,
              confidence: Number(row.confidence),
              quality,
              validFrom: row.valid_from,
              now,
            }),
      };
    })
    .filter((row) => row.quality >= minQuality)
    .sort((left, right) => right.score - left.score);

  let results = scored;

  // Query expansion: for multi-word queries, also search each significant
  // keyword separately and merge the results. This improves recall without
  // changing the ranking of individual matches.
  if (expandQuery && query && /\s/.test(String(query))) {
    const keywords = String(query)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4);

    for (const keyword of keywords) {
      const sub = await searchMemories({
        query: keyword,
        projectId,
        categories,
        minConfidence,
        minQuality,
        limit: CANDIDATE_POOL,
        expandQuery: false,
      });

      for (const item of sub) {
        const existing = results.find((r) => String(r.id) === String(item.id));
        if (!existing) {
          results.push(item);
        }
      }
    }

    results = results
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);
  } else {
    results = results.slice(0, limit);
  }

  return results;
}

function formatMarkdown({ query, project, bundle }) {
  const lines = [
    `## Project memory (${bundle.items.length} items, ~${bundle.totalTokens} tokens)`,
  ];

  if (query) lines.push(`Query: \`${query}\``);
  if (project) lines.push(`Project: \`${project.directory ?? project.id}\``);

  if (!bundle.items.length) {
    lines.push("", "_No matching memory._");
    return lines.join("\n");
  }

  bundle.items.forEach((item, index) => {
    lines.push(
      "",
      `### ${index + 1}. ${item.title}`,
      `_${item.category} · confidence ${item.confidence.toFixed(2)} · importance ${
        item.importance
      } · quality ${item.quality.toFixed(2)} · score ${item.score.toFixed(
        3
      )} · sources ${item.sourceCount}${
        item.truncated ? " · truncated" : ""
      }_`,
      "",
      item.content
    );
  });

  return lines.join("\n");
}

async function readStdin() {
  const chunks = [];

  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args["list-projects"]) {
    await listProjects();
    return;
  }

  const query = args.stdin
    ? await readStdin()
    : typeof args.query === "string"
      ? args.query.trim()
      : "";

  if (!query) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  const categories = toList(args.category).filter((category) =>
    ALLOWED_CATEGORIES.has(category)
  );
  const project = await resolveProject(
    typeof args.project === "string" ? args.project : null
  );
  const limit = Math.max(1, Math.min(50, toNumber(args.limit, DEFAULT_LIMIT)));
  const tokenBudget = Math.max(
    100,
    toNumber(args["token-budget"], DEFAULT_TOKEN_BUDGET)
  );
  const minConfidence = Math.min(
    1,
    Math.max(0, toNumber(args["min-confidence"], DEFAULT_MIN_CONFIDENCE))
  );
  const minQuality = Math.min(
    1,
    Math.max(0, toNumber(args["min-quality"], DEFAULT_MIN_QUALITY))
  );

  const memories = await searchMemories({
    query,
    projectId: project?.id ?? null,
    categories,
    minConfidence,
    minQuality,
    limit,
  });

  const bundle = buildBundle(memories, tokenBudget);

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          query,
          project: project
            ? { id: project.id, directory: project.directory }
            : null,
          tokenBudget,
          totalTokens: bundle.totalTokens,
          count: bundle.items.length,
          items: bundle.items,
        },
        null,
        2
      )
    );

    return;
  }

  console.log(formatMarkdown({ query, project, bundle }));
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main()
    .catch((error) => {
      console.error("[Memory] Search failed:", error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
