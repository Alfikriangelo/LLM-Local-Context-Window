import { pool } from "./database/pool.js";
import { listSessions } from "./collectors/opencodeCli.js";
import { syncContextArchive } from "./collectors/contextArchive.js";

const PAGE_SIZE = 100;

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
    "Usage: node src/rearchiveUserMessages.js --project <projectID> [--limit N] [--dry-run]"
  );
  console.log(
    "       node src/rearchiveUserMessages.js --session <sessionID> [--dry-run]"
  );
  console.log(
    "       node src/rearchiveUserMessages.js --all [--only-missing] [--limit N] [--dry-run]"
  );
}

async function collectSessions({ projectID, sessionID, all }) {
  let cursor;
  const seenCursors = new Set();
  const targets = [];

  do {
    const result = await listSessions({
      limit: PAGE_SIZE,
      cursor,
    });

    for (const session of result.data ?? []) {
      if (sessionID) {
        if (session.id === sessionID) targets.push(session);
      } else if (all) {
        targets.push(session);
      } else if (session.projectID === projectID) {
        targets.push(session);
      }
    }

    const nextCursor = result.cursor?.next;

    if (!nextCursor) break;

    if (seenCursors.has(nextCursor)) {
      throw new Error("Repeated session pagination cursor");
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (true);

  return targets;
}

async function keepExistingSessions(targets) {
  if (!targets.length) return [];

  const result = await pool.query(
    "SELECT id FROM sessions WHERE id = ANY($1::text[])",
    [targets.map((session) => session.id)]
  );

  const existing = new Set(result.rows.map((row) => row.id));

  return targets.filter((session) => existing.has(session.id));
}

async function keepSessionsWithMissingUserText(targets) {
  if (!targets.length) return [];

  const result = await pool.query(
    `SELECT DISTINCT session_id
     FROM context_messages
     WHERE message_type = 'user'
       AND content_text = ''
       AND session_id = ANY($1::text[])`,
    [targets.map((session) => session.id)]
  );

  const missing = new Set(result.rows.map((row) => row.session_id));

  return targets.filter((session) => missing.has(session.id));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectID = typeof args.project === "string" ? args.project : null;
  const sessionID = typeof args.session === "string" ? args.session : null;
  const all = Boolean(args.all);
  const onlyMissing = Boolean(args["only-missing"]);
  const dryRun = Boolean(args["dry-run"]);
  const limit = args.limit ? Number(args.limit) : null;

  if (!projectID && !sessionID && !all) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  if ([projectID, sessionID, all].filter(Boolean).length > 1) {
    throw new Error("Use only one of --project, --session, or --all");
  }

  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error("--limit must be a positive integer");
  }

  let targets = await collectSessions({ projectID, sessionID, all });
  targets = await keepExistingSessions(targets);

  if (onlyMissing) {
    targets = await keepSessionsWithMissingUserText(targets);
  }

  if (limit !== null) {
    targets = targets.slice(0, limit);
  }

  const summary = {
    projectID,
    sessionID,
    all,
    onlyMissing,
    sessions: targets.length,
    synced: 0,
    messagesSaved: 0,
    pages: 0,
    errors: 0,
  };

  console.log("[Re-archive] Targets:", {
    projectID,
    sessionID,
    all,
    onlyMissing,
    sessions: targets.length,
  });

  if (dryRun) {
    console.log("[Re-archive] Dry run. Session IDs:", targets.map((s) => s.id));
    return;
  }

  for (const session of targets) {
    try {
      const result = await syncContextArchive(session, {
        force: true,
        onlyUser: true,
      });

      summary.synced++;
      summary.messagesSaved += result.messages;
      summary.pages += result.pages;

      console.log(
        `[Re-archive] ${session.id}: saved=${result.messages} pages=${result.pages}`
      );
    } catch (error) {
      summary.errors++;
      console.error(`[Re-archive] ${session.id}: ${error.message}`);
    }
  }

  console.log("[Re-archive] Completed:", summary);
}

main()
  .catch((error) => {
    console.error("[Re-archive] Failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
