
"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useState,
} from "react";

type Row = Record<string, string | number | null>;

type OverviewData = {
  period: {
    from: string | null;
    to: string | null;
    all: boolean;
  };
  summary: Row;
  daily: Row[];
  models: Row[];
  projects: Row[];
};

const compact = (value: unknown) =>
  new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Number(value ?? 0));

const fullNumber = (value: unknown) =>
  new Intl.NumberFormat("en-US").format(Number(value ?? 0));

const currency = (value: unknown) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  }).format(Number(value ?? 0));

function getDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function getDateRange(days: number) {
  const end = new Date();
  const start = new Date();

  start.setDate(end.getDate() - (days - 1));

  return {
    from: getDateString(start),
    to: getDateString(end),
  };
}

function MetricCard({
  label,
  value,
  description,
}: {
  label: string;
  value: string;
  description: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-3 break-all text-2xl font-semibold tracking-tight text-white">
        {value}
      </p>
      <p className="mt-2 text-xs text-slate-500">{description}</p>
    </div>
  );
}

function TrendChart({ data }: { data: Row[] }) {
  const width = 720;
  const height = 230;
  const padding = 28;

  const maxValue = Math.max(
    1,
    ...data.map(
      (item) =>
        Number(item.input_tokens ?? 0) +
        Number(item.output_tokens ?? 0)
    )
  );

  const x = (index: number) =>
    padding +
    (index * (width - padding * 2)) /
    Math.max(data.length - 1, 1);

  const y = (value: number) =>
    height -
    padding -
    (value / maxValue) * (height - padding * 2);

  const makePoints = (key: "input_tokens" | "output_tokens") =>
    data
      .map(
        (item, index) =>
          `${x(index)},${y(Number(item[key] ?? 0))}`
      )
      .join(" ");

  if (!data.length) {
    return (
      <div className="flex h-56 items-center justify-center text-sm text-slate-500">
        No usage data available for this period.
      </div>
    );
  }

  return (
    <div className="w-full overflow-hidden">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label="Daily input and output token trend"
      >
        {[0, 1, 2, 3].map((line) => {
          const lineY =
            padding + (line * (height - padding * 2)) / 3;

          return (
            <line
              key={line}
              x1={padding}
              x2={width - padding}
              y1={lineY}
              y2={lineY}
              stroke="#263449"
              strokeDasharray="4 6"
            />
          );
        })}

        <polyline
          points={makePoints("input_tokens")}
          fill="none"
          stroke="#38bdf8"
          strokeWidth="3"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        <polyline
          points={makePoints("output_tokens")}
          fill="none"
          stroke="#a78bfa"
          strokeWidth="3"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>

      <div className="mt-3 flex justify-between px-2 text-xs text-slate-500">
        <span>{String(data[0].usage_date)}</span>
        <span>{String(data[data.length - 1].usage_date)}</span>
      </div>
    </div>
  );
}

export default function Home() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState("");

  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [period, setPeriod] = useState("30");
  const [allData, setAllData] = useState(false);

  const [dateInitialized, setDateInitialized] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Initialize the default 30-day range after mount so the prerendered
  // HTML stays deterministic (no `new Date()` during render).
  useEffect(() => {
    const range = getDateRange(30);

    startTransition(() => {
      setFromDate(range.from);
      setToDate(range.to);
      setDateInitialized(true);
    });
  }, []);

  // Fetch analytics whenever the selected period changes.
  useEffect(() => {
    if (!dateInitialized) return;

    // Wait until both dates are selected for custom ranges.
    if (!allData && (!fromDate || !toDate)) return;

    const controller = new AbortController();

    const query = allData
      ? "?all=true"
      : `?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;

    fetch(`/api/overview${query}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) {
          const result = await response.json();
          throw new Error(
            result.error || "Unable to load analytics data"
          );
        }

        return response.json();
      })
      .then((result: OverviewData) => {
        setData(result);
        setError("");
      })
      .catch((err: Error) => {
        if (err.name !== "AbortError") {
          setError(err.message);
        }
      });

    return () => controller.abort();
  }, [fromDate, toDate, allData, dateInitialized, refreshKey]);

  const selectToday = useCallback(() => {
    const today = getDateString(new Date());

    setFromDate(today);
    setToDate(today);
    setPeriod("today");
    setAllData(false);
    setError("");
  }, []);

  const selectPeriod = useCallback((days: number) => {
    const range = getDateRange(days);

    setFromDate(range.from);
    setToDate(range.to);
    setPeriod(String(days));
    setAllData(false);
    setError("");
  }, []);

  const selectAllData = useCallback(() => {
    setAllData(true);
    setPeriod("all");
    setError("");
  }, []);

  function updateCustomDate(from: string, to: string) {
    setFromDate(from);
    setToDate(to);
    setPeriod("custom");
    setAllData(false);
    setError("");
  }

  function openCalendar(
    event: React.SyntheticEvent<HTMLInputElement>
  ) {
    const input = event.currentTarget;

    if (typeof input.showPicker === "function") {
      try {
        input.showPicker();
      } catch {
        // The browser may open the native picker on its own.
      }
    }
  }

  function retry() {
    setError("");
    setRefreshKey((current) => current + 1);
  }

  if (!dateInitialized || (!data && !error)) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading analytics...
      </main>
    );
  }

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-white">
        <div className="w-full max-w-md rounded-xl border border-red-900 bg-slate-900 p-6">
          <h1 className="font-semibold">
            Unable to load dashboard
          </h1>

          <p className="mt-2 text-sm text-slate-400">
            {error}
          </p>

          <button
            onClick={retry}
            className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-sm text-white transition hover:bg-sky-500"
          >
            Retry
          </button>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading analytics...
      </main>
    );
  }

  const summary = data.summary;

  const maxModelTokens = Math.max(
    1,
    ...data.models.map(
      (item) =>
        Number(item.input_tokens ?? 0) +
        Number(item.output_tokens ?? 0)
    )
  );

  const maxProjectTokens = Math.max(
    1,
    ...data.projects.map(
      (item) =>
        Number(item.input_tokens ?? 0) +
        Number(item.output_tokens ?? 0)
    )
  );

  const dateButtons = [
    { label: "Today", value: "today", action: selectToday },
    {
      label: "7 Days",
      value: "7",
      action: () => selectPeriod(7),
    },
    {
      label: "30 Days",
      value: "30",
      action: () => selectPeriod(30),
    },
    {
      label: "90 Days",
      value: "90",
      action: () => selectPeriod(90),
    },
  ];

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
                Overview
              </h1>

              <p className="mt-1 text-sm text-slate-400">
                Token usage and performance insights across your projects.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <a
                href="/memories"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-sky-300 transition hover:bg-slate-800 hover:border-sky-500"
              >
                Memories
              </a>
              <span className="rounded-lg border border-emerald-900 bg-emerald-950/50 px-3 py-2 text-xs text-emerald-400">
                ● Database connected
              </span>
            </div>
          </div>

          {/* Global Date Filter */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
            <span className="mr-2 text-xs font-medium text-slate-400">
              Date range
            </span>

            {dateButtons.map((item) => (
              <button
                key={item.value}
                onClick={item.action}
                className={`rounded-lg border px-3 py-2 text-xs transition ${period === item.value
                  ? "border-sky-500 bg-sky-500/10 text-sky-400"
                  : "border-slate-700 text-slate-400 hover:bg-slate-800"
                  }`}
              >
                {item.label}
              </button>
            ))}

            <button
              onClick={selectAllData}
              className={`rounded-lg border px-3 py-2 text-xs transition ${period === "all"
                ? "border-sky-500 bg-sky-500/10 text-sky-400"
                : "border-slate-700 text-slate-400 hover:bg-slate-800"
                }`}
            >
              All Time
            </button>

            <div className="mx-1 hidden h-7 border-l border-slate-700 sm:block" />

            {/* Custom Date Picker */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <input
                  type="date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(event) =>
                    updateCustomDate(event.target.value, toDate)
                  }
                  onClick={openCalendar}
                  onFocus={openCalendar}
                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300 outline-none transition hover:border-sky-500 focus:border-sky-500"
                  aria-label="Start date"
                  title="Select start date"
                />
              </div>

              <span className="text-xs text-slate-500">
                to
              </span>

              <div className="relative">
                <input
                  type="date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(event) =>
                    updateCustomDate(fromDate, event.target.value)
                  }
                  onClick={openCalendar}
                  onFocus={openCalendar}
                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300 outline-none transition hover:border-sky-500 focus:border-sky-500"
                  aria-label="End date"
                  title="Select end date"
                />
              </div>
            </div>
          </div>
        </header>

        {/* KPI Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <MetricCard
            label="Total Requests"
            value={fullNumber(summary.requests)}
            description="Recorded assistant usage events"
          />

          <MetricCard
            label="Input Tokens"
            value={compact(summary.input_tokens)}
            description="Reported input tokens"
          />

          <MetricCard
            label="Output Tokens"
            value={compact(summary.output_tokens)}
            description="Reported output tokens"
          />

          <MetricCard
            label="Cache Read"
            value={compact(summary.cache_read_tokens)}
            description="Reported cache read tokens"
          />

          <MetricCard
            label="Total Cost"
            value={currency(summary.total_cost)}
            description="Provider-reported cost"
          />
        </section>

        {/* Token Trend and Additional Metrics */}
        <section className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 xl:col-span-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold text-white">
                  Token Usage Trend
                </h2>

                <p className="mt-1 text-xs text-slate-400">
                  Daily input and output tokens
                </p>
              </div>

              <div className="flex gap-4 text-xs">
                <span className="text-sky-400">● Input</span>
                <span className="text-violet-400">● Output</span>
              </div>
            </div>

            <div className="mt-6">
              <TrendChart data={data.daily} />
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="font-semibold text-white">
              Additional Metrics
            </h2>

            <p className="mt-1 text-xs text-slate-400">
              Provider-reported token categories
            </p>

            <div className="mt-6 space-y-5">
              <div>
                <p className="text-xs text-slate-400">
                  Reasoning Tokens
                </p>

                <p className="mt-1 text-xl font-semibold">
                  {compact(summary.reasoning_tokens)}
                </p>
              </div>

              <div>
                <p className="text-xs text-slate-400">
                  Cache Write
                </p>

                <p className="mt-1 text-xl font-semibold">
                  {compact(summary.cache_write_tokens)}
                </p>
              </div>

              <div>
                <p className="text-xs text-slate-400">
                  Tracked Projects
                </p>

                <p className="mt-1 text-xl font-semibold">
                  {fullNumber(summary.tracked_projects)}
                </p>
              </div>

              <p className="border-t border-slate-800 pt-4 text-xs leading-5 text-slate-500">
                Reasoning and cache metrics are displayed separately
                to avoid double-counting provider usage categories.
              </p>
            </div>
          </div>
        </section>

        {/* Model and Project Rankings */}
        <section className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-2">

          {/* Top Models */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="font-semibold text-white">
              Top Models
            </h2>

            <p className="mt-1 text-xs text-slate-400">
              Ranked by reported input + output tokens
            </p>

            <div className="mt-6 space-y-5">
              {data.models.map((model, index) => {
                const total =
                  Number(model.input_tokens ?? 0) +
                  Number(model.output_tokens ?? 0);

                return (
                  <div key={`${model.provider_id}-${model.model_id}`}>
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-200">
                          {String(model.model_id)}
                        </p>

                        <p className="text-xs text-slate-500">
                          {String(model.provider_id)} ·{" "}
                          {fullNumber(model.request_count)} requests
                        </p>
                      </div>

                      <span className="shrink-0 text-sm text-slate-300">
                        {compact(total)}
                      </span>
                    </div>

                    <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-sky-500"
                        style={{
                          width: `${(total / maxModelTokens) * 100}%`,
                        }}
                      />
                    </div>

                    <p className="mt-1 text-right text-xs text-slate-500">
                      Rank #{index + 1}
                    </p>
                  </div>
                );
              })}

              {data.models.length === 0 && (
                <p className="text-sm text-slate-500">
                  No model data available.
                </p>
              )}
            </div>
          </div>

          {/* Top Projects */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="font-semibold text-white">
              Top Projects
            </h2>

            <p className="mt-1 text-xs text-slate-400">
              Ranked by reported input + output tokens
            </p>

            <div className="mt-6 space-y-5">
              {data.projects.map((project, index) => {
                const total =
                  Number(project.input_tokens ?? 0) +
                  Number(project.output_tokens ?? 0);

                return (
                  <div key={String(project.project_id)}>
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-200">
                          {String(project.directory || project.project_id)}
                        </p>

                        <p className="text-xs text-slate-500">
                          {fullNumber(project.request_count)} requests
                        </p>
                      </div>

                      <span className="shrink-0 text-sm text-slate-300">
                        {compact(total)}
                      </span>
                    </div>

                    <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-violet-500"
                        style={{
                          width: `${(total / maxProjectTokens) * 100}%`,
                        }}
                      />
                    </div>

                    <p className="mt-1 text-right text-xs text-slate-500">
                      Rank #{index + 1}
                    </p>
                  </div>
                );
              })}

              {data.projects.length === 0 && (
                <p className="text-sm text-slate-500">
                  No project data available.
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer className="mt-8 border-t border-slate-800 pt-5 text-xs text-slate-500">
          OpenCode Analytics · Data sourced from local PostgreSQL
        </footer>
      </div>
    </main>
  );
}
