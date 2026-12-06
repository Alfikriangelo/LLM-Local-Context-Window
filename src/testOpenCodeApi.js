import {
  listSessions,
  listSessionMessages,
} from "./collectors/opencodeCli.js";

async function main() {
  console.log("[Collector] Fetching sessions...");

  const sessionResult = await listSessions({ limit: 5 });
  const sessions = sessionResult.data ?? [];

  console.log(`[Collector] Found ${sessions.length} sessions`);

  if (sessions.length === 0) {
    console.log("[Collector] No sessions found.");
    return;
  }

  const session = sessions[0];

  console.log("[Collector] Fetching messages...");

  const messageResult = await listSessionMessages({
    sessionID: session.id,
    limit: 5,
  });

  const messages = messageResult.data ?? [];

  const assistantMessages = messages.filter(
    (message) =>
      message.type === "assistant" &&
      message.tokens != null
  );

  console.log({
    sessionID: session.id,
    totalMessages: messages.length,
    assistantMessagesWithUsage: assistantMessages.length,
    hasNextCursor: Boolean(messageResult.cursor?.next),
  });

  console.log("[Collector] API integration test completed.");
}

main().catch((error) => {
  console.error("[Collector] Error:", error.message);
  process.exitCode = 1;
});
