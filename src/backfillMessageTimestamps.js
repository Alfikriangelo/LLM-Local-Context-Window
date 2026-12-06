
import { pool } from "./database/pool.js";
import {
    listSessions,
    listSessionMessages,
} from "./collectors/opencodeCli.js";

const PAGE_SIZE = 100;

function toDate(timestamp) {
    return timestamp ? new Date(timestamp) : null;
}

async function backfillPage(sessionID, messages) {
    // Only assistant messages that have usage data can match usage_events.
    const candidates = messages.filter(
        (message) =>
            message.type === "assistant" &&
            message.tokens != null &&
            message.id
    );

    if (candidates.length === 0) {
        return {
            checked: 0,
            updated: 0,
        };
    }

    const parameters = [];
    const values = [];

    for (const [index, message] of candidates.entries()) {
        const offset = index * 4;

        values.push(
            `($${offset + 1}::text, $${offset + 2}::text, $${offset + 3}::timestamptz, $${offset + 4}::timestamptz)`
        );

        parameters.push(
            sessionID,
            message.id,
            toDate(message.time?.created),
            toDate(message.time?.completed)
        );
    }


    const result = await pool.query(
        `UPDATE usage_events AS ue
     SET
       message_created_at = COALESCE(
         v.created_at,
         ue.message_created_at
       ),
       message_completed_at = COALESCE(
         v.completed_at,
         ue.message_completed_at
       )
     FROM (
       VALUES ${values.join(", ")}
     ) AS v(session_id, message_id, created_at, completed_at)
     WHERE ue.session_id = v.session_id
       AND ue.message_id = v.message_id
       AND (
         (
           ue.message_created_at IS NULL
           AND v.created_at IS NOT NULL
         )
         OR
         (
           ue.message_completed_at IS NULL
           AND v.completed_at IS NOT NULL
         )
       )
     RETURNING ue.message_id`,
        parameters
    );


    return {
        checked: candidates.length,
        updated: result.rowCount,
    };
}

async function backfillSession(session) {
    let cursor;
    let pages = 0;
    let messagesChecked = 0;
    let timestampsUpdated = 0;

    const seenCursors = new Set();

    do {
        const result = await listSessionMessages({
            sessionID: session.id,
            limit: PAGE_SIZE,
            cursor,
        });

        pages++;

        const pageResult = await backfillPage(
            session.id,
            result.data ?? []
        );

        messagesChecked += pageResult.checked;
        timestampsUpdated += pageResult.updated;

        const nextCursor = result.cursor?.next;

        if (!nextCursor) break;

        if (seenCursors.has(nextCursor)) {
            throw new Error(
                `Repeated message cursor for session ${session.id}`
            );
        }

        seenCursors.add(nextCursor);
        cursor = nextCursor;
    } while (true);

    return {
        pages,
        messagesChecked,
        timestampsUpdated,
    };
}

async function runBackfill() {
    let cursor;

    const totals = {
        sessionsChecked: 0,
        messagePages: 0,
        messagesChecked: 0,
        timestampsUpdated: 0,
    };

    const seenCursors = new Set();

    console.log("[Backfill] Starting historical timestamp backfill...");

    do {
        const result = await listSessions({
            limit: PAGE_SIZE,
            cursor,
        });

        for (const session of result.data ?? []) {
            const stats = await backfillSession(session);

            totals.sessionsChecked++;
            totals.messagePages += stats.pages;
            totals.messagesChecked += stats.messagesChecked;
            totals.timestampsUpdated += stats.timestampsUpdated;

            if (totals.sessionsChecked % 25 === 0) {
                console.log(
                    `[Backfill] Progress: ${totals.sessionsChecked} sessions, ` +
                    `${totals.timestampsUpdated} timestamps updated`
                );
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

    console.log("[Backfill] Completed.");
    console.log(totals);

    return totals;
}

async function main() {
    try {
        await runBackfill();
    } catch (error) {
        console.error("[Backfill] Failed:", error.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

main();
