import { botName } from "./bots.js";
import { isProbe } from "./probes.js";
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

export interface TimeBucket {
  /** Bucket start as an ISO 8601 UTC timestamp. */
  start: string;
  requests: number;
  /** 5xx responses in this bucket. */
  errors: number;
  /** True when this bucket's traffic is unusually high compared with the rest (see detectSpikes). */
  spike: boolean;
}

export interface Timeline {
  /** Bucket width actually used, in minutes. */
  intervalMinutes: number;
  /** Consecutive buckets from the first to the last request; quiet buckets are included with zero counts. */
  buckets: TimeBucket[];
}

/** One individual request, kept because it was among the slowest. */
export interface SlowRequest {
  time: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  ip: string;
}

export interface LatencySummary {
  /** Number of requests that carried a duration. */
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/**
 * Apdex user-satisfaction score for a target response time T: requests at or
 * under T are satisfied, those up to 4T are tolerating, and slower requests
 * or 5xx responses are frustrated. score = (satisfied + tolerating / 2) / total.
 */
export interface Apdex {
  thresholdMs: number;
  /** 0 (every user frustrated) to 1 (every user satisfied). */
  score: number;
  satisfied: number;
  tolerating: number;
  frustrated: number;
}

/** Requests that look like vulnerability scanning (see isProbe). */
export interface ProbeSummary {
  requests: number;
  /** Distinct clients that sent at least one probe. */
  clients: number;
  topPaths: Ranked[];
  topClients: Ranked[];
}

export interface Throughput {
  /** Requests per second averaged over the time range (at least one second). */
  averageRps: number;
  /** Most requests seen in any single second. */
  peakRps: number;
  /** Start of the first second that reached the peak, ISO 8601 UTC. */
  peakAt: string;
}

/** Response body sizes in bytes. */
export interface SizeSummary {
  p50: number;
  p95: number;
  max: number;
}

export interface Summary {
  lines: number;
  parsed: number;
  malformed: number;
  firstSeen: string | null;
  lastSeen: string | null;
  totalBytes: number;
  /** Response size percentiles; null when nothing was counted. */
  responseBytes: SizeSummary | null;
  /** Request rates; null when nothing was counted. */
  throughput: Throughput | null;
  statusClasses: Record<string, number>;
  statusCodes: Ranked[];
  topPaths: Ranked[];
  topIps: Ranked[];
  /** Distinct client addresses (or networks, with --group-ips). */
  uniqueClients: number;
  /** Requests per HTTP method; "-" for non-HTTP noise. */
  methods: Ranked[];
  /** Requests per protocol version such as HTTP/1.1 or HTTP/2.0; "-" when the line had none. */
  protocols: Ranked[];
  /** Most common User-Agent strings; "-" when the line had none. */
  topUserAgents: Ranked[];
  /** Most common Referer values (query string removed); requests without one are not counted. */
  topReferers: Ranked[];
  /** Paths ranked by response bytes sent; `count` holds the byte total. */
  topPathsByBytes: Ranked[];
  /** Clients ranked by response bytes sent to them; `count` holds the byte total. */
  topIpsByBytes: Ranked[];
  /** Sites that sent visitors, by Referer host (e.g. www.google.com); unparseable referrers are skipped. */
  topReferringSites: Ranked[];
  /** Requests from crawlers, scripts and probes (see isAutomated). */
  automated: number;
  /** Automated clients by name, e.g. Googlebot or python-requests. */
  topBots: Ranked[];
  /** Vulnerability scanning; null when no request looked like a probe. */
  probes: ProbeSummary | null;
  /** Paths ranked by how many 4xx/5xx responses they returned. */
  topErrorPaths: Ranked[];
  /** Latency over every timed request; null when the log has no durations. */
  latency: LatencySummary | null;
  /** Apdex score; null unless a target was set and the log has durations. */
  apdex: Apdex | null;
  /** The individual requests that took longest, slowest first. */
  slowRequests: SlowRequest[];
  /** Endpoints with timing data, slowest p95 first. Empty if the log has no durations. */
  slowest: EndpointLatency[];
  /** Requests over time; null when nothing was counted. */
  timeline: Timeline | null;
  /**
   * Requests per hour of the day (index 0 = 00:00-00:59 UTC), summed over
   * every day in the log. Null when the log covers less than a day, where a
   * daily pattern would mean nothing.
   */
  hourOfDay: number[] | null;
}

export interface SummaryOptions {
  /** How many rows to keep in each top-N list. */
  top?: number;
  /** Endpoints with fewer timed requests are left out of `slowest`. */
  minRequests?: number;
  /**
   * Timeline bucket width in minutes. When omitted, the smallest standard
   * width that gives about 60 buckets or fewer is chosen (alignment to the
   * bucket grid can add one). A width that would produce more than
   * MAX_BUCKETS buckets is widened automatically.
   */
  intervalMinutes?: number;
}

/** Bucket widths, in minutes, considered when choosing one automatically. */
export const STANDARD_INTERVALS = [1, 5, 15, 30, 60, 180, 360, 720, 1440, 10080];
export const MAX_BUCKETS = 10_000;
/** Shortest time range, in milliseconds, for which hourOfDay is reported. */
export const HOUR_OF_DAY_MIN_SPAN_MS = 24 * 60 * 60 * 1000;

/** Smallest standard interval that covers `spanMinutes` in at most `maxBuckets` buckets. */
export function chooseInterval(spanMinutes: number, maxBuckets = 60): number {
  for (const interval of STANDARD_INTERVALS) {
    if (Math.ceil(spanMinutes / interval) <= maxBuckets) return interval;
  }
  return STANDARD_INTERVALS[STANDARD_INTERVALS.length - 1]!;
}

/** Parses an interval such as `1m`, `15m`, `2h` or `1d` into minutes, or returns null. */
export function parseInterval(spec: string): number | null {
  const m = /^(\d+)([mhd])$/.exec(spec.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1) return null;
  return n * ({ m: 1, h: 60, d: 1440 } as const)[m[2] as "m" | "h" | "d"];
}

interface MinuteCount {
  requests: number;
  errors: number;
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

/** Median of a list of numbers (NaN for an empty list). */
export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Fewer buckets than this give too little history to call anything a spike. */
export const MIN_SPIKE_BUCKETS = 6;

/**
 * Flags unusually busy buckets. A bucket is a spike when its count exceeds
 *
 *   median + max(3.5 * 1.4826 * MAD, median, 5)
 *
 * where MAD is the median absolute deviation. The MAD term is a robust
 * z-score cut-off that ignores the spikes themselves; the other two terms
 * require at least double the typical traffic and at least five extra
 * requests, so flat or tiny logs do not produce noise.
 */
export function detectSpikes(counts: readonly number[]): boolean[] {
  if (counts.length < MIN_SPIKE_BUCKETS) return counts.map(() => false);
  const med = median(counts);
  const mad = median(counts.map((c) => Math.abs(c - med)));
  const threshold = med + Math.max(3.5 * 1.4826 * mad, med, 5);
  return counts.map((c) => c > threshold);
}

/** Highest counts first; ties broken alphabetically so output is stable. */
export function rank(counts: Map<string, number>, limit: number): Ranked[] {
  return [...counts]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, limit);
}

/** Drops the query string and fragment from a URL, keeping scheme, host and path. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/**
 * Host part of a Referer URL, lowercased and without a "www." prefix, or null
 * when the value is not an absolute URL with a host.
 */
export function refererHost(referer: string): string | null {
  let url: URL;
  try {
    url = new URL(referer);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host === "") return null;
  return host.startsWith("www.") ? host.slice(4) : host;
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

interface EndpointAcc {
  durations: number[];
  errors: number;
}

export interface AnalyzerOptions {
  /** How many of the slowest individual requests to remember (default 100). */
  slowRequests?: number;
  /** Target response time T in milliseconds for the Apdex score; no score when omitted. */
  apdexMs?: number;
}

/** Accumulates log entries one at a time, so huge files can be streamed. */
export class Analyzer {
  /** Slowest requests seen so far, slowest first, at most `slowCapacity` long. */
  private readonly slow: SlowRequest[] = [];
  private readonly slowCapacity: number;

  constructor(options: AnalyzerOptions = {}) {
    this.slowCapacity = Math.max(0, options.slowRequests ?? 100);
    this.apdexMs = options.apdexMs ?? null;
  }

  private readonly apdexMs: number | null;
  private readonly apdexCounts = { satisfied: 0, tolerating: 0, frustrated: 0 };

  private lines = 0;
  private malformed = 0;
  private parsed = 0;
  private totalBytes = 0;
  private automated = 0;
  private first: Date | null = null;
  private last: Date | null = null;
  private readonly classes = new Map<string, number>();
  private readonly codes = new Map<string, number>();
  private readonly paths = new Map<string, number>();
  private readonly ips = new Map<string, number>();
  private readonly methods = new Map<string, number>();
  private readonly protocols = new Map<string, number>();
  private readonly agents = new Map<string, number>();
  private readonly errorPaths = new Map<string, number>();
  private readonly referers = new Map<string, number>();
  private readonly pathBytes = new Map<string, number>();
  private readonly bots = new Map<string, number>();
  private readonly probePaths = new Map<string, number>();
  private readonly probeClients = new Map<string, number>();
  private probeRequests = 0;
  private readonly ipBytes = new Map<string, number>();
  private readonly refererHosts = new Map<string, number>();
  /** Requests per minute since the epoch; coarser buckets are derived at summary time. */
  private readonly minutes = new Map<number, MinuteCount>();
  /** Requests per second since the epoch, for the peak rate. */
  private readonly seconds = new Map<number, number>();
  private readonly sizes: number[] = [];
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
    bump(this.methods, entry.method);
    bump(this.protocols, entry.protocol);
    bump(this.agents, entry.userAgent ?? "-");
    if (entry.status >= 400) bump(this.errorPaths, entry.path);
    if (entry.referer) {
      bump(this.referers, stripQuery(entry.referer));
      const host = refererHost(entry.referer);
      if (host) bump(this.refererHosts, host);
    }
    this.pathBytes.set(entry.path, (this.pathBytes.get(entry.path) ?? 0) + entry.bytes);
    this.ipBytes.set(entry.ip, (this.ipBytes.get(entry.ip) ?? 0) + entry.bytes);
    const bot = botName(entry.userAgent);
    if (bot !== null) {
      this.automated++;
      bump(this.bots, bot);
    }
    if (isProbe(entry.path)) {
      this.probeRequests++;
      bump(this.probePaths, entry.path);
      bump(this.probeClients, entry.ip);
    }

    const second = Math.floor(entry.time.getTime() / 1000);
    this.seconds.set(second, (this.seconds.get(second) ?? 0) + 1);
    this.sizes.push(entry.bytes);

    const minute = Math.floor(entry.time.getTime() / 60_000);
    let slot = this.minutes.get(minute);
    if (!slot) {
      slot = { requests: 0, errors: 0 };
      this.minutes.set(minute, slot);
    }
    slot.requests++;
    if (entry.status >= 500) slot.errors++;

    if (entry.durationMs !== null) this.rememberIfSlow(entry, entry.durationMs);
    if (entry.durationMs !== null && this.apdexMs !== null) {
      const c = this.apdexCounts;
      if (entry.status >= 500 || entry.durationMs > 4 * this.apdexMs) c.frustrated++;
      else if (entry.durationMs > this.apdexMs) c.tolerating++;
      else c.satisfied++;
    }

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

  /**
   * Keeps the request if it is among the slowest seen. Insertion keeps the
   * list sorted; on equal durations the earlier request stays ahead.
   */
  private rememberIfSlow(entry: LogEntry, durationMs: number): void {
    const list = this.slow;
    if (this.slowCapacity === 0) return;
    if (list.length === this.slowCapacity && durationMs <= list[list.length - 1]!.durationMs) return;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.durationMs >= durationMs) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, {
      time: entry.time.toISOString(),
      method: entry.method,
      path: entry.path,
      status: entry.status,
      durationMs,
      ip: entry.ip,
    });
    if (list.length > this.slowCapacity) list.pop();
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

    const all: number[] = [];
    for (const acc of this.endpoints.values()) all.push(...acc.durations);
    all.sort((a, b) => a - b);
    const latency: LatencySummary | null =
      all.length === 0
        ? null
        : {
            count: all.length,
            p50: percentile(all, 50),
            p95: percentile(all, 95),
            p99: percentile(all, 99),
            max: all[all.length - 1]!,
          };

    const slowest = this.endpointLatencies(minRequests);

    return {
      lines: this.lines,
      parsed: this.parsed,
      malformed: this.malformed,
      firstSeen: this.first?.toISOString() ?? null,
      lastSeen: this.last?.toISOString() ?? null,
      totalBytes: this.totalBytes,
      responseBytes: this.responseBytes(),
      throughput: this.throughput(),
      statusClasses,
      statusCodes: rank(this.codes, top),
      topPaths: rank(this.paths, top),
      topIps: rank(this.ips, top),
      uniqueClients: this.ips.size,
      methods: rank(this.methods, top),
      protocols: rank(this.protocols, top),
      topUserAgents: rank(this.agents, top),
      automated: this.automated,
      topBots: rank(this.bots, top),
      probes:
        this.probeRequests === 0
          ? null
          : {
              requests: this.probeRequests,
              clients: this.probeClients.size,
              topPaths: rank(this.probePaths, top),
              topClients: rank(this.probeClients, top),
            },
      topErrorPaths: rank(this.errorPaths, top),
      topReferers: rank(this.referers, top),
      topPathsByBytes: rank(this.pathBytes, top).filter((r) => r.count > 0),
      topIpsByBytes: rank(this.ipBytes, top).filter((r) => r.count > 0),
      topReferringSites: rank(this.refererHosts, top),
      latency,
      apdex: this.apdex(),
      slowRequests: this.slow.slice(0, top),
      slowest: slowest.slice(0, top),
      timeline: this.timeline(options.intervalMinutes),
      hourOfDay: this.hourOfDay(),
    };
  }

  /**
   * Latency for every endpoint with at least `minRequests` timed requests,
   * slowest p95 first. Unlike `summary().slowest` this is not truncated.
   */
  endpointLatencies(minRequests = 1): EndpointLatency[] {
    const result: EndpointLatency[] = [];
    for (const [endpoint, acc] of this.endpoints) {
      if (acc.durations.length < minRequests) continue;
      const sorted = [...acc.durations].sort((a, b) => a - b);
      result.push({
        endpoint,
        count: sorted.length,
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        max: sorted[sorted.length - 1]!,
        errorRate: acc.errors / sorted.length,
      });
    }
    return result.sort((a, b) => b.p95 - a.p95 || b.count - a.count || a.endpoint.localeCompare(b.endpoint));
  }

  private apdex(): Apdex | null {
    if (this.apdexMs === null) return null;
    const { satisfied, tolerating, frustrated } = this.apdexCounts;
    const total = satisfied + tolerating + frustrated;
    if (total === 0) return null;
    return {
      thresholdMs: this.apdexMs,
      score: (satisfied + tolerating / 2) / total,
      satisfied,
      tolerating,
      frustrated,
    };
  }

  private responseBytes(): SizeSummary | null {
    if (this.sizes.length === 0) return null;
    const sorted = [...this.sizes].sort((a, b) => a - b);
    return { p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted[sorted.length - 1]! };
  }

  private throughput(): Throughput | null {
    if (!this.first || !this.last) return null;
    let peakRps = 0;
    let peakSecond = 0;
    for (const [second, n] of this.seconds) {
      if (n > peakRps || (n === peakRps && second < peakSecond)) {
        peakRps = n;
        peakSecond = second;
      }
    }
    const spanSeconds = Math.max(1, (this.last.getTime() - this.first.getTime()) / 1000);
    return {
      averageRps: this.parsed / spanSeconds,
      peakRps,
      peakAt: new Date(peakSecond * 1000).toISOString(),
    };
  }

  private hourOfDay(): number[] | null {
    if (!this.first || !this.last) return null;
    if (this.last.getTime() - this.first.getTime() < HOUR_OF_DAY_MIN_SPAN_MS) return null;
    const hours = Array<number>(24).fill(0);
    for (const [minute, c] of this.minutes) {
      const hour = Math.floor(minute / 60) % 24;
      hours[hour]! += c.requests;
    }
    return hours;
  }

  private timeline(requested: number | undefined): Timeline | null {
    if (this.minutes.size === 0) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (const m of this.minutes.keys()) {
      if (m < lo) lo = m;
      if (hi < m) hi = m;
    }
    const span = hi - lo + 1;

    let interval = requested ?? chooseInterval(span);
    const bucketCount = () => Math.floor(hi / interval) - Math.floor(lo / interval) + 1;
    if (bucketCount() > MAX_BUCKETS) interval = Math.max(interval, chooseInterval(span, MAX_BUCKETS));

    const first = Math.floor(lo / interval) * interval;
    const counts = new Map<number, MinuteCount>();
    for (const [minute, c] of this.minutes) {
      const b = Math.floor(minute / interval) * interval;
      const acc = counts.get(b) ?? { requests: 0, errors: 0 };
      acc.requests += c.requests;
      acc.errors += c.errors;
      counts.set(b, acc);
    }

    const buckets: TimeBucket[] = [];
    for (let i = 0, n = bucketCount(); i < n; i++) {
      const b = first + i * interval;
      const c = counts.get(b);
      buckets.push({
        start: new Date(b * 60_000).toISOString(),
        requests: c?.requests ?? 0,
        errors: c?.errors ?? 0,
        spike: false,
      });
    }
    detectSpikes(buckets.map((b) => b.requests)).forEach((spike, i) => {
      buckets[i]!.spike = spike;
    });
    return { intervalMinutes: interval, buckets };
  }
}
