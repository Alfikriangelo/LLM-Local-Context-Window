import { createHash } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "../database/pool.js";
import { scrubSensitiveText } from "./redact.js";

const MAX_CONTENT_CHARS = 1200;
const MAX_QUOTE_CHARS = 240;
const MAX_CANDIDATES = 200;
const MAX_EVIDENCE = 12;

const ISSUE_PATTERN =
  /(error|bug|gagal|failed|exception|masalah|rusak|tidak bisa|forbidden|invalid|crash|traceback)/i;

const ASSISTANT_ISSUE_PATTERN =
  /(root cause|penyebab|error ini|masalahnya|bug|exception|traceback|gagal karena|failed because|race condition|database error|query error)/i;

const NO_ISSUE_PATTERN =
  /(tidak ada error|no error|0 error|tanpa error|0 failed|semua test lulus)/i;

const COMPLETION_PATTERN =
  /(selesai|berhasil|sudah (?:di|saya|kita)|telah|fixed|implemented|updated|patch|root cause|penyebab|sintaks valid|syntax valid|test(?:s)? (?:pass|lulus)|migration|migrate)/i;

const PROGRESS_PATTERN =
  /^(mari|saya akan|saya perlu|saya cek|saya sudah mema?hami|saya sudah paham|saya telah mema?hami|saya telah paham|saya memahami|saya paham|saya mengerti|saya mulai|saya akan mulai|let me|i will|i'll|now update|sekarang saya)/i;

const DECISION_PATTERN =
  /(harus|jangan|wajib|pakai|gunakan|ganti|seharusnya|lebih baik|pilih|must|should|only|hanya)/i;

const FILE_PATTERN =
  /\b[\w./\\-]+\.(?:js|ts|tsx|jsx|sql|json|md|css|html|php|py|go|java|yml|yaml|env|txt)\b/i;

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
      "Usage:",
      "  node src/memory/extractCandidates.js --session <sessionID>",
      "  node src/memory/extractCandidates.js --all [options]",
      "",
      "Options for --all:",
      "  --project <id|directory>  Only sessions from one project",
      "  --only-missing            Skip sessions that already have a JSON file",
      "  --limit <n>               Max sessions to process",
      "  --quiet                   Hide per-session candidate titles",
    ].join("\n")
  );
}

function cleanText(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();

  if (text.length <= maxLength) return text;

  return `${text.slice(0, maxLength - 3)}...`;
}

function makeTitle(text) {
  const clean = cleanText(text, 300);
  const sentence = clean.match(/^(.{10,120}?[.!?])\s/);

  return cleanText(sentence ? sentence[1] : clean.slice(0, 100), 100);
}

const TITLE_NOISE_PATTERN =
  /^(satu edit gagal|perubahan telah diterapkan|mari\b|sintaks|semua sintaks|semua tes|semua \d+ tes|test \d+ gagal|jalankan tes|perbarui test|berikut ringkasan|berikut yang berubah|berikut perubahan|ringkasan perubahan|selesai\b|patch selesai|sudah selesai|ditemukan\b|tidak berhasil|bisa\b|keduanya sudah benar|jawaban\b)/i;

function makeAssistantTitle(text, preferredPattern) {
  const clean = String(text ?? "").trim().slice(0, 2000);
  const sentences = clean
    .split(/\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[#*\-\s]+/, "").trim())
    .filter(Boolean);

  if (!sentences.length) return makeTitle(clean);

  const meaningful = sentences.filter(
    (sentence) => !TITLE_NOISE_PATTERN.test(sentence)
  );

  const pool = meaningful.length ? meaningful : sentences;
  const preferred = preferredPattern
    ? pool.find(
        (sentence) =>
          preferredPattern.test(sentence) && sentence.length >= 20
      )
    : null;

  const chosen = preferred ?? pool[0] ?? clean;
  let title = chosen;

  if (title.length < 40) {
    const index = sentences.indexOf(chosen);

    for (
      let cursor = index + 1;
      cursor < sentences.length && title.length < 40;
      cursor++
    ) {
      title = `${title} ${sentences[cursor]}`;
    }
  }

  return cleanText(title.replace(/\*\*/g, ""), 120);
}

function isProgressText(text) {
  const clean = cleanText(text, 200).replace(/^[#*\-\s]+/, "");

  return PROGRESS_PATTERN.test(clean);
}

function pickTitleText(texts) {
  const candidates = texts.filter(
    (item) => cleanText(item.text, 500).length >= 40
  );

  if (!candidates.length) return texts[0]?.text ?? "";

  const rootCause = candidates.find((item) =>
    ASSISTANT_ISSUE_PATTERN.test(item.text)
  );

  if (rootCause) return rootCause.text;

  const completion = [...candidates]
    .reverse()
    .find((item) => COMPLETION_PATTERN.test(item.text));

  if (completion) return completion.text;

  return [...candidates].sort(
    (left, right) => right.text.length - left.text.length
  )[0].text;
}

function normalizeKey(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 400);
}

function hashText(text) {
  return createHash("sha256").update(text).digest("hex");
}

function textFromContent(content) {
  if (!Array.isArray(content)) return "";

  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function pathOf(input) {
  const value = input?.path ?? input?.filePath;

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function commandOf(input) {
  const value = input?.command;

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringifyValue(value) {
  if (value == null) return "";

  if (typeof value === "string") return value;

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function baseName(filePath) {
  const parts = String(filePath).split(/[\\/]/);

  return parts[parts.length - 1] || filePath;
}

function normalizePath(filePath) {
  return String(filePath).replace(/\\/g, "/");
}

function isProjectFile(filePath, projectDirectory) {
  if (!filePath) return false;

  const file = normalizePath(filePath);

  if (!/^[A-Za-z]:\//.test(file) && !file.startsWith("/")) {
    return true;
  }

  if (!projectDirectory) return false;

  const directory = normalizePath(projectDirectory).replace(/\/$/, "");

  return file.toLowerCase().startsWith(`${directory.toLowerCase()}/`);
}

function displayPath(filePath, projectDirectory) {
  if (!projectDirectory) return filePath;

  const file = normalizePath(filePath);
  const directory = normalizePath(projectDirectory).replace(/\/$/, "");

  if (file.toLowerCase().startsWith(`${directory.toLowerCase()}/`)) {
    return file.slice(directory.length + 1);
  }

  return filePath;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function hasFilePath(text) {
  return FILE_PATTERN.test(text);
}

function toolQuote(tool) {
  if (["edit", "write"].includes(tool.name)) {
    return cleanText(`${tool.name} ${pathOf(tool.input) ?? ""}`, MAX_QUOTE_CHARS);
  }

  if (["shell", "bash"].includes(tool.name)) {
    return cleanText(
      `${tool.name} ${commandOf(tool.input) ?? ""}`,
      MAX_QUOTE_CHARS
    );
  }

  return cleanText(`${tool.name} ${tool.status ?? ""}`, MAX_QUOTE_CHARS);
}

function toolEvidence(tool) {
  return {
    messageId: tool.messageId,
    role: "assistant",
    part: "tool",
    tool: tool.name,
    quote: toolQuote(tool),
  };
}

async function loadSession(sessionID) {
  const result = await pool.query(
    `SELECT
       s.id,
       s.title,
       s.project_id,
       p.directory
     FROM sessions s
     LEFT JOIN projects p ON p.id = s.project_id
     WHERE s.id = $1`,
    [sessionID]
  );

  if (!result.rowCount) {
    throw new Error(`Session not found: ${sessionID}`);
  }

  return result.rows[0];
}

async function loadMessages(sessionID) {
  const result = await pool.query(
    `SELECT
       id,
       message_id,
       message_type,
       message_created_at,
       content
     FROM context_messages
     WHERE session_id = $1
     ORDER BY message_created_at ASC NULLS LAST, id ASC`,
    [sessionID]
  );

  return result.rows;
}

function buildTimeline(rows) {
  const timeline = [];

  for (const row of rows) {
    const content = Array.isArray(row.content) ? row.content : [];

    if (row.message_type === "user") {
      timeline.push({
        kind: "user",
        messageId: row.message_id,
        dbId: String(row.id),
        at: row.message_created_at,
        text: textFromContent(content),
      });

      continue;
    }

    content.forEach((part, partIndex) => {
      if (part?.type === "text" && typeof part.text === "string") {
        timeline.push({
          kind: "assistant_text",
          messageId: row.message_id,
          dbId: String(row.id),
          at: row.message_created_at,
          partIndex,
          text: part.text,
        });

        return;
      }

      if (part?.type === "tool") {
        timeline.push({
          kind: "tool",
          messageId: row.message_id,
          dbId: String(row.id),
          at: row.message_created_at,
          partIndex,
          name: part.name ?? "unknown",
          status: part.state?.status ?? null,
          input: part.state?.input ?? {},
          error: part.state?.error ?? null,
        });
      }
    });
  }

  return timeline;
}

function segmentEpisodes(timeline) {
  const episodes = [];
  let current = null;

  for (const item of timeline) {
    if (item.kind === "user") {
      if (current) episodes.push(current);

      current = {
        user: item,
        assistantTexts: [],
        tools: [],
      };

      continue;
    }

    if (!current) {
      current = {
        user: null,
        assistantTexts: [],
        tools: [],
      };
    }

    if (item.kind === "assistant_text") {
      current.assistantTexts.push(item);
    } else {
      current.tools.push(item);
    }
  }

  if (current) episodes.push(current);

  return episodes;
}

function buildUserCandidate(episode) {
  if (!episode.user) return null;

  const text = cleanText(episode.user.text, MAX_CONTENT_CHARS);

  if (text.length < 20) return null;

  const isIssue = ISSUE_PATTERN.test(text);
  const isDecision = DECISION_PATTERN.test(text);

  return {
    category: isIssue ? "issue" : isDecision ? "decision" : "general",
    title: makeTitle(text),
    content: text,
    confidence: isIssue ? 0.6 : isDecision ? 0.55 : 0.4,
    importance: isIssue ? 4 : isDecision ? 3 : 2,
    candidateType: "user_intent",
    verification: "user_stated",
    signals: [
      "user_message",
      ...(isIssue ? ["issue_language"] : []),
      ...(isDecision ? ["decision_language"] : []),
    ],
    evidence: [
      {
        messageId: episode.user.messageId,
        role: "user",
        part: "text",
        quote: cleanText(text, MAX_QUOTE_CHARS),
      },
    ],
  };
}

function buildAssistantCandidate(episode, projectDirectory) {
  const edits = episode.tools
    .filter((tool) => ["edit", "write"].includes(tool.name))
    .filter((tool) => isProjectFile(pathOf(tool.input), projectDirectory));

  const nonProgress = episode.assistantTexts.filter(
    (item) => !isProgressText(item.text)
  );

  const strongTexts = nonProgress.filter(
    (item) =>
      COMPLETION_PATTERN.test(item.text) ||
      ASSISTANT_ISSUE_PATTERN.test(item.text) ||
      hasFilePath(item.text)
  );

  const relevantTexts = strongTexts.length
    ? strongTexts
    : edits.length
      ? nonProgress.slice(-2)
      : [];

  if (!relevantTexts.length) return null;

  const files = unique(
    edits.map((tool) => displayPath(pathOf(tool.input), projectDirectory))
  );

  const combined = relevantTexts.map((item) => item.text).join("\n\n");

  const isIssue = relevantTexts.some(
    (item) =>
      ASSISTANT_ISSUE_PATTERN.test(item.text) &&
      !NO_ISSUE_PATTERN.test(item.text)
  );

  const contentParts = [combined];

  if (files.length) {
    contentParts.push(`Files: ${files.slice(0, 10).join(", ")}`);
  }

  const titleSource = pickTitleText(relevantTexts);
  const titlePattern = ASSISTANT_ISSUE_PATTERN.test(titleSource)
    ? ASSISTANT_ISSUE_PATTERN
    : COMPLETION_PATTERN;

  return {
    category: isIssue ? "issue" : "implementation",
    title: makeAssistantTitle(combined, titlePattern),
    content: cleanText(contentParts.join("\n"), MAX_CONTENT_CHARS),
    confidence: edits.length ? 0.65 : 0.5,
    importance: edits.length || files.length ? 4 : 3,
    candidateType: "assistant_report",
    verification: "unverified",
    signals: [
      "assistant_claim",
      ...(edits.length ? ["tool_edit"] : []),
      ...(files.length ? ["file_reference"] : []),
      ...(isIssue ? ["issue_language"] : []),
    ],
    evidence: [
      ...relevantTexts.slice(0, 5).map((item) => ({
        messageId: item.messageId,
        role: "assistant",
        part: "text",
        quote: cleanText(item.text, MAX_QUOTE_CHARS),
      })),
      ...edits.slice(0, 10).map(toolEvidence),
    ],
  };
}

function buildToolCandidate(episode, projectDirectory) {
  const projectEdits = episode.tools
    .filter((tool) => ["edit", "write"].includes(tool.name))
    .filter((tool) => isProjectFile(pathOf(tool.input), projectDirectory));

  const shellTools = episode.tools.filter(
    (tool) =>
      ["shell", "bash"].includes(tool.name) && commandOf(tool.input)
  );

  if (!projectEdits.length && !shellTools.length) return null;

  const files = unique(
    projectEdits.map((tool) => displayPath(pathOf(tool.input), projectDirectory))
  );

  const commands = unique(
    shellTools.map((tool) => commandOf(tool.input))
  );

  const parts = [];

  if (files.length) {
    parts.push(`Files changed: ${files.slice(0, 10).join(", ")}`);
  }

  if (commands.length) {
    parts.push(`Commands: ${commands.slice(0, 5).join(" | ")}`);
  }

  return {
    category: "implementation",
    title: files.length
      ? `Changes in ${baseName(files[0])}`
      : "Shell actions",
    content: cleanText(parts.join(". "), 800),
    confidence: 0.45,
    importance: 3,
    candidateType: "tool_evidence",
    verification: "tool_observed",
    signals: ["tool_action", files.length ? "edit" : "shell"],
    evidence: [...projectEdits, ...shellTools]
      .slice(0, 10)
      .map(toolEvidence),
  };
}

function buildToolErrorCandidates(episode) {
  return episode.tools
    .filter((tool) => tool.status === "error")
    .map((tool) => {
      const errorText = cleanText(stringifyValue(tool.error), 300);

      if (!errorText) return null;

      const context = episode.user
        ? cleanText(episode.user.text, 200)
        : "";

      return {
        category: "issue",
        title: episode.user
          ? `Tool ${tool.name} failed: ${makeTitle(episode.user.text)}`
          : `Tool ${tool.name} failed`,
        content: [
          context ? `During: ${context}` : "",
          `Tool ${tool.name} failed: ${errorText}`,
        ]
          .filter(Boolean)
          .join("\n"),
        confidence: 0.55,
        importance: 4,
        candidateType: "tool_error",
        verification: "tool_observed",
        signals: ["tool_error"],
        evidence: [
          toolEvidence(tool),
          ...(episode.user
            ? [
                {
                  messageId: episode.user.messageId,
                  role: "user",
                  part: "text",
                  quote: cleanText(episode.user.text, MAX_QUOTE_CHARS),
                },
              ]
            : []),
        ],
      };
    })
    .filter(Boolean);
}

function evidenceKey(evidence) {
  return `${evidence.messageId}|${evidence.part}|${evidence.tool ?? ""}|${
    evidence.quote
  }`;
}

function mergeEvidence(left, right) {
  const merged = new Map();

  for (const evidence of [...left, ...right]) {
    merged.set(evidenceKey(evidence), evidence);
  }

  return [...merged.values()];
}

function addCandidate(candidates, candidate) {
  if (!candidate) return;

  const key = `${candidate.category}:${normalizeKey(candidate.content)}`;
  const existing = candidates.get(key);

  if (!existing) {
    candidates.set(key, candidate);
    return;
  }

  existing.confidence = Math.max(existing.confidence, candidate.confidence);
  existing.importance = Math.max(existing.importance, candidate.importance);
  existing.evidence = mergeEvidence(existing.evidence, candidate.evidence);
  existing.signals = [...new Set([...existing.signals, ...candidate.signals])];
}

function finalizeCandidates(candidates) {
  return [...candidates.values()]
    .map((candidate) => {
      const title = scrubSensitiveText(candidate.title);
      const content = scrubSensitiveText(candidate.content);
      const contentHash = hashText(
        `${candidate.category}\n${normalizeKey(content)}`
      );

      return {
        id: `cand_${contentHash.slice(0, 12)}`,
        ...candidate,
        title,
        content,
        contentHash,
        evidence: candidate.evidence.slice(0, MAX_EVIDENCE).map((evidence) => ({
          ...evidence,
          quote: scrubSensitiveText(evidence.quote),
        })),
      };
    })
    .sort((left, right) => {
      if (right.importance !== left.importance) {
        return right.importance - left.importance;
      }

      if (right.confidence !== left.confidence) {
        return right.confidence - left.confidence;
      }

      return left.title.localeCompare(right.title);
    })
    .slice(0, MAX_CANDIDATES);
}

function countByCategory(candidates) {
  return candidates.reduce((counts, candidate) => {
    counts[candidate.category] = (counts[candidate.category] ?? 0) + 1;

    return counts;
  }, {});
}

function printSummary({ session, stats, candidates, outputPath }) {
  console.log(`[Memory] Session: ${session.title ?? "(untitled)"} (${session.id})`);
  console.log("[Memory] Stats:", stats);
  console.log(
    `[Memory] Candidates: ${candidates.length}`,
    countByCategory(candidates)
  );

  console.log("[Memory] Top candidates:");

  for (const [index, candidate] of candidates.slice(0, 20).entries()) {
    console.log(
      `  ${String(index + 1).padStart(2, " ")}. ${candidate.category.padEnd(
        14,
        " "
      )} conf=${candidate.confidence.toFixed(2)} imp=${
        candidate.importance
      } evidence=${candidate.evidence.length} ${candidate.title}`
    );
  }

  console.log(`[Memory] Wrote ${outputPath}`);
}

function buildSessionOutput(session, rows) {
  const timeline = buildTimeline(rows);
  const episodes = segmentEpisodes(timeline);

  const candidates = new Map();

  for (const episode of episodes) {
    addCandidate(candidates, buildUserCandidate(episode));

    const assistantCandidate = buildAssistantCandidate(
      episode,
      session.directory
    );

    addCandidate(candidates, assistantCandidate);

    if (!assistantCandidate) {
      addCandidate(candidates, buildToolCandidate(episode, session.directory));
    }

    for (const candidate of buildToolErrorCandidates(episode)) {
      addCandidate(candidates, candidate);
    }
  }

  const finalized = finalizeCandidates(candidates);

  const stats = {
    messages: rows.length,
    userMessages: timeline.filter((item) => item.kind === "user").length,
    assistantTextParts: timeline.filter((item) => item.kind === "assistant_text")
      .length,
    toolCalls: timeline.filter((item) => item.kind === "tool").length,
    episodes: episodes.length,
    candidates: finalized.length,
    byCategory: countByCategory(finalized),
  };

  const output = {
    version: 1,
    generatedAt: new Date().toISOString(),
    projectId: session.project_id,
    session: {
      id: session.id,
      title: session.title,
      directory: session.directory,
    },
    stats,
    candidates: finalized,
  };

  return { output, stats, candidates: finalized };
}

async function writeSessionOutput(outputDir, session, output) {
  const outputPath = path.join(outputDir, `${session.id}.json`);

  await writeFile(outputPath, JSON.stringify(output, null, 2), "utf8");

  return outputPath;
}

async function listSessions({ project }) {
  const params = [];
  let where = "";

  if (project) {
    params.push(project);
    where = "WHERE (s.project_id = $1 OR p.directory = $1)";
  }

  const result = await pool.query(
    `SELECT s.id, s.title, s.project_id, p.directory
     FROM sessions s
     LEFT JOIN projects p ON p.id = s.project_id
     JOIN (
       SELECT DISTINCT session_id
       FROM context_messages
     ) archived ON archived.session_id = s.id
     ${where}
     ORDER BY s.id ASC`,
    params
  );

  return result.rows;
}

async function runSingle(sessionID, outputDir) {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionID)) {
    throw new Error("Invalid session ID");
  }

  const session = await loadSession(sessionID);
  const rows = await loadMessages(sessionID);
  const { output, stats, candidates } = buildSessionOutput(session, rows);

  const outputPath = await writeSessionOutput(outputDir, session, output);

  printSummary({
    session,
    stats,
    candidates,
    outputPath: path.relative(process.cwd(), outputPath),
  });
}

async function runAll(args, outputDir) {
  const project = typeof args.project === "string" ? args.project : null;
  const onlyMissing = args["only-missing"] === true;
  const quiet = args.quiet === true;
  const limit = args.limit === undefined ? 0 : Number(args.limit);

  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("Invalid --limit");
  }

  await mkdir(outputDir, { recursive: true });

  const existing = new Set(
    (await readdir(outputDir).catch(() => [])).filter((name) =>
      name.endsWith(".json")
    )
  );

  let sessions = await listSessions({ project });

  if (onlyMissing) {
    sessions = sessions.filter(
      (session) => !existing.has(`${session.id}.json`)
    );
  }

  if (limit) sessions = sessions.slice(0, limit);

  console.log(`[Memory] Sessions to extract: ${sessions.length}`);

  const summary = {
    sessions: 0,
    failed: 0,
    candidates: 0,
    messages: 0,
    byCategory: {},
    files: [],
  };

  for (const [index, session] of sessions.entries()) {
    try {
      const rows = await loadMessages(session.id);
      const { output, stats, candidates } = buildSessionOutput(session, rows);

      await writeSessionOutput(outputDir, session, output);

      summary.sessions++;
      summary.candidates += candidates.length;
      summary.messages += stats.messages;

      for (const [category, count] of Object.entries(stats.byCategory)) {
        summary.byCategory[category] =
          (summary.byCategory[category] ?? 0) + count;
      }

      summary.files.push({
        sessionId: session.id,
        title: session.title ?? null,
        directory: session.directory ?? null,
        messages: stats.messages,
        candidates: candidates.length,
        byCategory: stats.byCategory,
      });

      const marker = `[${index + 1}/${sessions.length}]`;
      const label = session.title ?? "(untitled)";

      console.log(
        `${marker} ${session.id} candidates=${candidates.length} ${label}`
      );

      if (!quiet && candidates.length) {
        for (const candidate of candidates.slice(0, 3)) {
          console.log(
            `        ${candidate.category.padEnd(14, " ")} conf=${candidate.confidence.toFixed(
              2
            )} ${candidate.title}`
          );
        }
      }
    } catch (error) {
      summary.failed++;
      console.error(
        `[Memory] Failed ${session.id}: ${error.message}`
      );
    }
  }

  const indexPath = path.join(outputDir, "_index.json");

  await writeFile(
    indexPath,
    JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        project: project ?? null,
        onlyMissing,
        totals: {
          sessions: summary.sessions,
          failed: summary.failed,
          messages: summary.messages,
          candidates: summary.candidates,
          byCategory: summary.byCategory,
        },
        files: summary.files,
      },
      null,
      2
    ),
    "utf8"
  );

  console.log("\n[Memory] Batch summary:");
  console.log(
    `  sessions=${summary.sessions} failed=${summary.failed} messages=${summary.messages} candidates=${summary.candidates}`
  );
  console.log("  by category:", summary.byCategory);
  console.log(`[Memory] Wrote index ${path.relative(process.cwd(), indexPath)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sessionID = typeof args.session === "string" ? args.session : null;
  const outputDir = path.resolve("logs", "memory-candidates");

  if (sessionID) {
    await runSingle(sessionID, outputDir);
    return;
  }

  if (args.all === true) {
    await runAll(args, outputDir);
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("[Memory] Failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
