import { describeApdex, describeThroughput, describeTransfer, formatBytes, formatInterval, formatMs, int, pct, truncate } from "./format.js";
import { comparisonRows, formatChange, type Comparison } from "./compare.js";
import type { Ranked, Summary } from "./stats.js";

/**
 * Wraps a value in a code span so characters such as `*` and `_` in paths are
 * not treated as Markdown. Pipes are escaped so they do not split GFM table
 * cells; values containing backticks use a double-backtick span.
 */
export function code(text: string): string {
  const escaped = text.replace(/\|/g, "\\|");
  return text.includes("`") ? `\`\` ${escaped} \`\`` : `\`${escaped}\``;
}

export function mdTable(header: string[], align: ("l" | "r")[], rows: string[][]): string[] {
  return [
    `| ${header.join(" | ")} |`,
    `|${align.map((a) => (a === "r" ? " ---: " : " --- ")).join("|")}|`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ];
}

function rankedSection(
  title: string,
  label: string,
  rows: Ranked[],
  total: number,
  valueLabel = "Count",
  value: (n: number) => string = int,
  max = 120,
): string[] {
  if (rows.length === 0) return [];
  return [
    "",
    `## ${title}`,
    "",
    ...mdTable(
      [valueLabel, "Share", label],
      ["r", "r", "l"],
      rows.map((r) => [value(r.count), pct(r.count, total), code(truncate(r.key, max))]),
    ),
  ];
}

/** Renders a summary as GitHub-flavoured Markdown, for issues, PRs and wikis. */
export function renderMarkdown(s: Summary): string {
  const out: string[] = ["# Access log report", ""];
  const skipped = s.malformed > 0 ? ` (${int(s.malformed)} malformed line${s.malformed === 1 ? "" : "s"} skipped)` : "";

  if (s.parsed === 0) {
    out.push(`No requests matched${skipped}.`);
    return out.join("\n") + "\n";
  }

  out.push(`- **Requests:** ${int(s.parsed)}${skipped}`);
  out.push(`- **Time range:** ${s.firstSeen} to ${s.lastSeen}`);
  out.push(`- **Transferred:** ${describeTransfer(s)}`);
  if (s.throughput) out.push(`- **Throughput:** ${describeThroughput(s.throughput)}`);
  out.push(`- **Unique clients:** ${int(s.uniqueClients)}`);
  out.push(`- **Automated clients:** ${int(s.automated)} (${pct(s.automated, s.parsed)})`);
  if (s.probes) {
    const p = s.probes;
    out.push(`- **Security probes:** ${int(p.requests)} requests from ${int(p.clients)} client${p.clients === 1 ? "" : "s"}`);
  }
  if (s.latency) {
    const l = s.latency;
    out.push(
      `- **Latency:** p50 ${formatMs(l.p50)} · p95 ${formatMs(l.p95)} · p99 ${formatMs(l.p99)} · ` +
        `max ${formatMs(l.max)} (${int(l.count)} timed)`,
    );
  }

  if (s.apdex) out.push(`- **Apdex:** ${describeApdex(s.apdex)}`);

  out.push("", "## Status classes", "");
  out.push(
    ...mdTable(
      ["Class", "Requests", "Share"],
      ["l", "r", "r"],
      Object.entries(s.statusClasses)
        .filter(([, n]) => n > 0)
        .map(([cls, n]) => [cls, int(n), pct(n, s.parsed)]),
    ),
  );

  if (s.timeline && s.timeline.buckets.length > 1) {
    out.push("", `## Traffic (${formatInterval(s.timeline.intervalMinutes)} buckets, UTC)`, "");
    out.push(
      ...mdTable(
        ["Bucket start", "Requests", "5xx", "Spike"],
        ["l", "r", "r", "l"],
        s.timeline.buckets.map((b) => [
          b.start.slice(0, 16).replace("T", " "),
          int(b.requests),
          int(b.errors),
          b.spike ? "**spike**" : "",
        ]),
      ),
    );
  }

  if (s.hourOfDay) {
    const hours = s.hourOfDay;
    out.push("", "## Traffic by hour of day (UTC)", "");
    out.push(
      ...mdTable(
        ["Hour", "Requests", "Share"],
        ["l", "r", "r"],
        hours.map((n, hour) => [`${String(hour).padStart(2, "0")}:00`, int(n), pct(n, s.parsed)]),
      ),
    );
  }

  const errorTotal = s.statusClasses["4xx"]! + s.statusClasses["5xx"]!;
  out.push(...rankedSection("Status codes", "Code", s.statusCodes, s.parsed));
  out.push(...rankedSection("Methods", "Method", s.methods, s.parsed));
  out.push(...rankedSection("Protocols", "Protocol", s.protocols, s.parsed));
  out.push(...rankedSection("Top paths", "Path", s.topPaths, s.parsed));
  out.push(...rankedSection("Top error paths", "Path", s.topErrorPaths, errorTotal));
  out.push(...rankedSection("Top paths by bytes sent", "Path", s.topPathsByBytes, s.totalBytes, "Bytes", formatBytes));
  out.push(...rankedSection("Top clients", "IP", s.topIps, s.parsed));
  out.push(...rankedSection("Top clients by bytes received", "IP", s.topIpsByBytes, s.totalBytes, "Bytes", formatBytes));
  out.push(...rankedSection("Top user agents", "User agent", s.topUserAgents, s.parsed));
  out.push(...rankedSection("Top referrers", "Referrer", s.topReferers, s.parsed));
  out.push(...rankedSection("Top referring sites", "Site", s.topReferringSites, s.parsed));
  out.push(...rankedSection("Top bots", "Bot", s.topBots, s.automated));
  if (s.probes) {
    out.push(...rankedSection("Top probed paths", "Path", s.probes.topPaths, s.probes.requests));
    out.push(...rankedSection("Top probing clients", "IP", s.probes.topClients, s.probes.requests));
  }

  if (s.slowest.length > 0) {
    out.push("", "## Slowest endpoints (by p95)", "");
    out.push(
      ...mdTable(
        ["Endpoint", "Requests", "p50", "p95", "Max", "5xx"],
        ["l", "r", "r", "r", "r", "r"],
        s.slowest.map((e) => [
          code(e.endpoint),
          int(e.count),
          formatMs(e.p50),
          formatMs(e.p95),
          formatMs(e.max),
          `${(e.errorRate * 100).toFixed(1)}%`,
        ]),
      ),
    );
  }

  if (s.slowRequests.length > 0) {
    out.push("", "## Slowest requests", "");
    out.push(
      ...mdTable(
        ["Duration", "Status", "Time (UTC)", "Client", "Request"],
        ["r", "r", "l", "l", "l"],
        s.slowRequests.map((r) => [
          formatMs(r.durationMs),
          String(r.status),
          r.time.slice(0, 19).replace("T", " "),
          code(r.ip),
          code(`${r.method} ${r.path}`),
        ]),
      ),
    );
  }

  return out.join("\n") + "\n";
}

/** Renders a baseline comparison as Markdown tables. */
export function renderComparisonMarkdown(c: Comparison): string {
  const out = ["", `## Compared with baseline (${int(c.baseline.requests)} requests)`, ""];
  out.push(
    ...mdTable(
      ["Metric", "Baseline", "Current", "Change"],
      ["l", "r", "r", "r"],
      comparisonRows(c).map((r) => [r.metric, r.baseline, r.current, r.change]),
    ),
  );
  if (c.endpoints.length > 0) {
    out.push("", "### Endpoint p95 vs baseline", "");
    out.push(
      ...mdTable(
        ["Endpoint", "Baseline p95", "Current p95", "Change"],
        ["l", "r", "r", "r"],
        c.endpoints.map((e) => [code(e.endpoint), formatMs(e.baselineP95), formatMs(e.currentP95), formatChange(e.change)]),
      ),
    );
  }
  return out.join("\n") + "\n";
}
