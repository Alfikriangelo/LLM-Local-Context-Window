"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useState,
} from "react";

type MemoryItem = {
  id: string;
  project_id: string;
  category: string;
  title: string;
  content: string;
  confidence: number;
  importance: number;
  status: string;
  content_hash: string;
  metadata: unknown;
  valid_from: string | null;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
  source_count: number;
};

type MemoryDetail = {
  memory: MemoryItem & {
    project_directory: string | null;
  };
  sources: Array<{
    id: string;
    memory_id: string;
    context_message_id: string;
    source_role: string;
    created_at: string;
    session_id: string | null;
    session_title: string | null;
    message_id: string | null;
    message_type: string | null;
    content_text: string | null;
    content: unknown | null;
  }>;
  sourceCount: number;
};

type FilterOption = {
  id: string;
  directory?: string | null;
  category?: string;
};

const CATEGORIES = [
  "architecture",
  "technology",
  "convention",
  "decision",
  "implementation",
  "issue",
  "workflow",
  "general",
];

const formatConfidence = (value: number) => {
  return (value * 100).toFixed(0) + "%";
};

const categoryColor = (category: string) => {
  const map: Record<string, string> = {
    architecture: "text-purple-300 border-purple-800/50 bg-purple-900/20",
    technology: "text-cyan-300 border-cyan-800/50 bg-cyan-900/20",
    convention: "text-emerald-300 border-emerald-800/50 bg-emerald-900/20",
    decision: "text-blue-300 border-blue-800/50 bg-blue-900/20",
    implementation: "text-sky-300 border-sky-800/50 bg-sky-900/20",
    issue: "text-rose-300 border-rose-800/50 bg-rose-900/20",
    workflow: "text-amber-300 border-amber-800/50 bg-amber-900/20",
    general: "text-slate-300 border-slate-800/50 bg-slate-900/20",
  };

  return map[category] || map.general;
};

function MemoryBadge({ category }: { category: string }) {
  const cls = categoryColor(category);

  return (
    <span
      className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${cls}`}
    >
      {category}
    </span>
  );
}

function MemoryListItem({
  item,
  onSelect,
}: {
  item: MemoryItem;
  onSelect: (item: MemoryItem) => void;
}) {
  const updated = new Date(item.updated_at).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  return (
    <button
      onClick={() => onSelect(item)}
      className="w-full group flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-900 p-4 hover:border-sky-500/50 transition"
    >
      <div className="flex items-center justify-between gap-2">
        <MemoryBadge category={item.category} />
        <span className="text-xs font-medium text-slate-400">{updated}</span>
      </div>
      <h3 className="text-sm font-semibold text-slate-200 group-hover:text-sky-300 transition leading-snug">
        {item.title}
      </h3>
      <div className="flex items-center gap-3 text-xs text-slate-500 mt-1">
        <span>
          {formatConfidence(item.confidence)} confidence
        </span>
        <span>·</span>
        <span>
          importance {item.importance}
        </span>
        <span>·</span>
        <span>{item.source_count} sumber</span>
      </div>
    </button>
  );
}

function MemoryDetailPanel({
  detail,
  onClose,
  updateMemoryStatus,
  actionLoading,
}: {
  detail: MemoryDetail;
  onClose: () => void;
  updateMemoryStatus: (
    memoryId: number,
    status: "active" | "superseded" | "archived"
  ) => void;
  actionLoading: { [key: string]: boolean };
}) {
  const memory = detail.memory;
  const updated = new Date(memory.updated_at).toLocaleString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const metadata = memory.metadata as Record<string, unknown> | null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="fixed inset-0 z-[-1] bg-black/60 backdrop-blur-sm"
        onClick={(e) => e.stopPropagation()}
      />
      <div className="mx-4 md:mx-10 w-full max-w-4xl">
        <div className="relative rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
          <button
            onClick={onClose}
            className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 hover:text-white transition"
            aria-label="Tutup detail"
          >
            <svg
              className="h-5 w-5"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </button>

          <div className="flex flex-col lg:flex-row lg:items-start gap-6">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <MemoryBadge category={memory.category} />
                <span
                  className={`rounded-lg border px-2 py-0.5 text-xs font-medium ${categoryColor(memory.category).split(" ")[0] === "text-rose-300" ? "border-rose-800/50 text-rose-300 bg-rose-900/20" : "border-slate-800 text-slate-300 bg-slate-800"}`}
                >
                  {memory.status}
                </span>
                {metadata && String(metadata.superseded_by ?? "") && (
                  <span className="rounded-lg border border-amber-800/50 px-2 py-0.5 text-xs font-medium text-amber-300 bg-amber-900/20">
                    Digantikan
                  </span>
                )}
                <div className="ml-auto flex gap-1">
                  {memory.status === "active" ? (
                    <>
                      <button
                        onClick={() =>
                          updateMemoryStatus(Number(memory.id), "archived")
                        }
                        disabled={actionLoading[String(memory.id)]}
                        className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
                        aria-label="Arsipkan memori"
                      >
                        Arsipkan
                      </button>
                      <button
                        onClick={() =>
                          updateMemoryStatus(Number(memory.id), "superseded")
                        }
                        disabled={actionLoading[String(memory.id)]}
                        className="rounded-lg border border-amber-800/50 bg-amber-900/20 px-2 py-1 text-xs text-amber-300 transition hover:bg-amber-900 disabled:opacity-50"
                        aria-label="Tandai sebagai digantikan"
                      >
                        Digantikan
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() =>
                        updateMemoryStatus(Number(memory.id), "active")
                      }
                      disabled={actionLoading[String(memory.id)]}
                      className="rounded-lg border border-sky-500/50 bg-sky-900/20 px-2 py-1 text-xs text-sky-300 transition hover:bg-sky-900 disabled:opacity-50"
                      aria-label="Kembalikan ke aktif"
                    >
                      Kembalikan ke aktif
                    </button>
                  )}
                </div>
              </div>

              <h1 className="mt-1 text-2xl font-semibold text-white tracking-tight leading-snug">
                {memory.title}
              </h1>

              <div className="mt-3 flex items-center gap-3 text-xs text-slate-500">
                <span>{formatConfidence(memory.confidence)} confidence</span>
                <span>·</span>
                <span>importance {memory.importance}</span>
                <span>·</span>
                <span>{detail.sourceCount} sumber</span>
                <span>·</span>
                <span>{updated}</span>
              </div>

              <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950 p-4">
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-[0.15em] text-slate-400">
                  Konten
                </h4>
                <div className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap break-words font-mono">
                  {memory.content}
                </div>
              </div>

              {metadata && (
                <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950 p-4">
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-[0.15em] text-slate-400">
                    Metadata
                  </h4>
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm text-slate-400">
                    <dt>Project</dt>
                    <dd className="text-slate-200 truncate">
                      {memory.project_directory ?? "(tidak diketahui)"}
                    </dd>
                    <dt>Kategori</dt>
                    <dd className="text-slate-200 capitalize">
                      {memory.category}
                    </dd>
                    <dt>Versi</dt>
                    <dd className="text-slate-200">
                      {String(metadata?.extractorVersion ?? "-")}
                    </dd>
                    <dt>Verifikasi</dt>
                    <dd className="text-slate-200 capitalize">
                      {String(metadata?.verification ?? "-")}
                    </dd>
                    <dt>Dipromosikan pada</dt>
                    <dd className="text-slate-200 truncate">
                      {String(metadata?.promotedAt ?? "-")}
                    </dd>
                    {metadata?.supersedes != null && (
                      <>
                        <dt>Digantikan dari memori</dt>
                        <dd className="text-slate-200">
                          {String(metadata?.supersedes ?? "")}
                        </dd>
                      </>
                    )}
                    {metadata && String(metadata.superseded_by ?? "") && (
                      <>
                        <dt>Digantikan oleh memori</dt>
                        <dd className="text-slate-200">
                          {String(metadata?.superseded_by ?? "")}
                        </dd>
                      </>
                    )}
                  </dl>
                </div>
              )}
            </div>

            <div className="lg:w-[420px] flex-shrink-0">
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
                <h3 className="mb-3 text-sm font-semibold uppercase tracking-[0.15em] text-sky-400">
                  Sumber ({detail.sourceCount})
                </h3>
                {detail.sources.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">Tidak ada sumber.</p>
                ) : (
                  <ul className="divide-y divide-slate-800">
                    {detail.sources.map((source) => {
                      const preview = source.content_text
                        ? source.content_text.slice(0, 120)
                        : "";
                      return (
                        <li key={source.id} className="pt-3 pb-2 text-xs">
                          <p className="text-slate-300 leading-relaxed">
                            {preview}{preview.length >= 120 ? "…" : ""}
                          </p>
                          <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                            <span>{source.source_role}</span>
                            <span>·</span>
                            <span>{source.session_title ?? source.session_id ?? "-"} </span>
                            <span>·</span>
                            <span>{new Date(source.created_at).toLocaleDateString("id-ID")}</span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function MemoriesPage() {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [detail, setDetail] = useState<MemoryDetail | null>(null);
  const [filters, setFilters] = useState({
    project: "" as string,
    category: "" as string,
    status: "active" as string,
    search: "" as string,
    minConfidence: 0 as number,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionLoading, setActionLoading] = useState<{
    [key: string]: boolean;
  }>({});
  const [options, setOptions] = useState<{
    projects: FilterOption[];
    categories: string[];
  }>({ projects: [], categories: [] });
  const [pagination, setPagination] = useState({
    total: 0,
    limit: 25,
    offset: 0,
  });

  const fetchMemories = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const query = new URLSearchParams();
      if (filters.project) query.set("project", filters.project);
      if (filters.category) query.set("category", filters.category);
      if (filters.status) query.set("status", filters.status);
      if (filters.search) query.set("search", filters.search);
      if (filters.minConfidence > 0)
        query.set("min-confidence", String(filters.minConfidence));
      query.set("limit", String(pagination.limit));
      query.set("offset", String(pagination.offset));

      const response = await fetch(`/api/memories?${query}`, {
        cache: "no-store",
      });

      if (!response.ok) {
        throw new Error("Gagal memuat daftar memori");
      }

      const data = await response.json();

      startTransition(() => {
        setMemories(data.items ?? []);
        setPagination((current) => ({
          ...current,
          total: data.total ?? 0,
          limit: data.limit ?? current.limit,
          offset: data.offset ?? current.offset,
        }));
        setOptions({
          projects: data.filters?.projects ?? [],
          categories: data.filters?.categories ?? [],
        });
      });
    } catch (err: unknown) {
      startTransition(() => {
        setError(
          err instanceof Error ? err.message : "Terjadi kesalahan tidak diketahui"
        );
      });
    } finally {
      startTransition(() => {
        setLoading(false);
      });
    }
  }, [filters, pagination.limit, pagination.offset]);

  useEffect(() => {
    fetchMemories();
  }, [fetchMemories]);

  const selectMemory = (item: MemoryItem) => {
    setDetail(null);

    fetch(`/api/memories/${item.id}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Gagal memuat detail memori");
        return response.json();
      })
      .then((data: MemoryDetail) => {
        setDetail(data);
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error ? err.message : "Gagal memuat detail memori"
        );
      });
  };

  const closeDetail = () => {
    setDetail(null);
  };

  const updateMemoryStatus = async (
    memoryId: number,
    status: "active" | "superseded" | "archived"
  ) => {
    setActionLoading((current) => ({
      ...current,
      [String(memoryId)]: true,
    }));

    try {
      const response = await fetch(`/api/memories/${memoryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });

      if (!response.ok) {
        throw new Error("Gagal memperbarui status memori");
      }

      setDetail(null);
      await fetchMemories();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Terjadi kesalahan tidak diketahui"
      );
    } finally {
      setActionLoading((current) => {
        const next = { ...current };
        delete next[String(memoryId)];
        return next;
      });
    }
  };

  const hasMore =
    pagination.offset + pagination.limit < pagination.total;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-[1440px] p-5 md:p-8">

        {/* Header */}
        <header className="mb-8 flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">
                OpenCode Analytics
              </p>

              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white">
                Project Memories
              </h1>

              <p className="mt-1 text-sm text-slate-400">
                Root cause, keputusan, dan konvensi koding per project yang
                telah dikurasi dari sesi OpenCode.
              </p>
            </div>

            <button
              onClick={() => fetchMemories()}
              disabled={loading}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? "Memuat…" : "Segarkan"}
            </button>
          </div>
        </header>

        {error && (
          <div className="mb-6 rounded-xl border border-red-900 bg-red-900/10 p-4">
            <p className="text-sm text-red-300">{error}</p>
          </div>
        )}

        {/* Filters */}
        <section className="mb-6 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Project
              </label>
              <select
                value={filters.project}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, project: event.target.value }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-sky-500"
              >
                <option value="">Semua project</option>
                {options.projects.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.directory ?? item.id}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Kategori
              </label>
              <select
                value={filters.category}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, category: event.target.value }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-sky-500"
              >
                <option value="">Semua kategori</option>
                {CATEGORIES.filter((cat) =>
                  options.categories.includes(cat)
                ).map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Status
              </label>
              <select
                value={filters.status}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, status: event.target.value }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-sky-500"
              >
                <option value="active">Aktif</option>
                <option value="superseded">Digantikan</option>
                <option value="archived">Arsip</option>
                <option value="">Semua</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Confidence min
              </label>
              <select
                value={String(filters.minConfidence)}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    minConfidence: Number(event.target.value),
                  }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-sky-500"
              >
                <option value="0">Tanpa batas</option>
                <option value="0.5">50%</option>
                <option value="0.65">65%</option>
                <option value="0.8">80%</option>
                <option value="1">100%</option>
              </select>
            </div>

            <div className="flex flex-col justify-end">
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Cari
              </label>
              <input
                type="text"
                value={filters.search}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, search: event.target.value }))
                }
                placeholder="Kata kunci…"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-sky-500"
              />
            </div>

            <div className="flex items-end gap-2">
              <button
                onClick={() => {
                  setFilters({
                    project: "",
                    category: "",
                    status: "active",
                    search: "",
                    minConfidence: 0,
                  });
                  setPagination({ total: 0, limit: 25, offset: 0 });
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
              >
                Reset
              </button>
            </div>
          </div>
        </section>

        {/* Stats bar */}
        <section className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-slate-400">
            Menampilkan {memories.length} dari {pagination.total} memori
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>Halaman {Math.floor(pagination.offset / pagination.limit) + 1}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              disabled={pagination.offset === 0 || loading}
              onClick={() =>
                setPagination((current) => ({
                  ...current,
                  offset: Math.max(0, current.offset - current.limit),
                }))
              }
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition disabled:opacity-50 disabled:cursor-not-allowed hover:!bg-slate-800"
            >
              Sebelumnya
            </button>
            <button
              disabled={!hasMore || loading}
              onClick={() =>
                setPagination((current) => ({
                  ...current,
                  offset: current.offset + current.limit,
                }))
              }
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition disabled:opacity-50 disabled:cursor-not-allowed hover:!bg-slate-800"
            >
              Selanjutnya
            </button>
          </div>
        </section>

        {/* List */}
        <section>
          {loading && memories.length === 0 && (
            <div className="h-64 flex items-center justify-center text-slate-500">
              Memuat memori…
            </div>
          )}

          {!loading && memories.length === 0 && error === "" && (
            <div className="h-64 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900 p-8 text-center">
              <p className="text-slate-400">
                Tidak ada memori yang cocok dengan filter tersebut.
              </p>
            </div>
          )}

          {!loading && memories.length > 0 && (
            <div className="grid gap-4">
              {memories.map((item) => (
                <MemoryListItem
                  key={item.id}
                  item={item}
                  onSelect={selectMemory}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {detail && (
        <MemoryDetailPanel
          detail={detail}
          onClose={closeDetail}
          updateMemoryStatus={updateMemoryStatus}
          actionLoading={actionLoading}
        />
      )}
    </main>
  );
}
