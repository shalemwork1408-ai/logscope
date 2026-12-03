import type { LogEntry } from "./parser.js";

export interface Ranked {
  key: string;
  count: number;
}

export interface EndpointLatency {
  endpoint: string;
  count: number;
  p50: number;
  p95: number;
  max: number;
  /** Share of requests to this endpoint that returned 5xx, 0..1. */
  errorRate: number;
}

export interface Summary {
  lines: number;
  parsed: number;
  malformed: number;
  firstSeen: string | null;
  lastSeen: string | null;
  totalBytes: number;
  statusClasses: Record<string, number>;
  statusCodes: Ranked[];
  topPaths: Ranked[];
  topIps: Ranked[];
  /** Most common User-Agent strings; "-" when the line had none. */
  topUserAgents: Ranked[];
  /** Endpoints with timing data, slowest p95 first. Empty if the log has no durations. */
  slowest: EndpointLatency[];
}

export interface SummaryOptions {
  /** How many rows to keep in each top-N list. */
  top?: number;
  /** Endpoints with fewer timed requests are left out of `slowest`. */
  minRequests?: number;
}

/**
 * Nearest-rank percentile of an ascending-sorted array.
 * `p` is in 0..100. Returns NaN for an empty array.
 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (p <= 0) return sorted[0]!;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

/** Highest counts first; ties broken alphabetically so output is stable. */
export function rank(counts: Map<string, number>, limit: number): Ranked[] {
  return [...counts]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, limit);
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

interface EndpointAcc {
  durations: number[];
  errors: number;
}

/** Accumulates log entries one at a time, so huge files can be streamed. */
export class Analyzer {
  private lines = 0;
  private malformed = 0;
  private parsed = 0;
  private totalBytes = 0;
  private first: Date | null = null;
  private last: Date | null = null;
  private readonly classes = new Map<string, number>();
  private readonly codes = new Map<string, number>();
  private readonly paths = new Map<string, number>();
  private readonly ips = new Map<string, number>();
  private readonly agents = new Map<string, number>();
  private readonly endpoints = new Map<string, EndpointAcc>();

  add(entry: LogEntry): void {
    this.lines++;
    this.parsed++;
    this.totalBytes += entry.bytes;
    if (!this.first || entry.time < this.first) this.first = entry.time;
    if (!this.last || entry.time > this.last) this.last = entry.time;

    bump(this.classes, `${Math.floor(entry.status / 100)}xx`);
    bump(this.codes, String(entry.status));
    bump(this.paths, entry.path);
    bump(this.ips, entry.ip);
    bump(this.agents, entry.userAgent ?? "-");

    if (entry.durationMs !== null) {
      const key = `${entry.method} ${entry.path}`;
      let acc = this.endpoints.get(key);
      if (!acc) {
        acc = { durations: [], errors: 0 };
        this.endpoints.set(key, acc);
      }
      acc.durations.push(entry.durationMs);
      if (entry.status >= 500) acc.errors++;
    }
  }

  addMalformed(): void {
    this.lines++;
    this.malformed++;
  }

  summary(options: SummaryOptions = {}): Summary {
    const top = options.top ?? 10;
    const minRequests = options.minRequests ?? 1;

    const statusClasses: Record<string, number> = {};
    for (const cls of ["1xx", "2xx", "3xx", "4xx", "5xx"]) {
      statusClasses[cls] = this.classes.get(cls) ?? 0;
    }

    const slowest: EndpointLatency[] = [];
    for (const [endpoint, acc] of this.endpoints) {
      if (acc.durations.length < minRequests) continue;
      const sorted = [...acc.durations].sort((a, b) => a - b);
      slowest.push({
        endpoint,
        count: sorted.length,
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        max: sorted[sorted.length - 1]!,
        errorRate: acc.errors / sorted.length,
      });
    }
    slowest.sort((a, b) => b.p95 - a.p95 || b.count - a.count || a.endpoint.localeCompare(b.endpoint));

    return {
      lines: this.lines,
      parsed: this.parsed,
      malformed: this.malformed,
      firstSeen: this.first?.toISOString() ?? null,
      lastSeen: this.last?.toISOString() ?? null,
      totalBytes: this.totalBytes,
      statusClasses,
      statusCodes: rank(this.codes, top),
      topPaths: rank(this.paths, top),
      topIps: rank(this.ips, top),
      topUserAgents: rank(this.agents, top),
      slowest: slowest.slice(0, top),
    };
  }
}
