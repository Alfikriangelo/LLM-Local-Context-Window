import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const execFileAsync = promisify(execFile);

const OPENCODE_BIN = path.join(
  process.env.APPDATA,
  "npm",
  "node_modules",
  "@opencode",
  "cli",
  "bin",
  "opencode.exe"
);

async function runOpenCodeApi(args) {
  try {
    const { stdout } = await execFileAsync(
      OPENCODE_BIN,
      ["api", ...args],
      {
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 20 * 1024 * 1024,
        timeout: 30000,
      }
    );

    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(
      `OpenCode API failed: ${error.stderr || error.message}`
    );
  }
}

export async function listSessions({ limit = 5, cursor } = {}) {
  const args = ["--param", `limit=${limit}`];

  if (cursor) {
    args.push("--param", `cursor=${cursor}`);
  }

  return runOpenCodeApi(["session.list", ...args]);
}

export async function listSessionMessages({
  sessionID,
  limit = 100,
  cursor,
} = {}) {
  if (!sessionID?.startsWith("ses")) {
    throw new Error("Invalid sessionID");
  }

  const args = [
    "--param",
    `sessionID=${sessionID}`,
    "--param",
    `limit=${limit}`,
  ];

  if (cursor) {
    args.push("--param", `cursor=${cursor}`);
  }

  return runOpenCodeApi(["session.message.list", ...args]);
}
