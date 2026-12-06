import { pathToFileURL } from "node:url";
import { pool } from "../database/pool.js";
import {
  buildBundle,
  searchMemories,
} from "./searchMemories.js";

const DEFAULT_ITERATIONS = 5;
const DEFAULT_TOKEN_BUDGET = 1200;

// Ganti dengan query yang relevan untuk project Anda.
const CASES = [
  { query: "authentication error", expect: "error" },
  { query: "database migration", expect: "migration" },
  { query: "file upload validation", expect: "upload" },
  { query: "cache invalidation", expect: "cache" },
  { query: "pagination", expect: "pagination" },
  { query: "error handling", expect: "error" },
];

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

async function resolveProject(value) {
  // Windows paths contain backslashes; normalize them so the pattern stays literal.
  const normalized = String(value).replace(/\\/g, "/");
  const result = await pool.query(
    `SELECT id, directory
     FROM projects
     WHERE id = $1
        OR replace(directory, '\\', '/') ILIKE $2
     ORDER BY
       (id = $1) DESC,
       (lower(replace(directory, '\\', '/')) = lower($3)) DESC,
       directory`,
    [value, `%${normalized}%`, normalized]
  );

  if (!result.rowCount) {
    throw new Error(`Project not found: ${value}`);
  }

  return result.rows[0];
}

async function baselineTokens(memoryIds) {
  if (!memoryIds.length) return 0;

  const result = await pool.query(
    `SELECT COALESCE(sum(length(cm.content_text)), 0) AS chars
     FROM project_memory_sources s
     JOIN context_messages cm ON cm.id = s.context_message_id
     WHERE s.memory_id = ANY($1::bigint[])`,
    [memoryIds]
  );

  return Math.ceil(Number(result.rows[0].chars) / 4);
}

function percentile(values, ratio) {
  if (!values.length) return 0;

  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.floor(sorted.length * ratio)
  );

  return sorted[index];
}

async function runCase({ project, tokenBudget, iterations, query, expect }) {
  const latencies = [];
  let memories = [];
  let bundle = { items: [], totalTokens: 0 };

  for (let index = 0; index < iterations; index++) {
    const started = process.hrtime.bigint();

    memories = await searchMemories({
      query,
      projectId: project.id,
      categories: [],
      minConfidence: 0.5,
      limit: 8,
    });

    bundle = buildBundle(memories, tokenBudget);

    latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
  }

  const top = bundle.items[0];
  const hit = Boolean(
    top &&
      `${top.title} ${top.content}`
        .toLowerCase()
        .includes(expect.toLowerCase())
  );
  const evidenceTokens = await baselineTokens(
    memories.map((memory) => memory.id)
  );

  return {
    query,
    expect,
    hit,
    results: bundle.items.length,
    tokens: bundle.totalTokens,
    evidenceTokens,
    ratio: evidenceTokens
      ? Number((evidenceTokens / Math.max(1, bundle.totalTokens)).toFixed(1))
      : null,
    avgMs: Number(
      (latencies.reduce((sum, value) => sum + value, 0) / latencies.length).toFixed(1)
    ),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(1)),
  };
}

function printMarkdown(rows) {
  console.log("| Query | Hit | Items | Bundle tokens | Evidence tokens | Ratio | Avg ms | p95 ms |");
  console.log("|---|---|---|---|---|---|---|---|");

  for (const row of rows) {
    console.log(
      `| ${row.query} | ${row.hit ? "yes" : "no"} | ${row.results} | ${
        row.tokens
      } | ${row.evidenceTokens} | ${row.ratio ?? "-"}x | ${row.avgMs} | ${row.p95Ms} |`
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectValue =
    typeof args.project === "string" ? args.project : process.cwd();
  const iterations = Math.max(
    1,
    Math.min(50, Number(args.iterations ?? DEFAULT_ITERATIONS))
  );
  const tokenBudget = Math.max(
    100,
    Number(args["token-budget"] ?? DEFAULT_TOKEN_BUDGET)
  );

  const project = await resolveProject(projectValue);
  const rows = [];

  await searchMemories({
    query: "warmup",
    projectId: project.id,
    categories: [],
    minConfidence: 0.5,
    limit: 1,
  });

  for (const testCase of CASES) {
    rows.push(
      await runCase({
        project,
        tokenBudget,
        iterations,
        ...testCase,
      })
    );
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          project: { id: project.id, directory: project.directory },
          iterations,
          tokenBudget,
          rows,
        },
        null,
        2
      )
    );

    return;
  }

  console.log(
    `# Retrieval benchmark\n\nProject: \`${project.directory}\`\nIterations: ${iterations}\nToken budget: ${tokenBudget}\n`
  );
  printMarkdown(rows);
  console.log(
    "\nNote: evidence tokens = archived messages linked to the returned memories. " +
      "This is a context-size comparison, not a billing or billing-token claim."
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main()
    .catch((error) => {
      console.error("[Memory] Benchmark failed:", error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}
