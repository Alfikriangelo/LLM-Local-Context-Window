# OpenCode Analytics + Project Memory

A local system to:

1. Archive OpenCode usage events and conversations into PostgreSQL.
2. Mine **per-project coding memory** from that archive.
3. Retrieve relevant memory within a small token budget, ready for an agent to use before coding.

Everything runs locally. There is no LLM, embedding, or generative model.

> This document contains no real data: paths, project IDs, session IDs, memory contents, and operational counts are intentionally not published. Every new feature, script, table, or behavior change **must** update the **Commands** and **Update Log** sections of this file.

---

## 1. Principles and constraints

- **Read-only for external sources.** The target project and the global OpenCode config/DB are not modified.
- **Project isolation.** Memory is always filtered by `project_id`.
- **Evidence-first.** Every memory is linked to its source archive message (`project_memory_sources`).
- **No savings claims without a benchmark.** Benchmark numbers are context-size comparisons, not billing claims.
- **Deterministic.** Extraction and ranking use rules/SQL, not a generative model.
- **Secret-safe.** Candidates and memories pass through a scrubber for header patterns, Bearer tokens, presigned URLs, generic tokens, and env keys matching `PREFIX_SECRET`. Re-audit with: `npm run memory:redact-secrets`.
- **One step per change.** Extract → review candidates → promote → verify retrieval.
- **Operational data stays local.** `.env`, `logs/`, conversation samples, and database dumps must not enter the repository.

---

## 2. Architecture

```text
OpenCode local data
        │
        ▼
src/collectors/*  (sync, context archive)
        │
        ▼
PostgreSQL: projects, sessions, usage_events, context_messages
        │
        ▼
src/memory/extractCandidates.js   → logs/memory-candidates/*.json
        │                           (read-only, not yet in DB)
        ▼  review + select candidates
src/memory/promoteCandidates.js   → project_memories
        │                           project_memory_sources
        ▼
src/memory/searchMemories.js      → context bundle (markdown/JSON)
        │
        ▼
OpenCode agent (bash tool / local integration)
```

### Memory data flow

1. **Archive**: conversations are stored in `context_messages` (`content` JSONB + `content_text`).
2. **Extract**: memory candidates are pulled from user messages, assistant reports, tool edits, and tool errors. All text passes through the secret scrubber.
3. **Curate**: a human selects candidates; only selected candidates are promoted.
4. **Store**: active memories are stored with `content_hash`, `confidence`, `importance`, and verification metadata.
5. **Retrieve**: FTS + ILIKE fallback, then ranking and truncation according to the token budget.

---

## 3. Database schema

| Table | Purpose |
|---|---|
| `projects` | List of OpenCode projects and their working directories. |
| `sessions` | Session metadata, model, agent, cost, tokens. |
| `usage_events` | Usage events per message/model. |
| `context_messages` | Archive of user/assistant/tool messages. |
| `project_memories` | Curated coding memory per project. |
| `project_memory_sources` | Links a memory to its source archive messages. |
| `project_memory_extraction_state` | Extraction progress per project (not actively used yet). |

Key `project_memories` columns:

- `category`: `architecture`, `technology`, `convention`, `decision`, `implementation`, `issue`, `workflow`, `general`
- `status`: `active`, `superseded`, `archived`
- `confidence`: 0–1
- `importance`: 1–5
- `content_hash`: dedupe for active memories per project
- `metadata`: `candidateId`, `candidateType`, `verification`, `signals`, `sessionId`, `sessionTitle`, `extractorVersion`, `promotedAt`
- `valid_from` / `valid_until`: memory validity period

Indexes used:

- Unique partial index `(project_id, content_hash) WHERE status = 'active'`
- Index `(project_id, category, importance DESC) WHERE status = 'active'`
- GIN FTS `to_tsvector('simple', title || ' ' || content)`

### Migration notes

`schema_migrations` records `001`–`007`. The next migration must start at `008`.

---

## 4. Status

Operational status is local and **not published in the repository**. To see the actual status, run queries directly against the local database, for example:

```sql
SELECT category, status, count(*) FROM project_memories GROUP BY 1, 2;
SELECT count(*) FROM context_messages;
```

Architecture summary:

- Usage and conversation data are archived per project.
- Memory candidates are extracted deterministically from selected sessions or all sessions.
- Memories are promoted with evidence, `content_hash` dedupe, verification status, and quality score.
- Near-duplicate memories are detected and superseded deterministically (`memory:dedupe`, threshold `0.9`, project-isolated).
- Retrieval uses FTS + importance + confidence + recency + quality ranking; `--min-quality` filters low-quality results.
- `schema_migrations`: `001`–`007`.

### Dashboard

The Next.js dashboard (`dashboard/`) displays usage analytics and project memory:

- Period filters: Today, 7 days, 30 days, custom range, All Time.
- Summary cards: requests, input/output tokens, reasoning, cache read/write, total cost.
- Daily trend chart, top models table, top projects table.
- API: `/api/overview` (analytics) and `/api/health`.
- **Memory UI**: `/memories` — memory list with project, category, status, confidence filters, search, and pagination. Detail view shows full content, verification metadata, evidence sources, and status action buttons (archive / supersede / restore to active).
- Memory API: `GET /api/memories` (list + filters), `GET /api/memories/[id]` (detail + sources), and `PATCH /api/memories/[id]` (change status to `active`/`superseded`/`archived`).
- A "Memory" link is added to the Overview page header.

Last build status: `npm run lint` clean and `npm run build` succeeded. Routes `/` and `/memories` are static; the APIs are dynamic.

---

## 5. Commands

All commands are run from the root of this repository.

### Sync and archive

```powershell
npm run sync
npm run rearchive:user -- --all --only-missing
npm run rearchive:user -- --session <session-id> --force
```

### Candidate extraction (read-only)

```powershell
# single session
npm run memory:candidates -- --session <session-id>

# every session that has no candidate file yet
npm run memory:candidates -- --all --only-missing --quiet

# filter one project / limit the number of sessions
npm run memory:candidates -- --all --project "<project-directory>"
npm run memory:candidates -- --all --only-missing --limit 10
```

Output: `logs/memory-candidates/<session-id>.json` + an `_index.json` summary. No DB insert. `--all` options: `--project`, `--only-missing`, `--limit`, `--quiet`.

### Candidate promotion

Dry-run (default):

```powershell
npm run memory:promote -- --file logs/memory-candidates --ids cand_aaa,cand_bbb --category issue --min-confidence 0.65
```

Apply:

```powershell
npm run memory:promote -- --file logs/memory-candidates --ids cand_aaa,cand_bbb --category issue --min-confidence 0.65 --apply

# high-signal candidate batch
npm run memory:promote -- --file logs/memory-candidates --min-confidence 0.55 --apply --quiet
```

Key options:

- `--file <json|directory>`
- `--ids <id,id>`
- `--category <a,b>`
- `--min-confidence <0-1>`
- `--limit <n>`
- `--apply`
- `--refresh-titles` (update duplicate memory titles)
- `--test-rollback` (insert then roll back, to validate SQL)
- `--supersedes <id>` (mark the old memory as `superseded`)
- `--quiet` (summary only, no per-candidate output)

Behavior:

- Dedupe via `content_hash`; duplicates do not add rows.
- Evidence that cannot be found in the archive is skipped.
- Candidates with secret patterns are rejected.
- `user` → `source_role=origin`; assistant/tool → `supporting`.

#### Promoting `general` / `implementation` without edits

Categories `general` and `implementation` often come from casual discussion or implementation notes. Their confidence and quality can be lower than `issue` or `decision`. Use lower thresholds selectively:

```powershell
# Dry-run: see how many general/implementation candidates would be promoted
npm run memory:promote -- --file logs/memory-candidates --category general,implementation --min-confidence 0.4 --min-quality 0.15

# Apply: promote only those passing the lower threshold
npm run memory:promote -- --file logs/memory-candidates --category general,implementation --min-confidence 0.4 --min-quality 0.15 --apply --quiet
```

Trade-off: lower thresholds increase recall but may include lower-signal memories. Review the dry-run output before `--apply`.

### Memory deduplication

Dry-run (default):

```powershell
npm run memory:dedupe -- --threshold 0.9
```

Apply:

```powershell
npm run memory:dedupe -- --apply
```

Key options:

- `--project <id|directory>` — only one project
- `--threshold <0-1>` — similarity threshold (default 0.9)
- `--limit <n>` — max duplicate groups to process
- `--apply` — write changes (default: dry-run)
- `--json` — print the plan as JSON
- `--quiet` — summary only

Behavior:

- Groups near-duplicate active memories within the same project using deterministic token similarity (content + title + category).
- Never merges across projects.
- The highest-quality memory in each group becomes canonical; duplicates become `superseded` (never deleted).
- Source links move from duplicates to canonical (`source_role='origin'` preferred).
- Dedupe never deletes memory rows; it only changes status to `superseded` and records `merged_into`/`superseded_by` in metadata.
- Writes a plan to `logs/memory-dedupe/` on `--apply` (git-ignored).

### Migration

```powershell
npm run migrate
```

Runs all SQL migration files in `migrations/` in order. Used by CI and locally before integration tests. `schema_migrations` records applied versions; the next migration must start at `008`.

### Retrieval

```powershell
npm run memory:search -- --query "authentication error" --project auto
npm run memory:search -- --query "upload validation" --category issue --json
"authentication error" | node src/memory/searchMemories.js --stdin --project auto
```

Key options:

- `--project <id|directory|auto>` (`auto` = match `process.cwd()`)
- `--category <a,b>`
- `--limit <n>` (default 8)
- `--token-budget <n>` (default 1200)
- `--min-confidence <0-1>` (default 0.5)
- `--json`
- `--stdin`
- `--list-projects`

### Benchmark

```powershell
npm run memory:benchmark -- --project <project-id> --iterations 5
```

Output: hit/miss, item count, bundle tokens, evidence tokens, ratio, avg/p95 latency.

### Precision evaluation

```powershell
npm run memory:precision-eval -- --project <project-id> --min-quality 0.25
```

Output: hit@1/3/5/8, mean MRR, per-case results, saved to `logs/memory-benchmark/precision-eval-*.json` (git-ignored).

- `hit@K` = the expected keyword appears in title or content of any of the top-K results.
- `mean MRR` = mean reciprocal rank of the first matching result.
- Uses a fixed set of labeled queries (generic keywords only; no memory content or IDs published).

### Automatic retrieval before coding

```powershell
# From the target project directory
npm run memory:retrieve-task -- --task "Fix upload validation that accepts the wrong file type"

# Pipe task description via stdin
"Fix upload validation" | npm run memory:retrieve-task -- --project auto

# JSON for tool/plugin integration
npm run memory:retrieve-task -- --task "upload foto gagal" --project auto --json

# Quiet mode (summary only)
npm run memory:retrieve-task -- --task "upload foto gagal" --project auto --quiet
```

Options:

- `--task <text>` — task description (or pipe via stdin)
- `--project <id|directory|auto>` (`auto` = match `process.cwd()`)
- `--limit <n>` (default 8)
- `--token-budget <n>` (default 1200)
- `--min-confidence <0-1>` (default 0.5)
- `--min-quality <0-1>` (default 0.25)
- `--json` — output JSON
- `--quiet` — summary only

Example output (markdown):

```markdown
## Project memory (4 items, ~1200 tokens)
Task: `Fix upload validation that accepts the wrong file type`
Project: `C:\codingan\kantor\v.3-liqa\liqa-backend`

### 1. Upload validation rejects valid image files
_issue · confidence 0.70 · importance 4 · quality 0.77 · score 0.884 · sources 3_

The upload endpoint rejects valid image files because the MIME check runs before the extension check.

---

Use the memories above as context. Verify `verification=unverified` items against source code.
```

Pattern for `AGENTS.md` in the target project (optional):

```markdown
## Project memory

Before changing code, retrieve relevant project memory:

    node <analytics-repo>\src\memory\retrieveForTask.js --task "<task summary>" --project auto

Use the result as context. Do not treat `verification=unverified` memories as final facts; verify against the source code.
```

PowerShell convenience wrapper (Windows):

```powershell
# From any directory, point to your analytics repo checkout
.\<analytics-repo>\opencode-memory.ps1 -Task "Fix upload validation" -Project auto

# Pipe via stdin
"Fix upload validation" | .\<analytics-repo>\opencode-memory.ps1 -Project auto

# JSON output
.\<analytics-repo>\opencode-memory.ps1 -Task "upload foto gagal" -Project auto -Json
```

Default analytics repo path is `C:\codingan\tools\opencode-analytics`; override with `-AnalyticsRepo`.

### Secret redaction

```powershell
# audit only (dry-run)
npm run memory:redact-secrets

# clean DB + candidate files
npm run memory:redact-secrets -- --apply

# one target only
npm run memory:redact-secrets -- --db
npm run memory:redact-secrets -- --candidates
```

The scrubber handles header/query tokens, Bearer tokens, generic tokens, and env keys matching `PREFIX_SECRET`. Values already marked `[REDACTED]` are not processed again.

### Dashboard

The Next.js dashboard runs separately from the `dashboard/` folder:

```powershell
cd dashboard
npm run dev      # development server (http://localhost:3000)
npm run build    # production build
npm run start    # production server
npm run lint     # eslint
```

Available pages:

- `/` — Overview analytics (KPIs, daily trend, models, projects).
- `/memories` — Project memory list with filters and detail. Detail panel includes status action buttons (archive / supersede / restore to active).
- `/api/memories` — Memory list (query: `project`, `category`, `status`, `search`, `min-confidence`, `limit`, `offset`).
- `/api/memories/[id]` — Memory detail + evidence sources. `PATCH` changes status (`active`/`superseded`/`archived`).

### Test

```powershell
npm test
```

---

## 6. Extraction and promotion rules

### What is captured

- Intent/issues from user messages.
- Assistant reports containing root cause, fix, completion, or project file references.
- Tool edit/write on files inside the project directory.
- Tool errors with context.

### What is discarded

- Pure progress narration ("Let me check…", "I will…").
- Raw tool output without a conclusion.
- Files outside the project directory (e.g. OpenCode temp).
- Candidates without valid evidence.
- Candidates with secret patterns.

### Verification

- `user_stated`: comes from the user.
- `tool_observed`: comes from a tool.
- `unverified`: assistant claim. Maximum confidence 0.65.

---

## 7. Retrieval ranking

For a query:

```text
score = 0.50 * fts + 0.20 * (importance / 5) + 0.15 * confidence + 0.05 * recency + 0.10 * quality
```

Without a query (recent mode):

```text
score = 0.40 * (importance / 5) + 0.25 * confidence + 0.15 * recency + 0.20 * quality
```

- `fts` = normalized `ts_rank_cd` (×4, capped at 1).
- `recency` = `exp(-age_days / 90)`.
- `quality` = deterministic quality score (`0`–`1`) computed in JS from verification, content length, importance, confidence, source count, and generic-text penalty.
- `--min-quality <0-1>` filters out low-quality memories (default `0.25`).
- FTS uses `plainto_tsquery('simple', ...)`.
- ILIKE fallback runs for paths/hyphens that the FTS tokenizer does not split.

Token budget:

- Rough estimate: `4 characters ≈ 1 token`.
- An item is truncated (`...`) if it exceeds the remaining budget.
- Further items are stopped when the remaining budget is ≤ 20 tokens.

---

## 8. Benchmark

Benchmark results are local and **not stored in the repository**. Output format:

| Query | Hit | Items | Bundle tokens | Evidence tokens | Ratio | Avg ms | p95 ms |
|---|---|---|---|---|---|---|---|
| `<query>` | yes/no | … | … | … | …x | … | … |

Notes:

- **Evidence tokens** = the size of archive messages linked to the retrieved memories.
- The ratio shows potential context compaction, **not** a billing savings claim.
- Local PostgreSQL latency; numbers vary with cache and load.

---

## 9. OpenCode integration

Details are in [`docs/OPENCODE-INTEGRATION.md`](docs/OPENCODE-INTEGRATION.md).

Summary:

- The agent calls `memory:search` before starting a task.
- Use `--project auto` when working inside a project directory.
- Use `--json` for tool/plugin integration.
- Do not modify the global OpenCode config or the target project's source.

---

## 10. Roadmap

- [x] Fix user message archiving.
- [x] Deterministic candidate extractor.
- [x] Candidate promotion + dedupe + sources.
- [x] Retrieval engine + ranking + token budget.
- [x] Retrieval benchmark.
- [x] Project documentation.
- [x] Reconcile `schema_migrations`.
- [x] Supersede old memories (`--supersedes <id>`).
- [x] Extract all sessions with batch mode.
- [x] Batch promotion of high-signal memories.
- [x] Audit + redact env-pattern secrets.
- [x] Audit OpenCode plugin v2.1.4 (read-only CLI chosen, plugin not installed).
- [x] Dashboard fixes (lint, build, error handling).
- [x] Review/merge near-duplicate memories (`memory:dedupe`, quality-based canonical selection, project-isolated).
- [ ] Promote `general` / implementation candidates without edits (optional, needs a quality filter).
- [ ] Automatic per-task retrieval in OpenCode (local plugin/tool).
- [ ] Evaluate retrieval precision with more labeled queries.
- [x] Integration tests for extractor/promoter + dashboard API (transactional DB tests with rollback).
- [ ] Candidate review/promote UI and benchmark panel in the dashboard.

---

## 11. Documentation update rules

Every addition or change must update:

1. **Commands** if there is a new script/flag.
2. **Roadmap** if a step is completed or changed.
3. **Update Log** with the date and a summary of the change.
4. **Benchmark** if ranking, FTS, or the token budget changes.

Do not add real data to the documentation: use the placeholders `<project-id>`, `<session-id>`, `<project-directory>`, and `<query>`.

The integration document (`docs/OPENCODE-INTEGRATION.md`) must also be updated if the output format or invocation method changes.

---

## 12. Update Log

### 2026-12-06

- Added batch modes `--all`, `--only-missing`, `--project`, `--limit`, `--quiet` to `src/memory/extractCandidates.js`; writes `_index.json`.
- Ran extraction for all sessions.
- Added `--quiet` and per-category summaries to `src/memory/promoteCandidates.js`.
- Ran batch promotion of high-signal candidates.
- Added `src/memory/redact.js`, `src/memory/redactSecrets.js`, and `npm run memory:redact-secrets`.
- Audited secrets, redacted memories + candidates, then rescanned until clean.
- Added redaction unit tests.
- Re-ran the retrieval benchmark.
- Initialized the git repository and pushed to GitHub; `.env`, `logs/`, conversation samples, and dependencies are ignored.
- Sanitized documentation: paths, IDs, session IDs, memory contents, and operational counts replaced with placeholders.
- Rebuilt git history so old commits are no longer part of the branch.
- Moved the sanitized repository to a new GitHub repository and translated all Markdown documentation to English.

### 2026-12-04

- Fixed user message archiving: read `message.text`, not `message.content`.
- Added `src/memory/extractCandidates.js` + `npm run memory:candidates`.
- Added `src/memory/promoteCandidates.js` + `npm run memory:promote`.
- Added `src/memory/searchMemories.js` + `npm run memory:search`.
- Added `src/memory/benchmarkRetrieval.js` + `npm run memory:benchmark`.
- Added unit tests for token estimate, ranking, and budget.
- Moved `.env` loading to the repository root so the CLI can run from another project directory.
- Added `PROJECT.md` and `docs/OPENCODE-INTEGRATION.md`.
- Fixed dashboard errors: synchronous `setState` in an effect, the `showPicker` event type, and time reads during prerender.
- Added `await connection()` to the analytics route so it is not prerendered.
- Set `turbopack.root` to the dashboard directory.
- Verified the dashboard: lint and build succeeded.

### 2026-12-04 (continued)

- Reconciled `schema_migrations`.
- Implemented `--supersedes <id>`: the old memory becomes `superseded`, `valid_until` is set, `metadata.superseded_by` points to the new ID, the new version is incremented; tested with `--test-rollback`.
- Audited OpenCode plugin v2.1.4: plugin commands are available but modify the global config; decided to keep using the read-only CLI.
- Final verification: unit tests passed, dashboard build succeeded.

### 2026-12-04 (continued 2)

- Added the Memories UI to the dashboard: list, filters, pagination, and detail with evidence sources.
- Added memory APIs to the dashboard.
- Added a "Memory" link to the Overview page header.
- Dashboard build and lint succeeded.

### 2026-12-06

- Stage 1: Added `tests/quality.test.js`, `tests/integration/memoryPipeline.test.js` (DB transaction + rollback), `scripts/migrate.js` + `npm run migrate`, and `.github/workflows/ci.yml` (unit / integration on Postgres 16 / dashboard lint+build). Added npm scripts `test:unit`, `test:integration`, `migrate`. All 23 tests pass.
- Stage 2: Added `src/memory/quality.js` (deterministic token similarity, near-duplicate detection, quality scoring, canonical selection), `src/memory/dedupeMemories.js` + `npm run memory:dedupe` (dry-run/apply, source migration, plan to `logs/memory-dedupe/`). Extended `promoteCandidates.js` with `--min-quality`, `--dedupe-mode`, `--dedupe-threshold`, quality filtering, near-dup merge/skip, and exported test hooks. Extended `searchMemories.js` with quality-aware ranking (`0.50*fts + 0.20*importance + 0.15*confidence + 0.05*recency + 0.10*quality`; recent mode `0.40*importance + 0.25*confidence + 0.15*recency + 0.20*quality`), `--min-quality`, and `quality` field in markdown/JSON output.
- Fixed project path resolution for Windows backslashes in `resolveProject` (search and benchmark).
- Ran dedupe `--apply`: 28 groups / 35 memories superseded / 59 sources moved; active count decreased by the number of superseded rows; no orphan sources. Re-ran benchmark: same hit quality, slightly lower latency.
- Ran `npm run memory:redact-secrets`: 0 changes (already clean).
- Dashboard lint and build both pass locally.

### 2026-12-06 (continued)

- Added `src/memory/precisionEval.js` + `npm run memory:precision-eval`: labeled precision evaluation (hit@1/3/5/8, mean MRR), output saved to `logs/memory-benchmark/` (git-ignored, no real data).
- Added query expansion to `searchMemories.js`: multi-word queries are expanded to per-keyword searches and merged, improving recall without changing per-match ranking.
- Baseline precision (project with memories, min-quality 0.25): hit@1 40% → 60%, hit@3 40% → 60%, hit@5 40% → 60%, hit@8 40% → 73.3%, mean MRR 0.40 → 0.62.
- Added `memory:precision-eval` npm script and documented it in Commands.

### 2026-12-06 (continued 2)

- Added `src/memory/retrieveForTask.js` + `npm run memory:retrieve-task`: automatic pre-task retrieval that resolves project from cwd (`--project auto`), applies query expansion, and returns memory context within a token budget. Output in markdown (default) or JSON (`--json`).
- Added `memory:retrieve-task` to Commands and Pattern 5 to `docs/OPENCODE-INTEGRATION.md`.
- Added AGENTS.md template example for target projects.
- Tested: `--task "upload foto validasi MIME gagal"` returns 4 items within ~1200 token budget with quality scores and sources.

### 2026-12-06 (continued 3)

- Documented selective promotion for `general` / `implementation` categories with lower thresholds (`--min-confidence 0.4 --min-quality 0.15`) in Commands; dry-run showed 1061 `general` + 400 `implementation` would_merge candidates would pass.
- Added `PATCH /api/memories/[id]` to dashboard API for changing memory status (`active`/`superseded`/`archived`).
- Added status action buttons (Arsipkan / Digantikan / Kembalikan ke aktif) to the memory detail panel in `/memories` UI.
- Dashboard lint and build both pass after adding PATCH route and UI actions.
