import { parseArgs } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import type { Readable } from "node:stream";
import {
  analyzeStream,
  combineFilters,
  excludeFilter,
  includeFilter,
  methodFilter,
  openLog,
  statusFilter,
  timeFilter,
  type EntryFilter,
  type EntryTransform,
} from "./analyze.js";
import { isAutomated } from "./bots.js";
import { compare, type Comparison } from "./compare.js";
import { renderComparisonText, renderText } from "./format.js";
import { renderComparisonMarkdown, renderMarkdown } from "./markdown.js";
import { ConfigError, loadConfig, mergeConfig } from "./config.js";
import { networkOf } from "./network.js";
import { templatePath, truncatePath } from "./paths.js";
import { Analyzer, parseInterval, type Summary } from "./stats.js";
import { checkThresholds, parseDurationSpec, parsePercent, parseScore, type Thresholds } from "./thresholds.js";

export const USAGE = `Usage: logscope [options] [file ...]

Summarize nginx/Apache access logs (combined or common format).
Reads standard input when no file is given or when a file is "-".
Files ending in .gz are decompressed on the fly.

Options:
  -c, --config <file>     read default options from a JSON file; command-line
                          options override it, repeatable ones add to it
  -n, --top <n>          rows per top-N list (default 10)
      --status <spec>     only count matching statuses, e.g. 5xx, 404, 4xx,503
      --since <time>      only count requests at or after this time: ISO 8601,
                          or a span before now such as 30m, 2h or 7d
      --until <time>      only count requests before this time (same forms)
      --min-requests <n>  hide endpoints with fewer timed requests (default 1)
  -I, --include <regex>   only count requests whose path matches (repeatable;
                          a path matching any pattern is kept)
  -m, --method <list>     only count these HTTP methods, e.g. POST,PUT
  -x, --exclude <regex>   skip requests whose path matches (repeatable),
                          e.g. -x '^/healthz$' -x '^/static/'
  -B, --exclude-bots      skip crawlers, scripts, probes and requests
                          without a user agent
  -g, --group-ids         group paths by route: /orders/42 -> /orders/:id
  -d, --path-depth <n>    keep only the first n path segments:
                          /api/products/42 -> /api/products with 2
  -G, --group-ips         group clients by network: IPv4 /24, IPv6 /64
  -i, --interval <span>   traffic timeline bucket size: 1m, 15m, 1h, 1d...
                          (default: chosen to fit about 60 rows)
      --max-error-rate <pct>
                          exit with code 3 if more than this share of
                          requests returned 5xx, e.g. 1 or 0.5%
      --max-4xx-rate <pct>
                          the same for 4xx responses, e.g. 5%; consider
                          --exclude-bots so scanners do not count
      --max-p95 <time>    exit with code 3 if overall p95 latency is above
                          this, e.g. 800ms or 1.5s
      --apdex <time>      report an Apdex score for this target response
                          time, e.g. 500ms
      --min-apdex <score> with --apdex: exit with code 3 if the score is
                          below this, e.g. 0.85
  -b, --baseline <file>   compare against an earlier log (repeatable); the
                          same filters are applied to it
      --max-p95-increase <pct>
                          with --baseline: exit with code 3 if overall p95
                          grew by more than this, e.g. 20%
  -f, --format <fmt>      output format: text (default), json or markdown
      --json              same as --format json
  -o, --output <file>     write the report to a file instead of standard output
  -h, --help              show this help
  -v, --version           show the version

Exit codes: 0 ok, 1 a file could not be read or written, 2 invalid arguments,
3 a --max-*/--min-* threshold was not met (the report is still printed).
`;

export interface Io {
  stdin: Readable;
  /** Current time, for relative --since/--until values; defaults to the system clock. */
  now?: () => Date;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

class UsageError extends Error {}

function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new UsageError(`--${name} must be a positive integer, got "${raw}"`);
  }
  return Number(raw);
}

/**
 * Parses an ISO 8601 time, or a span such as 30m, 2h or 7d meaning that long
 * before now.
 */
function timeArg(name: string, raw: string | undefined, now: () => Date): Date | undefined {
  if (raw === undefined) return undefined;
  const ago = parseInterval(raw);
  if (ago !== null) return new Date(now().getTime() - ago * 60_000);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new UsageError(`--${name} must be an ISO 8601 time or a span such as 2h, got "${raw}"`);
  return d;
}

type Renderer = (s: Summary, c: Comparison | null) => string;

const RENDERERS: Record<"text" | "json" | "markdown", Renderer> = {
  text: (s, c) => renderText(s) + (c ? renderComparisonText(c) : ""),
  json: (s, c) => JSON.stringify(c ? { ...s, comparison: c } : s, null, 2) + "\n",
  markdown: (s, c) => renderMarkdown(s) + (c ? renderComparisonMarkdown(c) : ""),
};

type Format = keyof typeof RENDERERS;

function outputFormat(raw: string | undefined, json: boolean | undefined): Format {
  if (raw === undefined) return json ? "json" : "text";
  const name = raw.toLowerCase() === "md" ? "markdown" : raw.toLowerCase();
  if (!(name in RENDERERS)) {
    throw new UsageError(`--format must be text, json or markdown, got "${raw}"`);
  }
  if (json && name !== "json") throw new UsageError(`--json conflicts with --format ${raw}`);
  return name as Format;
}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

/** Command-line options; --config files are validated against the same table. */
const OPTIONS = {
  config: { type: "string", short: "c" },
  top: { type: "string", short: "n" },
  status: { type: "string" },
  since: { type: "string" },
  until: { type: "string" },
  "min-requests": { type: "string" },
  include: { type: "string", short: "I", multiple: true },
  method: { type: "string", short: "m" },
  exclude: { type: "string", short: "x", multiple: true },
  "exclude-bots": { type: "boolean", short: "B" },
  "group-ids": { type: "boolean", short: "g" },
  "path-depth": { type: "string", short: "d" },
  "group-ips": { type: "boolean", short: "G" },
  interval: { type: "string", short: "i" },
  "max-error-rate": { type: "string" },
  "max-4xx-rate": { type: "string" },
  "max-p95": { type: "string" },
  apdex: { type: "string" },
  "min-apdex": { type: "string" },
  baseline: { type: "string", short: "b", multiple: true },
  "max-p95-increase": { type: "string" },
  format: { type: "string", short: "f" },
  json: { type: "boolean" },
  output: { type: "string", short: "o" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

/**
 * Runs the CLI and returns its exit code: 0 ok, 1 runtime error, 2 usage
 * error, 3 a --max-... or --min-apdex threshold was not met.
 */
export async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (err) {
    io.stderr(`logscope: ${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }

  const { positionals } = parsed;
  let values = parsed.values;
  if (values.config !== undefined) {
    try {
      const config = loadConfig(values.config, OPTIONS);
      values = mergeConfig(values, config, OPTIONS) as typeof values;
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      io.stderr(`logscope: config ${values.config}: ${err.message}\n`);
      return 2;
    }
  }
  if (values.help) {
    io.stdout(USAGE);
    return 0;
  }
  if (values.version) {
    io.stdout(`${version()}\n`);
    return 0;
  }

  let top: number;
  let minRequests: number;
  let intervalMinutes: number | undefined;
  let apdexMs: number | undefined;
  let pathDepth: number | undefined;
  let filter: EntryFilter | undefined;
  let format: Format;
  const thresholds: Thresholds = {};
  try {
    format = outputFormat(values.format, values.json);
    if (values["max-error-rate"] !== undefined) {
      const rate = parsePercent(values["max-error-rate"]);
      if (rate === null) {
        throw new UsageError(`--max-error-rate must be a percentage from 0 to 100, got "${values["max-error-rate"]}"`);
      }
      thresholds.maxErrorRate = rate;
    }
    if (values["max-4xx-rate"] !== undefined) {
      const rate = parsePercent(values["max-4xx-rate"]);
      if (rate === null) {
        throw new UsageError(`--max-4xx-rate must be a percentage from 0 to 100, got "${values["max-4xx-rate"]}"`);
      }
      thresholds.maxClientErrorRate = rate;
    }
    if (values["max-p95"] !== undefined) {
      const ms = parseDurationSpec(values["max-p95"]);
      if (ms === null) throw new UsageError(`--max-p95 must look like 800ms or 1.5s, got "${values["max-p95"]}"`);
      thresholds.maxP95Ms = ms;
    }
    if (values.apdex !== undefined) {
      const ms = parseDurationSpec(values.apdex);
      if (ms === null || ms <= 0) {
        throw new UsageError(`--apdex must be a positive time such as 500ms or 1s, got "${values.apdex}"`);
      }
      apdexMs = ms;
    }
    if (values["min-apdex"] !== undefined) {
      if (apdexMs === undefined) throw new UsageError("--min-apdex needs --apdex to set the target response time");
      const score = parseScore(values["min-apdex"]);
      if (score === null) {
        throw new UsageError(`--min-apdex must be a score from 0 to 1, got "${values["min-apdex"]}"`);
      }
      thresholds.minApdex = score;
    }
    if (values.baseline?.includes("-")) {
      throw new UsageError("--baseline must be a file; standard input is reserved for the current log");
    }
    if (values["max-p95-increase"] !== undefined) {
      if (!values.baseline || values.baseline.length === 0) {
        throw new UsageError("--max-p95-increase needs a --baseline log to compare against");
      }
      // Increases above 100% are legitimate limits, so parse without the 0..100 cap.
      const m = /^(\d+(?:\.\d+)?)%?$/.exec(values["max-p95-increase"].trim());
      if (!m) {
        throw new UsageError(`--max-p95-increase must be a percentage such as 20 or 20%, got "${values["max-p95-increase"]}"`);
      }
      thresholds.maxP95Increase = Number(m[1]) / 100;
    }
    top = positiveInt("top", values.top, 10);
    if (values["path-depth"] !== undefined) pathDepth = positiveInt("path-depth", values["path-depth"], 1);
    minRequests = positiveInt("min-requests", values["min-requests"], 1);
    if (values.interval !== undefined) {
      const parsedInterval = parseInterval(values.interval);
      if (parsedInterval === null) {
        throw new UsageError(`--interval must look like 5m, 1h or 1d, got "${values.interval}"`);
      }
      intervalMinutes = parsedInterval;
    }
    const filters: EntryFilter[] = [];
    const optional = (build: () => EntryFilter) => {
      try {
        filters.push(build());
      } catch (err) {
        throw new UsageError((err as Error).message);
      }
    };
    const status = values.status;
    if (status !== undefined) optional(() => statusFilter(status));
    const include = values.include;
    if (include && include.length > 0) optional(() => includeFilter(include));
    const exclude = values.exclude;
    if (exclude && exclude.length > 0) optional(() => excludeFilter(exclude));
    const method = values.method;
    if (method !== undefined) optional(() => methodFilter(method));
    if (values["exclude-bots"]) filters.push((entry) => !isAutomated(entry.userAgent));
    const now = io.now ?? (() => new Date());
    const since = timeArg("since", values.since, now);
    const until = timeArg("until", values.until, now);
    if (since && until && since >= until) throw new UsageError("--since must be earlier than --until");
    if (since || until) filters.push(timeFilter(since, until));
    filter = combineFilters(filters);
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`logscope: ${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const groupIds = values["group-ids"] === true;
  const groupIps = values["group-ips"] === true;
  const rewritePath = (path: string): string => {
    const grouped = groupIds ? templatePath(path) : path;
    return pathDepth === undefined ? grouped : truncatePath(grouped, pathDepth);
  };
  const transform: EntryTransform | undefined =
    groupIds || groupIps || pathDepth !== undefined
      ? (entry) => ({
          ...entry,
          path: rewritePath(entry.path),
          ip: groupIps ? networkOf(entry.ip) : entry.ip,
        })
      : undefined;

  const load = async (files: string[]): Promise<Analyzer | null> => {
    const analyzer = new Analyzer({ slowRequests: top, apdexMs });
    for (const file of files) {
      const input = file === "-" ? io.stdin : openLog(file);
      try {
        await analyzeStream(input, analyzer, { filter, transform });
      } catch (err) {
        io.stderr(`logscope: ${file}: ${(err as Error).message}\n`);
        return null;
      }
    }
    return analyzer;
  };

  const analyzer = await load(positionals.length > 0 ? positionals : ["-"]);
  if (!analyzer) return 1;

  let comparison: Comparison | null = null;
  if (values.baseline && values.baseline.length > 0) {
    const baseline = await load(values.baseline);
    if (!baseline) return 1;
    comparison = compare(baseline, analyzer, { top, minRequests });
  }

  const summary = analyzer.summary({ top, minRequests, intervalMinutes });
  const report = RENDERERS[format](summary, comparison);
  if (values.output === undefined || values.output === "-") {
    io.stdout(report);
  } else {
    try {
      writeFileSync(values.output, report, "utf8");
    } catch (err) {
      io.stderr(`logscope: cannot write ${values.output}: ${(err as Error).message}\n`);
      return 1;
    }
  }

  const { failures, warnings } = checkThresholds(summary, thresholds, comparison);
  for (const w of warnings) io.stderr(`logscope: warning: ${w}\n`);
  for (const f of failures) io.stderr(`logscope: threshold exceeded: ${f}\n`);
  return failures.length > 0 ? 3 : 0;
}
