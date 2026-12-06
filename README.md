# opencode-analytics

Analytics usage OpenCode + memori koding per project, berjalan lokal di PostgreSQL.

- Arsip sesi, usage event, dan percakapan.
- Ekstraksi kandidat memori deterministik untuk seluruh sesi (`--all`).
- Promosi memori terkurasi dengan evidence, dedupe, `--supersedes` (versioning), dan redaksi secret.
- Retrieval dengan ranking dan token budget.
- Dashboard Next.js untuk analytics usage dan memori koding per project (`/memories`).

Repository: [`Alfikriangelo/LLM-Local-Context-Window`](https://github.com/Alfikriangelo/LLM-Local-Context-Window)

Dokumentasi lengkap: [`PROJECT.md`](PROJECT.md)

Integrasi OpenCode: [`docs/OPENCODE-INTEGRATION.md`](docs/OPENCODE-INTEGRATION.md)

> Repo ini tidak memuat database, percakapan, path lokal, project ID, session ID, atau isi memori. Semua data operasional tetap lokal dan di-ignore oleh git.

## Quick start

```powershell
npm install
copy .env.example .env   # isi kredensial database lokal
npm run sync
npm test

npm run memory:candidates -- --all --only-missing --quiet
npm run memory:search -- --query "authentication error" --project auto
npm run memory:benchmark -- --project <project-id>
npm run memory:redact-secrets

# Dashboard (terpisah)
cd dashboard
npm run dev
```

Lihat status data lokal lewat query database atau `--list-projects`.
