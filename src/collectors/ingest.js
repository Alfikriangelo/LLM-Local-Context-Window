
import { pool } from "../database/pool.js";
import { syncContextArchive } from "./contextArchive.js";
import {
  listSessions,
  listSessionMessages,
} from "./opencodeCli.js";

const PAGE_SIZE = 100;
const OVERLAP_MS = 5 * 60 * 1000;

function toDate(timestamp) {
  return timestamp ? new Date(timestamp) : null;
}

async function saveProject(session) {
  if (!session.projectID) return;

  await pool.query(
    `INSERT INTO projects (id, directory)
     VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET
       directory = COALESCE(EXCLUDED.directory, projects.directory),
       updated_at = NOW()`,
    [session.projectID, session.location?.directory ?? null]
  );
}

async function saveSession(session) {
  await pool.query(
    `INSERT INTO sessions (
       id, project_id, title, provider_id, model_id,
       agent, directory, session_created_at,
       session_updated_at, session_cost,
       session_tokens, raw_session, collected_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
     ON CONFLICT (id) DO UPDATE SET
       project_id = EXCLUDED.project_id,
       title = EXCLUDED.title,
       provider_id = EXCLUDED.provider_id,
       model_id = EXCLUDED.model_id,
       agent = EXCLUDED.agent,
       directory = EXCLUDED.directory,
       session_created_at = EXCLUDED.session_created_at,
       session_updated_at = EXCLUDED.session_updated_at,
       session_cost = EXCLUDED.session_cost,
       session_tokens = EXCLUDED.session_tokens,
       raw_session = EXCLUDED.raw_session,
       collected_at = NOW()`,
    [
      session.id,
      session.projectID ?? null,
      session.title ?? null,
      session.model?.providerID ?? null,
      session.model?.id ?? null,
      session.agent ?? null,
      session.location?.directory ?? null,
      toDate(session.time?.created),
      toDate(session.time?.updated),
      session.cost ?? null,
      JSON.stringify(session.tokens ?? {}),
      JSON.stringify(session),
    ]
  );
}

async function getSyncState(sessionID) {
  const result = await pool.query(
    `SELECT last_scanned_message_created_at,
            last_session_updated_at
     FROM session_sync_state
     WHERE session_id = $1`,
    [sessionID]
  );

  return result.rows[0] ?? null;
}


async function saveUsageEvents(session, messages) {
  const events = messages.filter(
    (message) =>
      message.type === "assistant" &&
      message.tokens != null &&
      message.time?.completed
  );

  if (!events.length) return 0;

  const values = [];
  const parameters = [];
  const columnsPerRow = 16;

  for (const [index, message] of events.entries()) {
    const tokens = message.tokens;
    const model = message.model ?? session.model;
    const offset = index * columnsPerRow;

    values.push(
      `(${Array.from(
        { length: columnsPerRow },
        (_, i) => `$${offset + i + 1}`
      ).join(", ")})`
    );

    parameters.push(
      session.id,
      message.id,
      session.projectID ?? null,
      model?.providerID ?? null,
      model?.id ?? null,
      toDate(message.time.completed),
      tokens.input ?? null,
      tokens.output ?? null,
      tokens.reasoning ?? null,
      tokens.cache?.read ?? null,
      tokens.cache?.write ?? null,
      message.cost ?? null,
      "assistant_message",
      JSON.stringify({
        tokens,
        cost: message.cost ?? null,
        finish: message.finish ?? null,
        rawFinish: message.rawFinish ?? null,
      }),
      toDate(message.time.created),
      toDate(message.time.completed)
    );
  }

  await pool.query(
    `INSERT INTO usage_events (
       session_id, message_id, project_id,
       provider_id, model_id, occurred_at,
       input_tokens, output_tokens, reasoning_tokens,
       cache_read_tokens, cache_write_tokens,
       cost, usage_source, usage_payload,
       message_created_at, message_completed_at
     )
     VALUES ${values.join(", ")}
     ON CONFLICT (session_id, message_id) DO UPDATE SET
       project_id = EXCLUDED.project_id,
       provider_id = EXCLUDED.provider_id,
       model_id = EXCLUDED.model_id,
       occurred_at = EXCLUDED.occurred_at,
       input_tokens = EXCLUDED.input_tokens,
       output_tokens = EXCLUDED.output_tokens,
       reasoning_tokens = EXCLUDED.reasoning_tokens,
       cache_read_tokens = EXCLUDED.cache_read_tokens,
       cache_write_tokens = EXCLUDED.cache_write_tokens,
       cost = EXCLUDED.cost,
       usage_payload = EXCLUDED.usage_payload,
       message_created_at = COALESCE(
         EXCLUDED.message_created_at,
         usage_events.message_created_at
       ),
       message_completed_at = EXCLUDED.message_completed_at,
       captured_at = NOW()`,
    parameters
  );

  return events.length;
}



async function syncSession(session) {
  const state = await getSyncState(session.id);

  const sessionUpdatedAt = toDate(session.time?.updated);
  const previousUpdatedAt = state?.last_session_updated_at
    ? new Date(state.last_session_updated_at)
    : null;

  const analyticsSkipped = Boolean(
    state &&
    previousUpdatedAt &&
    sessionUpdatedAt &&
    sessionUpdatedAt <= previousUpdatedAt
  );

  // Ensure the parent session exists before archiving messages.
  if (!analyticsSkipped) {
    await saveProject(session);
    await saveSession(session);
  }

  // Archive is independent of analytics checkpoints.
  let archive = {
    skipped: false,
    messages: 0,
    pages: 0,
    error: null,
  };

  try {
    archive = await syncContextArchive(session);
  } catch (error) {
    archive.error = error.message;
    console.error(
      `[Archive] Failed for session ${session.id}:`,
      error.message
    );
  }

  // Analytics can skip unchanged sessions while archive still gets checked.
  if (analyticsSkipped) {
    return {
      skipped: true,
      events: 0,
      pages: 0,
      archive,
    };
  }

  const previousMessageAt = state?.last_scanned_message_created_at
    ? new Date(state.last_scanned_message_created_at)
    : null;

  const overlapBoundary = previousMessageAt
    ? previousMessageAt.getTime() - OVERLAP_MS
    : null;

  let cursor;
  let maxMessageCreatedAt = previousMessageAt;
  let totalEvents = 0;
  let pages = 0;

  const seenCursors = new Set();

  do {
    const result = await listSessionMessages({
      sessionID: session.id,
      limit: PAGE_SIZE,
      cursor,
    });

    const messages = result.data ?? [];
    pages++;

    for (const message of messages) {
      const createdAt = toDate(message.time?.created);

      if (
        createdAt &&
        (!maxMessageCreatedAt || createdAt > maxMessageCreatedAt)
      ) {
        maxMessageCreatedAt = createdAt;
      }
    }

    totalEvents += await saveUsageEvents(session, messages);

    const oldestMessageAt = messages.reduce((oldest, message) => {
      const createdAt = toDate(message.time?.created);

      if (!createdAt) return oldest;
      if (!oldest || createdAt < oldest) return createdAt;

      return oldest;
    }, null);

    if (
      overlapBoundary !== null &&
      oldestMessageAt &&
      oldestMessageAt.getTime() < overlapBoundary
    ) {
      break;
    }

    const nextCursor = result.cursor?.next;

    if (!nextCursor) break;

    if (seenCursors.has(nextCursor)) {
      throw new Error(`Repeated cursor for session ${session.id}`);
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (true);

  await pool.query(
    `INSERT INTO session_sync_state (
       session_id,
       last_scanned_message_created_at,
       last_session_updated_at,
       last_successful_sync_at,
       updated_at
     )
     VALUES ($1, $2, $3, NOW(), NOW())
     ON CONFLICT (session_id) DO UPDATE SET
       last_scanned_message_created_at =
         COALESCE(
           GREATEST(
             session_sync_state.last_scanned_message_created_at,
             EXCLUDED.last_scanned_message_created_at
           ),
           session_sync_state.last_scanned_message_created_at,
           EXCLUDED.last_scanned_message_created_at
         ),
       last_session_updated_at = EXCLUDED.last_session_updated_at,
       last_successful_sync_at = NOW(),
       updated_at = NOW()`,
    [
      session.id,
      maxMessageCreatedAt,
      sessionUpdatedAt,
    ]
  );

  return {
    skipped: false,
    events: totalEvents,
    pages,
    archive,
  };
}


export async function runIncrementalSync() {
  let cursor;
  let sessionsChecked = 0;
  let sessionsSynced = 0;
  let sessionsSkipped = 0;
  let eventsProcessed = 0;
  let messagePages = 0;
  let archivedMessages = 0;
  let archivePages = 0;
  let archiveErrors = 0;

  const seenCursors = new Set();

  console.log("[Collector] Starting incremental sync...");

  do {
    const result = await listSessions({
      limit: PAGE_SIZE,
      cursor,
    });

    const sessions = result.data ?? [];

    for (const session of sessions) {
      const result = await syncSession(session);

      archivedMessages += result.archive?.messages ?? 0;
      archivePages += result.archive?.pages ?? 0;

      if (result.archive?.error) {
        archiveErrors++;
      }
      sessionsChecked++;

      if (result.skipped) {
        sessionsSkipped++;
      } else {
        sessionsSynced++;
        eventsProcessed += result.events;
        messagePages += result.pages;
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

  const summary = {
    sessionsChecked,
    sessionsSynced,
    sessionsSkipped,
    eventsProcessed,
    messagePages,
    archivedMessages,
    archivePages,
    archiveErrors,
  };

  console.log("[Collector] Incremental sync completed.");
  console.log(summary);

  return summary;
}
