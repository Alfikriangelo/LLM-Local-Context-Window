import { searchMemories, buildBundle } from "./searchMemories.js";
import { pool } from "../database/pool.js";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_TOKEN_BUDGET = 1200;
const DEFAULT_LIMIT = 8;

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
      "Usage: node src/memory/retrieveForTask.js --task <description> [options]",
      "",
      "Options:",
      "  --task <text>          Task description (or pipe via stdin)",
      "  --project <id|dir|auto> Project to search (default: auto = cwd)",
      "  --limit <n>            Max memories to return (default 8)",
      "  --token-budget <n>     Token budget for output (default 1200)",
      "  --min-confidence <0-1> Minimum confidence (default 0.5)",
      "  --min-quality <0-1>    Minimum quality score (default 0.25)",
      "  --json                 Output JSON instead of markdown",
      "  --quiet                Summary only, no per-item detail",
    ].join("\n")
  );
}

function formatItemMarkdown(index, item) {
  const lines = [
    "",
    `### ${index}. ${item.title}`,
    `_${item.category} · confidence ${item.confidence.toFixed(2)} · importance ${item.importance} · quality ${item.quality.toFixed(2)} · score ${item.score.toFixed(3)} · sources ${item.sourceCount}${item.truncated ? " · truncated" : ""}_`,
    "",
    item.content,
  ];

  return lines.join("\n");
}

async function resolveProjectAuto() {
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

async function resolveProject(value) {
  if (!value || value === "auto") {
    return resolveProjectAuto();
  }

  const normalized = String(value).replace(/\\/g, "/").toLowerCase();
  const result = await pool.query(
    "SELECT id, directory FROM projects WHERE directory IS NOT NULL"
  );

  const exact = result.rows.find((row) => String(row.id) === normalized);
  if (exact) return exact;

  const byDir = result.rows.filter((row) =>
    String(row.directory).replace(/\\/g, "/").toLowerCase().includes(normalized)
  );
  if (byDir.length === 1) return byDir[0];
  if (byDir.length > 1) {
    byDir.sort(
      (left, right) =>
        String(right.directory).length - String(left.directory).length
    );
    return byDir[0];
  }

  throw new Error(`Project not found: ${value}`);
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

  if (args.help || args.h) {
    printUsage();
    return;
  }

  const task = args.task || (await readStdin());
  const projectValue =
    typeof args.project === "string" ? args.project : "auto";
  const limit = Math.max(1, Math.min(50, Number(args.limit ?? DEFAULT_LIMIT)));
  const tokenBudget = Math.max(
    100,
    Number(args["token-budget"] ?? DEFAULT_TOKEN_BUDGET)
  );
  const minConfidence = Math.min(
    1,
    Math.max(0, Number(args["min-confidence"] ?? 0.5))
  );
  const minQuality = Math.min(
    1,
    Math.max(0, Number(args["min-quality"] ?? 0.25))
  );
  const json = args.json === true;
  const quiet = args.quiet === true;

  if (!task) {
    console.error("[Retrieve] --task is required (or pipe via stdin).");
    process.exitCode = 1;
    printUsage();
    return;
  }

  const project = await resolveProject(projectValue);

  const memories = await searchMemories({
    query: task,
    projectId: project.id,
    categories: [],
    minConfidence,
    minQuality,
    limit,
  });

  const bundle = buildBundle(memories, tokenBudget);

  if (json) {
    console.log(
      JSON.stringify(
        {
          task,
          project: { id: project.id, directory: project.directory },
          tokenBudget,
          totalTokens: bundle.totalTokens,
          count: bundle.items.length,
          items: bundle.items.map((item) => ({
            id: item.id,
            title: item.title,
            category: item.category,
            content: item.content,
            confidence: item.confidence,
            importance: item.importance,
            quality: item.quality,
            score: item.score,
            sourceCount: item.sourceCount,
            truncated: item.truncated,
            tokens: item.tokens,
            matchType: item.matchType,
          })),
        },
        null,
        2
      )
    );

    return;
  }

  const lines = [
    `## Project memory (${bundle.items.length} items, ~${bundle.totalTokens} tokens)`,
    `Task: \`${task}\``,
    `Project: \`${project.directory}\``,
  ];

  if (!bundle.items.length) {
    lines.push("", "_No matching memory found._");
    console.log(lines.join("\n"));
    return;
  }

  if (!quiet) {
    bundle.items.forEach((item, index) => {
      lines.push(formatItemMarkdown(index + 1, item));
    });
  }

  lines.push(
    "",
    "---",
    `Use the memories above as context. Verify \`verification=unverified\` items against source code.`
  );

  console.log(lines.join("\n"));
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main()
    .catch((error) => {
      console.error("[Retrieve] Failed:", error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end().catch(() => {});
    });
}
