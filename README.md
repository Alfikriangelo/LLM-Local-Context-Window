# opencode-analytics

OpenCode usage analytics + per-project coding memory, running locally on PostgreSQL.

- Archive sessions, usage events, and conversations.
- Deterministic memory candidate extraction for all sessions (`--all`).
- Curated memory promotion with evidence, dedupe, `--supersedes` (versioning), and secret redaction.
- Near-duplicate memory detection and superseding (`memory:dedupe`, quality-based, project-isolated).
- Retrieval with quality-aware ranking and a token budget.
- Migration runner (`migrate`) and CI (unit, integration on Postgres 16, dashboard lint/build).
- Next.js dashboard for usage analytics and per-project coding memory (`/memories`).

Repository: [`Alfikriangelo/LLM-Local-Context-Window`](https://github.com/Alfikriangelo/LLM-Local-Context-Window)

Full documentation: [`PROJECT.md`](PROJECT.md)

OpenCode integration: [`docs/OPENCODE-INTEGRATION.md`](docs/OPENCODE-INTEGRATION.md)

> This repository contains no database, conversations, local paths, project IDs, session IDs, or memory contents. All operational data stays local and is ignored by git.

## Quick start

```powershell
npm install
copy .env.example .env   # fill in your local database credentials
npm run sync
npm test

npm run memory:candidates -- --all --only-missing --quiet
npm run memory:search -- --query "authentication error" --project auto
npm run memory:retrieve-task -- --task "Fix upload validation" --project auto
npm run memory:benchmark -- --project <project-id>
npm run memory:redact-secrets

# Maintenance
npm run migrate
npm run memory:dedupe -- --threshold 0.9   # dry-run
npm run memory:dedupe -- --apply            # apply

# OpenCode pre-task retrieval (PowerShell convenience wrapper, Windows)
.\opencode-memory.ps1 -Task "Fix upload validation" -Project auto

# Dashboard (separate)
cd dashboard
npm run dev
```

Inspect local data status through database queries or `--list-projects`.
