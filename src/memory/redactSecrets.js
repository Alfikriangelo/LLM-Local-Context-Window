import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "../database/pool.js";
import { scrubSensitiveText } from "./redact.js";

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
      "Usage: node src/memory/redactSecrets.js [options]",
      "",
      "Options:",
      "  --apply                 Write changes (default: dry-run)",
      "  --db                    Only scan project_memories",
      "  --candidates            Only scan logs/memory-candidates",
      "  --file <dir>            Candidate directory (default: logs/memory-candidates)",
    ].join("\n")
  );
}

async function redactDatabase({ apply }) {
  const result = await pool.query(
    `SELECT id, title, content, metadata
     FROM project_memories
     ORDER BY id`
  );

  const affected = [];
  const samples = [];

  for (const row of result.rows) {
    const title = scrubSensitiveText(row.title);
    const content = scrubSensitiveText(row.content);

    if (title === row.title && content === row.content) continue;

    affected.push({ id: row.id, title, content });

    if (samples.length < 5) {
      samples.push({ id: row.id, title, content: content.slice(0, 240) });
    }
  }

  if (apply && affected.length) {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      for (const row of affected) {
        await client.query(
          `UPDATE project_memories
           SET title = $2,
               content = $3,
               metadata = COALESCE(metadata, '{}'::jsonb)
                 || jsonb_build_object('secretRedactedAt', $4::text),
               updated_at = NOW()
           WHERE id = $1`,
          [row.id, row.title, row.content, new Date().toISOString()]
        );
      }

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  return { affected: affected.length, samples, applied: apply };
}

async function redactCandidates({ apply, dir }) {
  const files = (await readdir(dir)).filter(
    (name) => name.endsWith(".json") && !name.startsWith("_")
  );

  let affectedCandidates = 0;
  let affectedFiles = 0;
  const samples = [];

  for (const name of files) {
    const filePath = path.join(dir, name);
    const raw = await readFile(filePath, "utf8");
    const payload = JSON.parse(raw);
    let changed = false;

    for (const candidate of payload.candidates ?? []) {
      const before = {
        title: candidate.title,
        content: candidate.content,
        evidence: (candidate.evidence ?? []).map((item) => item.quote),
      };

      candidate.title = scrubSensitiveText(candidate.title);
      candidate.content = scrubSensitiveText(candidate.content);

      for (const evidence of candidate.evidence ?? []) {
        evidence.quote = scrubSensitiveText(evidence.quote);
      }

      const after = {
        title: candidate.title,
        content: candidate.content,
        evidence: (candidate.evidence ?? []).map((item) => item.quote),
      };

      if (JSON.stringify(before) === JSON.stringify(after)) continue;

      changed = true;
      affectedCandidates++;

      if (samples.length < 5) {
        samples.push({
          file: name,
          id: candidate.id,
          title: after.title,
          content: after.content.slice(0, 240),
        });
      }
    }

    if (changed) {
      affectedFiles++;

      if (apply) {
        await writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
      }
    }
  }

  return {
    affected: affectedCandidates,
    affectedFiles,
    samples,
    applied: apply,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apply = args.apply === true;
  const onlyDb = args.db === true;
  const onlyCandidates = args.candidates === true;
  const dir = path.resolve(
    typeof args.file === "string" ? args.file : "logs/memory-candidates"
  );

  if (!onlyCandidates) {
    const database = await redactDatabase({ apply });

    console.log(
      `[Redact] DB: ${database.affected} memories ${apply ? "updated" : "would change"}`
    );

    for (const sample of database.samples) {
      console.log("  ", sample);
    }
  }

  if (!onlyDb) {
    const candidates = await redactCandidates({ apply, dir });

    console.log(
      `[Redact] Candidates: ${candidates.affected} in ${candidates.affectedFiles} files ${
        apply ? "updated" : "would change"
      }`
    );

    for (const sample of candidates.samples) {
      console.log("  ", sample);
    }
  }

  console.log(`[Redact] Mode: ${apply ? "APPLY" : "DRY-RUN"}`);
}

main()
  .catch((error) => {
    console.error("[Redact] Failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
