import { pool } from "../database/pool.js";
import { searchMemories } from "./searchMemories.js";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Labeled queries: query + expected keyword that should appear in top results.
// Keywords are generic; no memory content or IDs are recorded here.
const CASES = [
  { query: "upload validation MIME check file type", expect: "upload" },
  { query: "pagination duplicate rows order by", expect: "pagination" },
  { query: "authentication login 400 error", expect: "login" },
  { query: "WhatsApp gateway connection refused", expect: "gateway" },
  { query: "CSRF session pgadmin error", expect: "csrf" },
  { query: "adapter key company_id apk", expect: "adapter" },
  { query: "merge liqadb column error", expect: "merge" },
  { query: "sla_policies relation does not exist", expect: "sla" },
  { query: "team chat scope company workspace", expect: "team" },
  { query: "mobile API image upload png jpg", expect: "mobile" },
  { query: "tool edit failed query konsisten", expect: "query" },
  { query: "assign agent employee bubble", expect: "assign" },
  { query: "duplicate key value error", expect: "duplicate" },
  { query: "workspace setting default_workspace_id", expect: "workspace" },
  { query: "contact customer validation phone number", expect: "contact" },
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

function shortId(value) {
  if (!value) return "<project>";
  const s = String(value);
  return s.length > 8 ? s.slice(0, 8) + "…" : s;
}

function contains(text, keyword) {
  return String(text ?? "").toLowerCase().includes(String(keyword).toLowerCase());
}

async function resolveProject(value) {
  const normalized = String(value ?? "").replace(/\\/g, "/").toLowerCase();
  const result = await pool.query(
    "SELECT id, directory FROM projects WHERE directory IS NOT NULL"
  );

  if (normalized) {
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
  }

  const cwd = process.cwd().replace(/\\/g, "/").toLowerCase();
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
      `No project matches: ${value ?? process.cwd()}`
    );
  }
  return matches[0];
}

async function runCase(project, minQuality, { query, expect }, limit = 8, debug = false) {
  const items = await searchMemories({
    query,
    projectId: project.id,
    categories: [],
    minConfidence: 0.5,
    minQuality,
    limit,
  });

  const hitAt = {};
  for (const k of [1, 3, 5, 8]) {
    const top = items.slice(0, k);
    hitAt[k] = top.some((item) =>
      contains(`${item.title} ${item.content}`, expect)
    );
  }

  let mrr = 0;
  for (let i = 0; i < items.length; i++) {
    if (contains(`${items[i].title} ${items[i].content}`, expect)) {
      mrr = 1 / (i + 1);
      break;
    }
  }

  if (debug) {
    console.log(`\n[DEBUG] query: ${query} (expect: ${expect})`);
    for (let r = 0; r < Math.min(3, items.length); r++) {
      const item = items[r];
      const title = String(item.title ?? "").slice(0, 70);
      console.log(
        `  rank=${r + 1} score=${Number(item.score).toFixed(3)} quality=${Number(item.quality).toFixed(2)} match=${item.matchType} title="${title}…"`
      );
    }
    if (items.length === 0) {
      console.log("  (no results)");
    }
  }

  return {
    query,
    expect,
    items: items.length,
    hit1: hitAt[1],
    hit3: hitAt[3],
    hit5: hitAt[5],
    hit8: hitAt[8],
    mrr: Number(mrr.toFixed(4)),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectValue = typeof args.project === "string" ? args.project : null;
  const minQuality = Math.max(
    0,
    Math.min(1, Number(args["min-quality"] ?? 0.25))
  );
  const debug = args.debug === true;
  const project = await resolveProject(projectValue);

  const rows = [];
  for (const testCase of CASES) {
    rows.push(await runCase(project, minQuality, testCase, 8, debug));
  }

  const summary = (key) => {
    const values = rows.map((r) => r[key]);
    return {
      count: values.filter(Boolean).length,
      total: values.length,
      rate: values.length
        ? Number(
            ((values.filter(Boolean).length / values.length) * 100).toFixed(1)
          )
        : 0,
    };
  };

  const mrrValues = rows.map((r) => r.mrr);
  const meanMRR = mrrValues.length
    ? Number(
        (mrrValues.reduce((a, b) => a + b, 0) / mrrValues.length).toFixed(4)
      )
    : 0;

  const output = {
    project: shortId(project.id),
    minQuality,
    cases: rows.length,
    summary: {
      hit1: summary("hit1"),
      hit3: summary("hit3"),
      hit5: summary("hit5"),
      hit8: summary("hit8"),
    },
    meanMRR,
    rows,
  };

  const dir = path.resolve("logs", "memory-benchmark");
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeFile(
    path.join(dir, `precision-eval-${stamp}.json`),
    JSON.stringify(output, null, 2),
    "utf8"
  );

  const lines = [
    `# Precision evaluation`,
    ``,
    `Project: \`${shortId(project.id)}\``,
    `Min quality: ${minQuality}`,
    `Cases: ${rows.length}`,
    ``,
    `| Metric | Hit | Total | Rate |`,
    `|---|---|---|---|`,
    `| hit@1 | ${output.summary.hit1.count} | ${output.summary.hit1.total} | ${output.summary.hit1.rate}% |`,
    `| hit@3 | ${output.summary.hit3.count} | ${output.summary.hit3.total} | ${output.summary.hit3.rate}% |`,
    `| hit@5 | ${output.summary.hit5.count} | ${output.summary.hit5.total} | ${output.summary.hit5.rate}% |`,
    `| hit@8 | ${output.summary.hit8.count} | ${output.summary.hit8.total} | ${output.summary.hit8.rate}% |`,
    `| mean MRR | ${meanMRR} | - | - |`,
    ``,
    `| Query | Expect | Hit@1 | Hit@3 | Hit@5 | Hit@8 | MRR |`,
    `|---|---|---|---|---|---|---|`,
  ];
  for (const row of rows) {
    lines.push(
      `| \`${row.query}\` | \`${row.expect}\` | ${row.hit1 ? "yes" : "no"} | ${
        row.hit3 ? "yes" : "no"
      } | ${row.hit5 ? "yes" : "no"} | ${row.hit8 ? "yes" : "no"} | ${
        row.mrr
      } |`
    );
  }
  lines.push(
    "",
    "Note: hit@K means the expected keyword appears in the title or content of any of the top-K results.",
  );

  await writeFile(path.join(dir, `precision-eval-${stamp}.md`), lines.join("\n"), "utf8");

  console.log(lines.join("\n"));
  console.log(`\nSaved: logs/memory-benchmark/precision-eval-${stamp}.json`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main()
    .catch((error) => {
      console.error("[Precision] Failed:", error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end().catch(() => {});
    });
}
