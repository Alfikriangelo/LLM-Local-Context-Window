# OpenCode Integration

Goal: an OpenCode agent can call project memory before starting to code, without modifying the target project's source and without modifying the global OpenCode config/DB.

## How it works

`memory:search` is a read-only CLI:

1. Finds `project_memories` belonging to one project.
2. Ranks results by FTS + importance + confidence + recency + quality:

   - Query mode: `0.50*fts + 0.20*importance + 0.15*confidence + 0.05*recency + 0.10*quality`
   - Recent mode: `0.40*importance + 0.25*confidence + 0.15*recency + 0.20*quality`

   `quality` is a deterministic score (`0`–`1`) computed in JS from verification, content length, importance, confidence, source count, and a generic-text penalty.
3. Filters out memories below `--min-quality` (default `0.25`).
4. Truncates results according to the token budget.
5. Outputs markdown (default) or JSON (`--json`).

There are no write operations to the database during retrieval.

## Pattern 1 — manual / agent bash tool

From the target project directory:

```powershell
node <analytics-repo>\src\memory\searchMemories.js `
  --query "authentication error" `
  --project auto
```

Or via npm from the analytics root:

```powershell
npm run memory:search -- --query "authentication error" --project auto
```

`--project auto` matches `process.cwd()` against recorded project directories. If two projects have similar paths, use an explicit `project_id`.

Example output shape:

```markdown
## Project memory (N items, ~T tokens)
Query: `authentication error`
Project: `<project-directory>`

### 1. <memory title>
_issue · confidence 0.65 · importance 4 · quality 0.72 · score 0.000 · sources N_

<relevant memory summary>
```

## Pattern 2 — stdin

Suitable for an agent that already has a long task description:

```powershell
$task = "Fix upload validation that accepts the wrong file type"
$task | node <analytics-repo>\src\memory\searchMemories.js --stdin --project auto
```

## Pattern 3 — JSON for tools/plugins

```powershell
node <analytics-repo>\src\memory\searchMemories.js `
  --query "upload validation" --project auto --json
```

Output shape:

```json
{
  "query": "upload validation",
  "project": { "id": "<project-id>", "directory": "<project-directory>" },
  "tokenBudget": 1200,
  "totalTokens": 0,
  "count": 0,
  "items": [
    {
      "id": "<memory-id>",
      "category": "issue",
      "title": "<title>",
      "content": "<content>",
      "confidence": 0.65,
      "importance": 4,
      "quality": 0.72,
      "sourceCount": 0,
      "score": 0.0,
      "matchType": "fts",
      "truncated": false,
      "tokens": 0
    }
  ]
}
```

Fields that are safe for tools to use:

- `items[].title`, `items[].content`
- `items[].category`, `items[].confidence`, `items[].importance`, `items[].quality`
- `items[].sourceCount`
- `totalTokens`

## Pattern 4 — local instructions for the agent (optional)

If you want the agent to call memory automatically, add instructions to `AGENTS.md` **in the target project** (not in this analytics repo, and not in the global config). A ready-to-use template is available at `AGENTS.md.template` in the analytics repo — copy it to the target project root and adjust the `<path-to-analytics-repo>` placeholder.

Example `AGENTS.md` for the target project:

```markdown
## Project memory

Before changing code, retrieve relevant project memory:

    node C:\codingan\tools\opencode-analytics\src\memory\retrieveForTask.js --task "<task summary>" --project auto

Use the result as context. Do not treat `verification=unverified` memories as final facts; verify against the source code.
```

This is an optional change made by the project owner. This system does not modify that file automatically.

## Pattern 5 — automatic pre-task retrieval (recommended)

Call `memory:retrieve-task` before starting any coding task. It resolves the project from the current directory (`--project auto`), searches memory with query expansion, and returns results within a token budget.

```powershell
# From the target project directory (via npm)
npm run memory:retrieve-task -- --task "<task summary>"

# Direct node call
node <analytics-repo>\src\memory\retrieveForTask.js --task "<task summary>" --project auto

# Pipe via stdin
"<task summary>" | node <analytics-repo>\src\memory\retrieveForTask.js --project auto

# JSON for plugin/tool integration
node <analytics-repo>\src\memory\retrieveForTask.js --task "<task summary>" --project auto --json

# PowerShell convenience wrapper (Windows)
.\<analytics-repo>\opencode-memory.ps1 -Task "<task summary>" -Project auto
```

The output is markdown-formatted for direct inclusion as agent context, with memory title, category, confidence, importance, quality, score, source count, and content. Items are truncated to fit the token budget (`--token-budget`, default 1200).

## Security constraints

- Retrieval **does not write** to the DB.
- Promotion happens only through `memory:promote` and only for selected candidates.
- Never run `--apply` without reviewing candidates.
- Do not add secrets to memories. Scrubbing runs, but human review is still required.
- Do not modify the target project's source or the global OpenCode config/DB.
- Do not commit `.env`, `logs/`, conversation samples, or database dumps.

## Troubleshooting

| Symptom | Cause | Solution |
|---|---|---|
| `Environment variable DB_HOST is required` | `.env` not found | Run from the analytics repo, or make sure `.env` is at the repository root. `.env` loading is already relative to the repository root. |
| `Ambiguous project` | Directory substring matches more than one project | Use the exact `--project <project-id>`. |
| `No project matches current directory` | `cwd` is not inside an archived project directory | Run from the project directory, or use `--project <id>`. |
| Empty results | Query too specific / memory not promoted yet | Try shorter keywords; check `--list-projects`; promote the relevant candidates. |
| Truncated result `...` | Token budget exhausted | Increase `--token-budget` or lower `--limit`. |

## Update Log

### 2026-12-04

- Added integration documentation.
- Added `--project auto` and `--stdin` support.
- Added JSON output with `matchType` and `tokens`.

### 2026-12-04 (continued)

- Audited OpenCode plugin v2.1.4: plugin commands are available but modify the global config; decided to keep using the read-only CLI.
- `--supersedes <id>` in `promoteCandidates.js` for versioning and replacing old memories.

### 2026-12-06

- Sanitized examples: paths, project IDs, session IDs, queries, and output use placeholders.
- Translated the document to English.

- Added quality-aware ranking: query mode `0.50*fts + 0.20*importance + 0.15*confidence + 0.05*recency + 0.10*quality`, recent mode `0.40*importance + 0.25*confidence + 0.15*recency + 0.20*quality`.
- Added `--min-quality <0-1>` filter (default `0.25`).
- Added `quality` field to markdown and JSON output; `quality` is safe for tools to use.
- Documented `memory:dedupe` (near-duplicate detection, quality-based canonical selection, project-isolated) in PROJECT.md.
