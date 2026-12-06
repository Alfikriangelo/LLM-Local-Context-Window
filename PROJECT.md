# OpenCode Analytics + Project Memory

Sistem lokal untuk:

1. Mengarsipkan usage event dan percakapan OpenCode ke PostgreSQL.
2. Menambang **memori koding per project** dari arsip tersebut.
3. Mengambil memori yang relevan dengan budget token kecil, siap dipakai agent sebelum coding.

Semua proses berjalan lokal. Tidak ada LLM, embedding, atau model generatif.

> Dokumen ini tidak memuat data asli: path, project ID, session ID, isi memori, dan angka operasional sengaja tidak dipublikasikan. Setiap penambahan fitur, script, tabel, atau perubahan perilaku **wajib** memperbarui bagian **Perintah** dan **Update Log** di file ini.

---

## 1. Prinsip dan batasan

- **Read-only untuk sumber eksternal.** Project target dan config/DB global OpenCode tidak diubah.
- **Project isolation.** Memori selalu difilter dengan `project_id`.
- **Evidence-first.** Setiap memori tertaut ke pesan arsip asal (`project_memory_sources`).
- **Tidak ada klaim penghematan tanpa benchmark.** Angka benchmark adalah perbandingan ukuran konteks, bukan klaim billing.
- **Deterministik.** Ekstraksi dan ranking memakai aturan/SQL, bukan model generatif.
- **Aman dari secret.** Kandidat dan memori melewati scrub pola header, Bearer token, presigned URL, token umum, dan env key berpola `PREFIX_SECRET`. Audit ulang: `npm run memory:redact-secrets`.
- **Satu langkah per perubahan.** Ekstraksi → review kandidat → promosi → verifikasi retrieval.
- **Data operasional tetap lokal.** File `.env`, `logs/`, sample percakapan, dan dump database tidak boleh masuk repo.

---

## 2. Arsitektur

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
        │                           (read-only, belum masuk DB)
        ▼  review + pilih kandidat
src/memory/promoteCandidates.js   → project_memories
        │                           project_memory_sources
        ▼
src/memory/searchMemories.js      → context bundle (markdown/JSON)
        │
        ▼
OpenCode agent (bash tool / integrasi lokal)
```

### Alur data memori

1. **Archive**: percakapan disimpan di `context_messages` (`content` JSONB + `content_text`).
2. **Extract**: kandidat memori diambil dari pesan user, laporan assistant, tool edit, dan tool error. Semua teks melewati scrubber secret.
3. **Curate**: manusia memilih kandidat; hanya kandidat terpilih yang dipromosikan.
4. **Store**: memori aktif disimpan dengan `content_hash`, `confidence`, `importance`, dan metadata verifikasi.
5. **Retrieve**: FTS + fallback ILIKE, lalu ranking dan pemotongan sesuai token budget.

---

## 3. Skema database

| Tabel | Fungsi |
|---|---|
| `projects` | Daftar project OpenCode dan direktori kerjanya. |
| `sessions` | Metadata sesi, model, agent, biaya, token. |
| `usage_events` | Event usage per pesan/model. |
| `context_messages` | Arsip pesan user/assistant/tool. |
| `project_memories` | Memori koding terkurasi per project. |
| `project_memory_sources` | Link memori ke pesan arsip asal. |
| `project_memory_extraction_state` | Progres ekstraksi per project (belum dipakai aktif). |

Kolom penting `project_memories`:

- `category`: `architecture`, `technology`, `convention`, `decision`, `implementation`, `issue`, `workflow`, `general`
- `status`: `active`, `superseded`, `archived`
- `confidence`: 0–1
- `importance`: 1–5
- `content_hash`: dedupe untuk memori aktif per project
- `metadata`: `candidateId`, `candidateType`, `verification`, `signals`, `sessionId`, `sessionTitle`, `extractorVersion`, `promotedAt`
- `valid_from` / `valid_until`: masa berlaku memori

Index yang dipakai:

- Unique partial index `(project_id, content_hash) WHERE status = 'active'`
- Index `(project_id, category, importance DESC) WHERE status = 'active'`
- GIN FTS `to_tsvector('simple', title || ' ' || content)`

### Catatan migrasi

`schema_migrations` mencatat `001`–`007`. Migrasi berikutnya harus mulai dari `008`.

---

## 4. Status

Status operasional bersifat lokal dan **tidak dipublikasikan di repo**. Untuk melihat status aktual, jalankan query langsung ke database lokal, misalnya:

```sql
SELECT category, status, count(*) FROM project_memories GROUP BY 1, 2;
SELECT count(*) FROM context_messages;
```

Ringkasan arsitektur:

- Data usage dan percakapan diarsipkan per project.
- Kandidat memori diekstrak deterministik dari sesi yang dipilih atau seluruh sesi.
- Memori dipromosikan dengan evidence, dedupe `content_hash`, dan status verifikasi.
- Retrieval memakai ranking FTS + importance + confidence + recency.
- `schema_migrations`: `001`–`007`.

### Dashboard

Dashboard Next.js (`dashboard/`) menampilkan analytics usage dan memori project:

- Filter periode: Today, 7 hari, 30 hari, rentang custom, All Time.
- Kartu ringkasan: request, input/output token, reasoning, cache read/write, total cost.
- Grafik tren harian, tabel model teratas, tabel project teratas.
- API: `/api/overview` (analytics) dan `/api/health`.
- **UI Memori**: `/memories` — daftar memori dengan filter project, kategori, status, confidence, pencarian, dan pagination. Detail menampilkan konten lengkap, metadata verifikasi, dan daftar sumber evidence.
- API memori: `GET /api/memories` (list + filter) dan `GET /api/memories/[id]` (detail + sumber).
- Link "Memori" ditambahkan ke header halaman Overview.

Status build terakhir: `npm run lint` bersih dan `npm run build` sukses. Route `/` dan `/memories` statis; API dinamis.

---

## 5. Perintah

Semua perintah dijalankan dari root repo ini.

### Sync dan arsip

```powershell
npm run sync
npm run rearchive:user -- --all --only-missing
npm run rearchive:user -- --session <session-id> --force
```

### Ekstraksi kandidat (read-only)

```powershell
# satu sesi
npm run memory:candidates -- --session <session-id>

# seluruh sesi yang belum punya file kandidat
npm run memory:candidates -- --all --only-missing --quiet

# filter satu project / batasi jumlah sesi
npm run memory:candidates -- --all --project "<project-directory>"
npm run memory:candidates -- --all --only-missing --limit 10
```

Output: `logs/memory-candidates/<session-id>.json` + ringkasan `_index.json`. Tidak ada insert DB. Opsi `--all`: `--project`, `--only-missing`, `--limit`, `--quiet`.

### Promosi kandidat

Dry-run (default):

```powershell
npm run memory:promote -- --file logs/memory-candidates --ids cand_aaa,cand_bbb --category issue --min-confidence 0.65
```

Apply:

```powershell
npm run memory:promote -- --file logs/memory-candidates --ids cand_aaa,cand_bbb --category issue --min-confidence 0.65 --apply

# batch kandidat sinyal tinggi
npm run memory:promote -- --file logs/memory-candidates --min-confidence 0.55 --apply --quiet
```

Opsi penting:

- `--file <json|directory>`
- `--ids <id,id>`
- `--category <a,b>`
- `--min-confidence <0-1>`
- `--limit <n>`
- `--apply`
- `--refresh-titles` (update judul memori duplikat)
- `--test-rollback` (insert lalu rollback, untuk validasi SQL)
- `--supersedes <id>` (tandai memori lama sebagai `superseded`)
- `--quiet` (ringkasan saja, tanpa output per kandidat)

Perilaku:

- Dedupe via `content_hash`; duplikat tidak menambah baris.
- Evidence yang tidak ditemukan di arsip dilewati.
- Kandidat dengan secret pattern ditolak.
- `user` → `source_role=origin`; assistant/tool → `supporting`.

### Retrieval

```powershell
npm run memory:search -- --query "authentication error" --project auto
npm run memory:search -- --query "upload validation" --category issue --json
"authentication error" | node src/memory/searchMemories.js --stdin --project auto
```

Opsi penting:

- `--project <id|directory|auto>` (`auto` = cocokkan `process.cwd()`)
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

Output: hit/miss, jumlah item, token bundle, token evidence, rasio, latency avg/p95.

### Redaksi secret

```powershell
# audit saja (dry-run)
npm run memory:redact-secrets

# bersihkan DB + file kandidat
npm run memory:redact-secrets -- --apply

# hanya salah satu
npm run memory:redact-secrets -- --db
npm run memory:redact-secrets -- --candidates
```

Scrubber menangani header/query token, Bearer token, token umum, dan env key berpola `PREFIX_SECRET`. Nilai yang sudah `[REDACTED]` tidak diproses ulang.

### Dashboard

Dashboard Next.js dijalankan terpisah dari folder `dashboard/`:

```powershell
cd dashboard
npm run dev      # development server (http://localhost:3000)
npm run build    # produksi build
npm run start    # production server
npm run lint     # eslint
```

Halaman yang tersedia:

- `/` — Overview analytics (KPI, tren harian, model, project).
- `/memories` — Daftar memori project dengan filter dan detail.
- `/api/memories` — List memori (query: `project`, `category`, `status`, `search`, `min-confidence`, `limit`, `offset`).
- `/api/memories/[id]` — Detail memori + daftar sumber evidence.

### Test

```powershell
npm test
```

---

## 6. Aturan ekstraksi dan promosi

### Yang diambil

- Intent/issue dari pesan user.
- Laporan assistant yang mengandung root cause, fix, completion, atau referensi file project.
- Tool edit/write pada file di dalam direktori project.
- Tool error yang punya konteks.

### Yang dibuang

- Narasi progres murni ("Mari saya cek…", "Saya akan…").
- Output tool mentah tanpa kesimpulan.
- File di luar direktori project (mis. temp OpenCode).
- Kandidat tanpa evidence valid.
- Kandidat dengan secret pattern.

### Verifikasi

- `user_stated`: berasal dari user.
- `tool_observed`: berasal dari tool.
- `unverified`: klaim assistant. Confidence maksimum 0.65.

---

## 7. Ranking retrieval

Untuk query:

```text
score = 0.55 * fts + 0.20 * (importance / 5) + 0.15 * confidence + 0.10 * recency
```

Tanpa query (mode recent):

```text
score = 0.45 * (importance / 5) + 0.30 * confidence + 0.25 * recency
```

- `fts` = `ts_rank_cd` yang dinormalisasi (×4, cap 1).
- `recency` = `exp(-umur_hari / 90)`.
- FTS memakai `plainto_tsquery('simple', ...)`.
- Fallback ILIKE dijalankan untuk path/hyphen yang tidak terpecah tokenizer FTS.

Token budget:

- Estimasi kasar `4 karakter ≈ 1 token`.
- Item dipotong (`...`) jika melebihi sisa budget.
- Item berikutnya dihentikan jika sisa budget ≤ 20 token.

---

## 8. Benchmark

Hasil benchmark bersifat lokal dan **tidak disimpan di repo**. Format output:

| Query | Hit | Item | Bundle token | Evidence token | Rasio | Avg ms | p95 ms |
|---|---|---|---|---|---|---|---|
| `<query>` | yes/no | … | … | … | …x | … | … |

Catatan:

- **Evidence token** = ukuran pesan arsip yang tertaut ke memori hasil retrieval.
- Rasio menunjukkan potensi pemadatan konteks, **bukan** klaim penghematan billing.
- Latency lokal PostgreSQL; angka berubah tergantung cache dan beban.

---

## 9. Integrasi OpenCode

Detail ada di [`docs/OPENCODE-INTEGRATION.md`](docs/OPENCODE-INTEGRATION.md).

Ringkas:

- Agent memanggil `memory:search` sebelum mulai task.
- Gunakan `--project auto` saat bekerja di direktori project.
- Gunakan `--json` untuk integrasi tool/plugin.
- Jangan mengubah config global OpenCode atau source project target.

---

## 10. Roadmap

- [x] Perbaiki arsip teks user.
- [x] Ekstraktor kandidat deterministik.
- [x] Promosi kandidat + dedupe + sources.
- [x] Retrieval engine + ranking + token budget.
- [x] Benchmark retrieval.
- [x] Dokumentasi proyek.
- [x] Rekonsiliasi `schema_migrations`.
- [x] Superseding memori lama (`--supersedes <id>`).
- [x] Ekstraksi seluruh sesi dengan mode batch.
- [x] Promosi batch memori sinyal tinggi.
- [x] Audit + redaksi secret berpola env.
- [x] Audit plugin OpenCode v2.1.4 (CLI read-only dipilih, tidak install plugin).
- [x] Perbaikan dashboard (lint, build, error handling).
- [ ] Review/merge near-duplicate memori (dedupe masih `content_hash`).
- [ ] Promosi kandidat `general` / implementation tanpa edit (opsional, perlu filter kualitas).
- [ ] Retrieval otomatis per task di OpenCode (plugin/tool lokal).
- [ ] Evaluasi presisi retrieval dengan query berlabel lebih banyak.
- [ ] Test integration untuk extractor/promoter + API dashboard.
- [ ] UI review/promote kandidat dan panel benchmark di dashboard.

---

## 11. Aturan update dokumentasi

Setiap penambahan atau perubahan wajib memperbarui:

1. **Perintah** jika ada script/flag baru.
2. **Roadmap** jika step selesai atau berubah.
3. **Update Log** dengan tanggal dan ringkasan perubahan.
4. **Benchmark** jika ranking, FTS, atau token budget berubah.

Jangan menambahkan data asli ke dokumentasi: gunakan placeholder `<project-id>`, `<session-id>`, `<project-directory>`, dan `<query>`.

Dokumen integrasi (`docs/OPENCODE-INTEGRATION.md`) juga harus diperbarui jika format output atau cara pemanggilan berubah.

---

## 12. Update Log

### 2026-12-06

- Menambah mode batch `--all`, `--only-missing`, `--project`, `--limit`, `--quiet` pada `src/memory/extractCandidates.js`; menulis `_index.json`.
- Menjalankan ekstraksi untuk seluruh sesi.
- Menambah `--quiet` dan ringkasan per kategori pada `src/memory/promoteCandidates.js`.
- Menjalankan promosi batch kandidat sinyal tinggi.
- Menambah modul `src/memory/redact.js`, `src/memory/redactSecrets.js`, dan `npm run memory:redact-secrets`.
- Audit secret, redaksi memori + kandidat, lalu scan ulang sampai bersih.
- Menambah unit test redaksi.
- Menjalankan ulang benchmark retrieval.
- Inisialisasi git repo dan push ke GitHub; `.env`, `logs/`, sample percakapan, dan dependency di-ignore.
- Sanitasi dokumentasi: path, ID, session ID, isi memori, dan angka operasional diganti placeholder.
- Rebuild riwayat git agar commit lama tidak lagi menjadi bagian dari branch.

### 2026-12-04

- Memperbaiki arsip pesan user: membaca `message.text`, bukan `message.content`.
- Menambah `src/memory/extractCandidates.js` + `npm run memory:candidates`.
- Menambah `src/memory/promoteCandidates.js` + `npm run memory:promote`.
- Menambah `src/memory/searchMemories.js` + `npm run memory:search`.
- Menambah `src/memory/benchmarkRetrieval.js` + `npm run memory:benchmark`.
- Menambah unit test untuk token estimate, ranking, dan budget.
- Memindahkan loading `.env` ke root repo agar CLI bisa dijalankan dari direktori project lain.
- Menambah `PROJECT.md` dan `docs/OPENCODE-INTEGRATION.md`.
- Memperbaiki error dashboard: `setState` sinkron di effect, tipe event `showPicker`, dan pembacaan waktu saat prerender.
- Menambahkan `await connection()` pada route analytics agar tidak di-prerender.
- Menyetel `turbopack.root` ke direktori dashboard.
- Verifikasi dashboard: lint dan build sukses.

### 2026-12-04 (lanjutan)

- Rekonsiliasi `schema_migrations`.
- Implementasi `--supersedes <id>`: memori lama menjadi `superseded`, `valid_until` diisi, `metadata.superseded_by` merujuk ke ID baru, versi baru bertambah; diuji dengan `--test-rollback`.
- Audit plugin OpenCode v2.1.4: perintah plugin tersedia tetapi mengubah global config; diputuskan tetap memakai CLI read-only.
- Verifikasi akhir: unit test lulus, build dashboard sukses.

### 2026-12-04 (lanjutan 2)

- Menambah UI Memories di dashboard: daftar, filter, pagination, dan detail dengan sumber evidence.
- Menambah API memori di dashboard.
- Menambah link "Memori" ke header halaman Overview.
- Build dan lint dashboard sukses.
