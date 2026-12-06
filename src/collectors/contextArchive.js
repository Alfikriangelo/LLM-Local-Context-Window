
import { createHash } from "node:crypto";
import { pool } from "../database/pool.js";
import { listSessionMessages } from "./opencodeCli.js";

const PAGE_SIZE = 100;
const OVERLAP_MS = 5 * 60 * 1000;

const MAX_STRING_LENGTH = 100_000;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 100;
const MAX_CONTENT_LENGTH = 500_000;

const SECRET_KEY_PATTERN =
    /password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|private[_-]?key|client[_-]?secret/i;

const BINARY_KEY_PATTERN =
    /^(data|base64|buffer|bytes|binary)$/i;

const SECRET_PATTERNS = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
    /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,})\b/g,
    /(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b\s*[:=]\s*["']?)([^"'`\s,;}]+)/gi,
    /(https?:\/\/[^:\s/@]+:)[^@\s/]+@/gi,
];

function normalizeUnicode(value) {
    let result = "";

    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);

        // PostgreSQL JSONB tidak menerima karakter NUL dan kontrol tertentu.
        if (
            (code >= 0x0000 && code <= 0x0008) ||
            code === 0x000B ||
            code === 0x000C ||
            (code >= 0x000E && code <= 0x001F)
        ) {
            result += "\uFFFD";
            continue;
        }

        // Periksa pasangan UTF-16 high surrogate.
        if (code >= 0xD800 && code <= 0xDBFF) {
            const next = value.charCodeAt(i + 1);

            if (next >= 0xDC00 && next <= 0xDFFF) {
                result += value[i] + value[i + 1];
                i++;
            } else {
                result += "\uFFFD";
            }

            continue;
        }

        // Low surrogate tanpa pasangan.
        if (code >= 0xDC00 && code <= 0xDFFF) {
            result += "\uFFFD";
            continue;
        }

        result += value[i];
    }

    return result;
}


function redactString(input) {
    let value = normalizeUnicode(input);
    let redacted = value !== input;

    for (const pattern of SECRET_PATTERNS) {
        pattern.lastIndex = 0;

        const next = value.replace(pattern, (...args) => {
            redacted = true;

            // Preserve the key/value prefix for assignment patterns.
            if (args.length >= 4 && pattern === SECRET_PATTERNS[3]) {
                return `${args[1]}[REDACTED]`;
            }

            // Preserve the username prefix in credential-bearing URLs.
            if (pattern === SECRET_PATTERNS[4]) {
                return `${args[1]}[REDACTED]@`;
            }

            return "[REDACTED]";
        });

        value = next;
    }

    if (value.length > MAX_STRING_LENGTH) {
        value = `${value.slice(0, MAX_STRING_LENGTH)}\n[TRUNCATED]`;
    }

    return { value, redacted };
}

function sanitizeValue(value, depth = 0) {
    if (depth > 8) {
        return { value: "[MAX_DEPTH]", redacted: false };
    }

    if (typeof value === "string") {
        return redactString(value);
    }

    if (
        value === null ||
        typeof value === "number" ||
        typeof value === "boolean"
    ) {
        return { value, redacted: false };
    }

    if (Array.isArray(value)) {
        let redacted = false;

        const sanitized = value
            .slice(0, MAX_ARRAY_ITEMS)
            .map((item) => {
                const result = sanitizeValue(item, depth + 1);
                redacted ||= result.redacted;
                return result.value;
            });

        if (value.length > MAX_ARRAY_ITEMS) {
            sanitized.push("[TRUNCATED_ITEMS]");
        }

        return { value: sanitized, redacted };
    }

    if (typeof value === "object") {
        let redacted = false;
        const sanitized = {};

        for (const [originalKey, item] of Object.entries(value).slice(
            0,
            MAX_OBJECT_KEYS
        )) {
            const keyResult = redactString(originalKey);
            const key = keyResult.value;

            redacted ||= keyResult.redacted;

            if (BINARY_KEY_PATTERN.test(key)) {
                sanitized[key] = "[BINARY_CONTENT_OMITTED]";
                continue;
            }

            if (SECRET_KEY_PATTERN.test(key)) {
                sanitized[key] = "[REDACTED]";
                redacted = true;
                continue;
            }

            const result = sanitizeValue(item, depth + 1);
            sanitized[key] = result.value;
            redacted ||= result.redacted;
        }

        return { value: sanitized, redacted };
    }

    return { value: null, redacted: false };
}

function sanitizeMessageContent(content) {
    const items = Array.isArray(content) ? content : [content];

    // Never archive assistant reasoning or thinking blocks.
    const allowedItems = items.filter((item) => {
        if (!item || typeof item !== "object") return true;

        const type = String(item.type ?? "").toLowerCase();

        return !type.includes("reasoning") && !type.includes("thinking");
    });

    const result = sanitizeValue(allowedItems);

    let serialized = JSON.stringify(result.value);

    if (serialized.length > MAX_CONTENT_LENGTH) {
        serialized = JSON.stringify([
            {
                type: "archive_truncated",
                text: serialized.slice(0, MAX_CONTENT_LENGTH),
            },
        ]);
    }

    const sanitizedContent = JSON.parse(serialized);

    return {
        content: sanitizedContent,
        redacted: result.redacted,
        hash: createHash("sha256")
            .update(serialized)
            .digest("hex"),
        contentText: extractText(sanitizedContent),
    };
}

function extractText(value, depth = 0) {
    if (depth > 8 || value == null) return "";

    if (typeof value === "string") return value;

    if (Array.isArray(value)) {
        return value
            .map((item) => extractText(item, depth + 1))
            .filter(Boolean)
            .join("\n");
    }

    if (typeof value === "object") {
        return Object.entries(value)
            .filter(([key]) => {
                return !SECRET_KEY_PATTERN.test(key) &&
                    !BINARY_KEY_PATTERN.test(key);
            })
            .map(([, item]) => extractText(item, depth + 1))
            .filter(Boolean)
            .join("\n");
    }

    return "";
}

function toDate(timestamp) {
    return timestamp ? new Date(timestamp) : null;
}

function buildUserContent(message) {
    const text = typeof message.text === "string" ? message.text : "";

    if (!text.trim()) {
        return [];
    }

    return [
        {
            type: "text",
            text,
        },
    ];
}

function normalizeMessage(session, message) {
    if (!["user", "assistant"].includes(message.type)) {
        return null;
    }

    // OpenCode user messages expose text via `message.text`, not `content`.
    const rawContent =
        message.type === "user"
            ? buildUserContent(message)
            : message.content ?? [];

    const sanitized = sanitizeMessageContent(rawContent);

    const model = message.model ?? session.model;

    const metadata = {
        agent: message.agent ?? null,
        finish: message.finish ?? null,
        model_variant: model?.variant ?? null,
    };

    if (message.type === "user") {
        metadata.files_count = Array.isArray(message.files)
            ? message.files.length
            : 0;
        metadata.agents = sanitizeValue(
            Array.isArray(message.agents) ? message.agents.slice(0, 10) : []
        ).value;
    }

    return {
        sessionID: session.id,
        messageID: message.id,
        projectID: session.projectID ?? null,
        messageType: message.type,
        agent: message.agent ?? session.agent ?? null,
        providerID: model?.providerID ?? null,
        modelID: model?.id ?? null,
        createdAt: toDate(message.time?.created),
        completedAt: toDate(message.time?.completed),
        content: sanitized.content,
        contentText: sanitized.contentText,
        metadata,
        contentHash: sanitized.hash,
        isRedacted: sanitized.redacted,
    };
}

async function saveContextMessages(session, messages, { onlyUser = false } = {}) {
    const normalized = messages
        .filter((message) => !onlyUser || message.type === "user")
        .map((message) => normalizeMessage(session, message))
        .filter(Boolean);

    if (!normalized.length) return 0;

    const values = [];
    const parameters = [];
    const columnsPerRow = 15;

    for (const [index, message] of normalized.entries()) {
        const offset = index * columnsPerRow;

        values.push(
            `(${Array.from(
                { length: columnsPerRow },
                (_, i) => `$${offset + i + 1}`
            ).join(", ")})`
        );

        parameters.push(
            message.sessionID,
            message.messageID,
            message.projectID,
            message.messageType,
            message.agent,
            message.providerID,
            message.modelID,
            message.createdAt,
            message.completedAt,
            JSON.stringify(message.content),
            message.contentText,
            JSON.stringify(message.metadata),
            message.contentHash,
            message.isRedacted,
            new Date()
        );
    }

    await pool.query(
        `INSERT INTO context_messages (
       session_id,
       message_id,
       project_id,
       message_type,
       agent,
       provider_id,
       model_id,
       message_created_at,
       message_completed_at,
       content,
       content_text,
       metadata,
       content_hash,
       is_redacted,
       archived_at
     )
     VALUES ${values.join(", ")}
     ON CONFLICT (session_id, message_id) DO UPDATE SET
       project_id = EXCLUDED.project_id,
       message_type = EXCLUDED.message_type,
       agent = EXCLUDED.agent,
       provider_id = EXCLUDED.provider_id,
       model_id = EXCLUDED.model_id,
       message_created_at = EXCLUDED.message_created_at,
       message_completed_at = EXCLUDED.message_completed_at,
       content = EXCLUDED.content,
       content_text = EXCLUDED.content_text,
       metadata = EXCLUDED.metadata,
       content_hash = EXCLUDED.content_hash,
       is_redacted = EXCLUDED.is_redacted,
       archived_at = NOW()`,
        parameters
    );

    return normalized.length;
}

async function getArchiveState(sessionID) {
    const result = await pool.query(
        `SELECT
       last_scanned_message_created_at,
       full_backfill_completed_at,
       last_session_updated_at
     FROM context_archive_sync_state
     WHERE session_id = $1`,
        [sessionID]
    );

    return result.rows[0] ?? null;
}

async function saveArchiveState({
    sessionID,
    maxMessageCreatedAt,
    sessionUpdatedAt,
    completedBackfill,
}) {
    await pool.query(
        `INSERT INTO context_archive_sync_state (
       session_id,
       last_scanned_message_created_at,
       full_backfill_completed_at,
       last_session_updated_at,
       last_successful_sync_at,
       updated_at
     )
     VALUES ($1, $2, $3, $4, NOW(), NOW())
     ON CONFLICT (session_id) DO UPDATE SET
       last_scanned_message_created_at =
         COALESCE(
           GREATEST(
             context_archive_sync_state.last_scanned_message_created_at,
             EXCLUDED.last_scanned_message_created_at
           ),
           context_archive_sync_state.last_scanned_message_created_at,
           EXCLUDED.last_scanned_message_created_at
         ),
       full_backfill_completed_at =
         COALESCE(
           context_archive_sync_state.full_backfill_completed_at,
           EXCLUDED.full_backfill_completed_at
         ),
       last_session_updated_at = EXCLUDED.last_session_updated_at,
       last_successful_sync_at = NOW(),
       updated_at = NOW()`,
        [
            sessionID,
            maxMessageCreatedAt,
            completedBackfill ? new Date() : null,
            sessionUpdatedAt,
        ]
    );
}

export async function syncContextArchive(
    session,
    { force = false, onlyUser = false } = {}
) {
    const state = await getArchiveState(session.id);
    const sessionUpdatedAt = toDate(session.time?.updated);

    if (
        !force &&
        state?.full_backfill_completed_at &&
        state.last_session_updated_at &&
        sessionUpdatedAt &&
        sessionUpdatedAt <= new Date(state.last_session_updated_at)
    ) {
        return {
            skipped: true,
            messages: 0,
            pages: 0,
            backfillCompleted: true,
        };
    }

    const isInitialBackfill = !state?.full_backfill_completed_at;

    const previousMessageAt = state?.last_scanned_message_created_at
        ? new Date(state.last_scanned_message_created_at)
        : null;

    // Force re-archive must scan the full history, not just the overlap window.
    const overlapBoundary =
        !force && !isInitialBackfill && previousMessageAt
            ? previousMessageAt.getTime() - OVERLAP_MS
            : null;

    let cursor;
    let maxMessageCreatedAt = previousMessageAt;
    let totalMessages = 0;
    let pages = 0;
    let backfillCompleted = false;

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

        totalMessages += await saveContextMessages(session, messages, {
            onlyUser,
        });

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

        if (!nextCursor) {
            backfillCompleted = isInitialBackfill;
            break;
        }

        if (seenCursors.has(nextCursor)) {
            throw new Error(
                `Repeated archive cursor for session ${session.id}`
            );
        }

        seenCursors.add(nextCursor);
        cursor = nextCursor;
    } while (true);

    await saveArchiveState({
        sessionID: session.id,
        maxMessageCreatedAt,
        sessionUpdatedAt,
        completedBackfill: backfillCompleted,
    });

    return {
        skipped: false,
        messages: totalMessages,
        pages,
        backfillCompleted:
            backfillCompleted || Boolean(state?.full_backfill_completed_at),
    };
}
