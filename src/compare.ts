/**
 * Baseline comparison: how does the current log differ from an earlier one?
 * Typical use is "last hour before the deploy" vs "first hour after".
 */
import { formatMs, int, pct } from "./format.js";
import type { Analyzer, LatencySummary, Summary } from "./stats.js";

export interface MetricSet {
  requests: number;
  /** Requests per minute over the covered time span (at least one minute). */
  requestsPerMinute: number;
  /** Share of 5xx responses, 0..1. */
  errorRate: number;
  /** Share of 4xx responses, 0..1. */
  clientErrorRate: number;
  latency: LatencySummary | null;
}

export interface EndpointChange {
  endpoint: string;
  baselineP95: number;
  currentP95: number;
  /** Relative change, e.g. 0.25 for +25%. Null when the baseline p95 is 0. */
  change: number | null;
  baselineCount: number;
  currentCount: number;
}

export interface Comparison {
  baseline: MetricSet;
  current: MetricSet;
  /** Endpoints timed in both logs, largest p95 increase first. */
  endpoints: EndpointChange[];
}

/** Relative change from `before` to `after`; null when `before` is 0. */
export function relativeChange(before: number, after: number): number | null {
  return before === 0 ? null : (after - before) / before;
}

export function metrics(s: Summary): MetricSet {
  const spanMs =
    s.firstSeen && s.lastSeen ? new Date(s.lastSeen).getTime() - new Date(s.firstSeen).getTime() : 0;
  const minutes = Math.max(1, spanMs / 60_000);
  const share = (n: number) => (s.parsed === 0 ? 0 : n / s.parsed);
  return {
    requests: s.parsed,
    requestsPerMinute: s.parsed / minutes,
    errorRate: share(s.statusClasses["5xx"] ?? 0),
    clientErrorRate: share(s.statusClasses["4xx"] ?? 0),
    latency: s.latency,
  };
}

export function compare(
  baseline: Analyzer,
  current: Analyzer,
  options: { top?: number; minRequests?: number } = {},
): Comparison {
  const top = options.top ?? 10;
  const minRequests = options.minRequests ?? 1;

  const before = new Map(baseline.endpointLatencies(minRequests).map((e) => [e.endpoint, e]));
  const endpoints: EndpointChange[] = [];
  for (const cur of current.endpointLatencies(minRequests)) {
    const base = before.get(cur.endpoint);
    if (!base) continue;
    endpoints.push({
      endpoint: cur.endpoint,
      baselineP95: base.p95,
      currentP95: cur.p95,
      change: relativeChange(base.p95, cur.p95),
      baselineCount: base.count,
      currentCount: cur.count,
    });
  }
  endpoints.sort(
    (a, b) =>
      (b.change ?? Infinity) - (a.change ?? Infinity) ||
      b.currentP95 - b.baselineP95 - (a.currentP95 - a.baselineP95) ||
      a.endpoint.localeCompare(b.endpoint),
  );

  return {
    baseline: metrics(baseline.summary({ top: 1 })),
    current: metrics(current.summary({ top: 1 })),
    endpoints: endpoints.slice(0, top),
  };
}

/** "+24.7%", "-3.0%", "0.0%", or "n/a" when there is no baseline value. */
export function formatChange(change: number | null): string {
  if (change === null) return "n/a";
  const p = (change * 100).toFixed(1);
  return change > 0 && p !== "0.0" ? `+${p}%` : p === "-0.0" ? "0.0%" : `${p}%`;
}

/** Difference between two shares in percentage points: "+1.5 pp". */
export function formatPoints(before: number, after: number): string {
  const d = ((after - before) * 100).toFixed(1);
  if (d === "0.0" || d === "-0.0") return "0.0 pp";
  return `${after > before ? "+" : ""}${d} pp`;
}

export interface ComparisonRow {
  metric: string;
  baseline: string;
  current: string;
  change: string;
}

/** The headline rows shared by the text and Markdown renderers. */
export function comparisonRows(c: Comparison): ComparisonRow[] {
  const b = c.baseline;
  const n = c.current;
  const rows: ComparisonRow[] = [
    { metric: "requests", baseline: int(b.requests), current: int(n.requests), change: formatChange(relativeChange(b.requests, n.requests)) },
    {
      metric: "requests/min",
      baseline: b.requestsPerMinute.toFixed(1),
      current: n.requestsPerMinute.toFixed(1),
      change: formatChange(relativeChange(b.requestsPerMinute, n.requestsPerMinute)),
    },
    { metric: "5xx rate", baseline: pct(b.errorRate, 1), current: pct(n.errorRate, 1), change: formatPoints(b.errorRate, n.errorRate) },
    {
      metric: "4xx rate",
      baseline: pct(b.clientErrorRate, 1),
      current: pct(n.clientErrorRate, 1),
      change: formatPoints(b.clientErrorRate, n.clientErrorRate),
    },
  ];
  for (const key of ["p50", "p95", "p99"] as const) {
    const before = b.latency?.[key];
    const after = n.latency?.[key];
    rows.push({
      metric: `${key} latency`,
      baseline: before === undefined ? "-" : formatMs(before),
      current: after === undefined ? "-" : formatMs(after),
      change: before === undefined || after === undefined ? "n/a" : formatChange(relativeChange(before, after)),
    });
  }
  return rows;
}
