import { comparisonRows, formatChange, type Comparison } from "./compare.js";
import type { Apdex, Ranked, Summary, Throughput, Timeline } from "./stats.js";

const UNITS = ["kB", "MB", "GB", "TB", "PB"];

/** Human-readable decimal byte size, e.g. 1536000 -> "1.5 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return String(bytes);
  if (Math.abs(bytes) < 1000) return `${bytes} B`;
  let value = bytes;
  let unit = -1;
  // Re-check after rounding so 999_950 reads "1.0 MB", not "1000.0 kB".
  while (unit < UNITS.length - 1 && Math.abs(Number((value).toFixed(1))) >= 1000) {
    value /= 1000;
    unit++;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** Milliseconds with a sensible precision: "0.8 ms", "42 ms", "1.25 s". */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "-";
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * Formats an Apdex score with two decimals, rounding down so a score just
 * under a --min-apdex limit never prints as equal to it.
 */
export function formatApdex(score: number): string {
  return (Math.floor(score * 100 + 1e-9) / 100).toFixed(2);
}

/** One-line Apdex description shared by the text and Markdown reports. */
export function describeApdex(a: Apdex): string {
  return (
    `${formatApdex(a.score)} (T = ${formatMs(a.thresholdMs)}: ${int(a.satisfied)} satisfied, ` +
    `${int(a.tolerating)} tolerating, ${int(a.frustrated)} frustrated)`
  );
}

/** "0.074" -> "0.07", "12.5" -> "12.5", "1500" -> "1,500". */
export function formatRate(rps: number): string {
  if (rps < 10) return rps.toFixed(2);
  if (rps < 100) return rps.toFixed(1);
  return int(Math.round(rps));
}

/** "190.8 kB (median 1.2 kB, p95 50.0 kB, max 80.0 kB per response)" */
export function describeTransfer(s: Summary): string {
  const total = formatBytes(s.totalBytes);
  const r = s.responseBytes;
  if (!r) return total;
  return `${total} (median ${formatBytes(r.p50)}, p95 ${formatBytes(r.p95)}, max ${formatBytes(r.max)} per response)`;
}

/** "0.07 req/s on average, peak 3 req/s at 2026-12-02 09:00:01 UTC" */
export function describeThroughput(t: Throughput): string {
  return (
    `${formatRate(t.averageRps)} req/s on average, peak ${int(t.peakRps)} req/s at ` +
    `${t.peakAt.slice(0, 19).replace("T", " ")} UTC`
  );
}

/** Shortens long strings (user agents can be hundreds of characters) for display. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/** 1234567 -> "1,234,567". */
export const int = (n: number) => n.toLocaleString("en-US");
/** Share of `whole` as a percentage with one decimal, "0.0%" when whole is 0. */
export const pct = (part: number, whole: number) =>
  whole === 0 ? "0.0%" : `${((part / whole) * 100).toFixed(1)}%`;

export function table(rows: string[][], alignRight: boolean[]): string[] {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => r[col]!.length)));
  return rows.map((row) =>
    "  " +
    row
      .map((cell, col) => (alignRight[col] ? cell.padStart(widths[col]!) : cell.padEnd(widths[col]!)))
      .join("  ")
      .trimEnd(),
  );
}

function rankedSection(
  title: string,
  label: string,
  rows: Ranked[],
  total: number,
  valueLabel = "count",
  value: (n: number) => string = int,
): string[] {
  if (rows.length === 0) return [];
  return [
    "",
    title,
    ...table(
      [[valueLabel, "share", label], ...rows.map((r) => [value(r.count), pct(r.count, total), r.key])],
      [true, true, false],
    ),
  ];
}

/** "60" -> "1h", "1440" -> "1d", "90" -> "90m". */
export function formatInterval(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

const BAR_WIDTH = 40;

/** Renders the timeline as a horizontal bar chart, one row per bucket. */
export function renderTimeline(t: Timeline): string[] {
  const peak = t.buckets.reduce((best, b) => (b.requests > best.requests ? b : best), t.buckets[0]!);
  const label = (iso: string) => iso.slice(0, 16).replace("T", " ");
  const out = [
    "",
    `Traffic (${formatInterval(t.intervalMinutes)} buckets, UTC; peak ${int(peak.requests)} at ${label(peak.start)})`,
  ];
  const spikes = t.buckets.filter((b) => b.spike).length;
  if (spikes > 0) out[1] += ` - ${spikes} spike${spikes === 1 ? "" : "s"} flagged`;
  const countWidth = int(peak.requests).length;
  for (const b of t.buckets) {
    const len = peak.requests === 0 ? 0 : Math.round((b.requests / peak.requests) * BAR_WIDTH);
    const bar = "#".repeat(b.requests > 0 ? Math.max(1, len) : 0).padEnd(BAR_WIDTH);
    const errors = b.errors > 0 ? `  (${int(b.errors)} 5xx)` : "";
    const note = b.spike ? "  <- spike" : "";
    out.push(`  ${label(b.start)}  ${bar}  ${int(b.requests).padStart(countWidth)}${errors}${note}`);
  }
  return out;
}

/** Renders requests per hour of the day as a bar chart, quiet hours included. */
export function renderHourOfDay(hours: readonly number[]): string[] {
  const peak = Math.max(...hours);
  const busiest = hours.indexOf(peak);
  const out = ["", `Traffic by hour of day (UTC; busiest ${String(busiest).padStart(2, "0")}:00)`];
  const countWidth = int(peak).length;
  hours.forEach((n, hour) => {
    const len = peak === 0 ? 0 : Math.round((n / peak) * BAR_WIDTH);
    const bar = "#".repeat(n > 0 ? Math.max(1, len) : 0).padEnd(BAR_WIDTH);
    out.push(`  ${String(hour).padStart(2, "0")}:00  ${bar}  ${int(n).padStart(countWidth)}`);
  });
  return out;
}

/** Renders a summary as a plain-text report for the terminal. */
export function renderText(s: Summary): string {
  const out: string[] = [];
  const skipped = s.malformed > 0 ? ` (${int(s.malformed)} malformed line${s.malformed === 1 ? "" : "s"} skipped)` : "";
  out.push(`${int(s.parsed)} requests${skipped}`);

  if (s.parsed === 0) return out.join("\n") + "\n";

  out.push(`Time range:  ${s.firstSeen} to ${s.lastSeen}`);
  out.push(`Transferred: ${describeTransfer(s)}`);
  if (s.throughput) out.push(`Throughput:  ${describeThroughput(s.throughput)}`);
  out.push(`Clients:     ${int(s.uniqueClients)} unique`);
  out.push(`Automated:   ${int(s.automated)} requests (${pct(s.automated, s.parsed)}) from bots, scripts and probes`);
  if (s.probes) {
    const p = s.probes;
    out.push(`Probes:      ${int(p.requests)} requests from ${int(p.clients)} client${p.clients === 1 ? "" : "s"} scanning for known weaknesses`);
  }
  if (s.latency) {
    const l = s.latency;
    out.push(
      `Latency:     p50 ${formatMs(l.p50)}, p95 ${formatMs(l.p95)}, p99 ${formatMs(l.p99)}, ` +
        `max ${formatMs(l.max)} (${int(l.count)} timed)`,
    );
  }

  if (s.apdex) out.push(`Apdex:       ${describeApdex(s.apdex)}`);

  out.push("", "Status classes");
  out.push(
    ...table(
      Object.entries(s.statusClasses)
        .filter(([, n]) => n > 0)
        .map(([cls, n]) => [cls, int(n), pct(n, s.parsed)]),
      [false, true, true],
    ),
  );

  if (s.timeline && s.timeline.buckets.length > 1) out.push(...renderTimeline(s.timeline));
  if (s.hourOfDay) out.push(...renderHourOfDay(s.hourOfDay));

  out.push(...rankedSection("Status codes", "code", s.statusCodes, s.parsed));
  out.push(...rankedSection("Methods", "method", s.methods, s.parsed));
  out.push(...rankedSection("Protocols", "protocol", s.protocols, s.parsed));
  out.push(...rankedSection("Top paths", "path", s.topPaths, s.parsed));
  const errorTotal = s.statusClasses["4xx"]! + s.statusClasses["5xx"]!;
  out.push(...rankedSection("Top error paths (4xx/5xx; share of all errors)", "path", s.topErrorPaths, errorTotal));
  out.push(...rankedSection("Top paths by bytes sent", "path", s.topPathsByBytes, s.totalBytes, "bytes", formatBytes));
  out.push(...rankedSection("Top clients", "ip", s.topIps, s.parsed));
  out.push(...rankedSection("Top clients by bytes received", "ip", s.topIpsByBytes, s.totalBytes, "bytes", formatBytes));
  out.push(
    ...rankedSection(
      "Top user agents",
      "user agent",
      s.topUserAgents.map((r) => ({ ...r, key: truncate(r.key, 80) })),
      s.parsed,
    ),
  );
  out.push(
    ...rankedSection(
      "Top referrers",
      "referrer",
      s.topReferers.map((r) => ({ ...r, key: truncate(r.key, 80) })),
      s.parsed,
    ),
  );
  out.push(...rankedSection("Top referring sites", "site", s.topReferringSites, s.parsed));
  out.push(...rankedSection("Top bots (share of automated requests)", "bot", s.topBots, s.automated));
  if (s.probes) {
    out.push(...rankedSection("Top probed paths", "path", s.probes.topPaths, s.probes.requests));
    out.push(...rankedSection("Top probing clients", "ip", s.probes.topClients, s.probes.requests));
  }

  if (s.slowest.length > 0) {
    out.push("", "Slowest endpoints (by p95)");
    out.push(
      ...table(
        [
          ["p50", "p95", "max", "reqs", "5xx", "endpoint"],
          ...s.slowest.map((e) => [
            formatMs(e.p50),
            formatMs(e.p95),
            formatMs(e.max),
            int(e.count),
            `${(e.errorRate * 100).toFixed(1)}%`,
            e.endpoint,
          ]),
        ],
        [true, true, true, true, true, false],
      ),
    );
  }

  if (s.slowRequests.length > 0) {
    out.push("", "Slowest requests");
    out.push(
      ...table(
        [
          ["duration", "status", "time (UTC)", "client", "request"],
          ...s.slowRequests.map((r) => [
            formatMs(r.durationMs),
            String(r.status),
            r.time.slice(0, 19).replace("T", " "),
            r.ip,
            `${r.method} ${r.path}`,
          ]),
        ],
        [true, true, false, false, false],
      ),
    );
  }

  return out.join("\n") + "\n";
}

/** Renders a baseline comparison as text tables. */
export function renderComparisonText(c: Comparison): string {
  const out = ["", `Compared with baseline (${int(c.baseline.requests)} requests)`];
  out.push(
    ...table(
      [
        ["metric", "baseline", "current", "change"],
        ...comparisonRows(c).map((r) => [r.metric, r.baseline, r.current, r.change]),
      ],
      [false, true, true, true],
    ),
  );
  if (c.endpoints.length > 0) {
    out.push("", "Endpoint p95 vs baseline (largest increase first)");
    out.push(
      ...table(
        [
          ["baseline", "current", "change", "endpoint"],
          ...c.endpoints.map((e) => [formatMs(e.baselineP95), formatMs(e.currentP95), formatChange(e.change), e.endpoint]),
        ],
        [true, true, true, false],
      ),
    );
  }
  return out.join("\n") + "\n";
}
