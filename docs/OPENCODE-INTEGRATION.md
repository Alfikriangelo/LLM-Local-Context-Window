# Integrasi OpenCode

Tujuan: agent OpenCode bisa memanggil memori project sebelum mulai coding, tanpa mengubah source project target dan tanpa mengubah config/DB global OpenCode.

## Cara kerja

`memory:search` adalah CLI read-only:

1. Mencari `project_memories` milik satu project.
2. Meranking hasil dengan FTS + importance + confidence + recency.
3. Memotong hasil sesuai token budget.
4. Mengeluarkan markdown (default) atau JSON (`--json`).

Tidak ada operasi tulis ke database saat retrieval.

## Pola 1 — manual / agent bash tool

Dari direktori project target:

```powershell
node <analytics-repo>\src\memory\searchMemories.js `
  --query "authentication error" `
  --project auto
```

Atau lewat npm dari root analytics:

```powershell
npm run memory:search -- --query "authentication error" --project auto
```

`--project auto` mencocokkan `process.cwd()` dengan direktori project yang tercatat. Jika ada dua project dengan path mirip, gunakan `project_id` eksplisit.

Contoh bentuk output:

```markdown
## Project memory (N items, ~T tokens)
Query: `authentication error`
Project: `<project-directory>`

### 1. <judul memori>
_issue · confidence 0.65 · importance 4 · score 0.000 · sources N_

<ringkasan memori yang relevan>
```

## Pola 2 — stdin

Cocok untuk agent yang sudah punya deskripsi task panjang:

```powershell
$task = "Perbaiki validasi upload yang menerima tipe file salah"
$task | node <analytics-repo>\src\memory\searchMemories.js --stdin --project auto
```

## Pola 3 — JSON untuk tool/plugin

```powershell
node <analytics-repo>\src\memory\searchMemories.js `
  --query "upload validation" --project auto --json
```

Bentuk output:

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
      "title": "<judul>",
      "content": "<konten>",
      "confidence": 0.65,
      "importance": 4,
      "sourceCount": 0,
      "score": 0.0,
      "matchType": "fts",
      "truncated": false,
      "tokens": 0
    }
  ]
}
```

Field yang aman dipakai tool:

- `items[].title`, `items[].content`
- `items[].category`, `items[].confidence`, `items[].importance`
- `items[].sourceCount`
- `totalTokens`

## Pola 4 — instruksi lokal untuk agent (opsional)

Jika Anda ingin agent otomatis memanggil memori, tambahkan instruksi ke `AGENTS.md` **di project target** (bukan di repo analytics ini, dan bukan config global). Contoh:

```markdown
## Project memory

Sebelum mengubah kode, cari memori project:

    node <analytics-repo>\src\memory\searchMemories.js --query "<ringkasan task>" --project auto

Gunakan hasilnya sebagai konteks. Jangan menganggap memori `verification=unverified` sebagai fakta final; verifikasi ke source code.
```

Ini adalah perubahan opsional yang dilakukan pemilik project. Sistem ini tidak mengubah file tersebut secara otomatis.

## Batasan keamanan

- Retrieval **tidak menulis** ke DB.
- Promosi hanya lewat `memory:promote` dan hanya kandidat terpilih.
- Jangan pernah menjalankan `--apply` tanpa review kandidat.
- Jangan menambahkan secret ke memori. Scrub berjalan, tetapi review manusia tetap wajib.
- Jangan mengubah source project target atau config/DB global OpenCode.
- Jangan commit `.env`, `logs/`, sample percakapan, atau dump database.

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `Environment variable DB_HOST is required` | `.env` tidak ditemukan | Jalankan dari repo analytics, atau pastikan `.env` ada di root repo. Loading `.env` sudah relatif ke root repo. |
| `Ambiguous project` | Substring direktori cocok dengan >1 project | Pakai `--project <project-id>` persis. |
| `No project matches current directory` | `cwd` bukan di dalam direktori project terarsip | Jalankan dari direktori project, atau pakai `--project <id>`. |
| Hasil kosong | Query terlalu spesifik / memori belum dipromosikan | Coba kata kunci lebih pendek; cek `--list-projects`; promosikan kandidat terkait. |
| Hasil terpotong `...` | Token budget habis | Naikkan `--token-budget` atau turunkan `--limit`. |

## Update Log

### 2026-12-04

- Menambah dokumentasi integrasi.
- Menambah dukungan `--project auto` dan `--stdin`.
- Menambah output JSON dengan `matchType` dan `tokens`.

### 2026-12-04 (lanjutan)

- Audit plugin OpenCode v2.1.4: perintah plugin tersedia, tetapi mengubah global config; diputuskan tetap pakai CLI read-only.
- `--supersedes <id>` di `promoteCandidates.js` untuk versioning dan memori lama yang digantikan.

### 2026-12-06

- Sanitasi contoh: path, project ID, session ID, query, dan output memakai placeholder.
