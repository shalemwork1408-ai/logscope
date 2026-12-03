import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import type { Readable } from "node:stream";
import {
  analyzeStream,
  combineFilters,
  excludeFilter,
  openLog,
  statusFilter,
  timeFilter,
  type EntryFilter,
  type EntryTransform,
} from "./analyze.js";
import { isAutomated } from "./bots.js";
import { renderText } from "./format.js";
import { templatePath } from "./paths.js";
import { Analyzer, parseInterval } from "./stats.js";

export const USAGE = `Usage: logscope [options] [file ...]

Summarize nginx/Apache access logs (combined or common format).
Reads standard input when no file is given or when a file is "-".
Files ending in .gz are decompressed on the fly.

Options:
  -n, --top <n>           rows per top-N list (default 10)
      --status <spec>     only count matching statuses, e.g. 5xx, 404, 4xx,503
      --since <time>      only count requests at or after this ISO 8601 time
      --until <time>      only count requests before this ISO 8601 time
      --min-requests <n>  hide endpoints with fewer timed requests (default 1)
  -x, --exclude <regex>   skip requests whose path matches (repeatable),
                          e.g. -x '^/healthz$' -x '^/static/'
  -B, --exclude-bots      skip crawlers, scripts, probes and requests
                          without a user agent
  -g, --group-ids       group paths by route: /orders/42 -> /orders/:id
  -i, --interval <span>   traffic timeline bucket size: 1m, 15m, 1h, 1d...
                          (default: chosen to fit about 60 rows)
      --json              print the summary as JSON
  -h, --help              show this help
  -v, --version           show the version
`;

export interface Io {
  stdin: Readable;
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

function isoDate(name: string, raw: string | undefined): Date | undefined {
  if (raw === undefined) return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new UsageError(`--${name} is not a valid date: "${raw}"`);
  return d;
}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

/** Runs the CLI and returns its exit code: 0 ok, 1 runtime error, 2 usage error. */
export async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        top: { type: "string", short: "n" },
        status: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        "min-requests": { type: "string" },
        exclude: { type: "string", short: "x", multiple: true },
        "exclude-bots": { type: "boolean", short: "B" },
        "group-ids": { type: "boolean", short: "g" },
        interval: { type: "string", short: "i" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    io.stderr(`logscope: ${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }

  const { values, positionals } = parsed;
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
  let filter: EntryFilter | undefined;
  try {
    top = positiveInt("top", values.top, 10);
    minRequests = positiveInt("min-requests", values["min-requests"], 1);
    if (values.interval !== undefined) {
      const parsedInterval = parseInterval(values.interval);
      if (parsedInterval === null) {
        throw new UsageError(`--interval must look like 5m, 1h or 1d, got "${values.interval}"`);
      }
      intervalMinutes = parsedInterval;
    }
    const filters: EntryFilter[] = [];
    if (values.status !== undefined) {
      try {
        filters.push(statusFilter(values.status));
      } catch (err) {
        throw new UsageError((err as Error).message);
      }
    }
    if (values.exclude && values.exclude.length > 0) {
      try {
        filters.push(excludeFilter(values.exclude));
      } catch (err) {
        throw new UsageError((err as Error).message);
      }
    }
    if (values["exclude-bots"]) filters.push((entry) => !isAutomated(entry.userAgent));
    const since = isoDate("since", values.since);
    const until = isoDate("until", values.until);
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

  const transform: EntryTransform | undefined = values["group-ids"]
    ? (entry) => ({ ...entry, path: templatePath(entry.path) })
    : undefined;

  const analyzer = new Analyzer();
  const files = positionals.length > 0 ? positionals : ["-"];
  for (const file of files) {
    const input = file === "-" ? io.stdin : openLog(file);
    try {
      await analyzeStream(input, analyzer, { filter, transform });
    } catch (err) {
      io.stderr(`logscope: ${file}: ${(err as Error).message}\n`);
      return 1;
    }
  }

  const summary = analyzer.summary({ top, minRequests, intervalMinutes });
  io.stdout(values.json ? JSON.stringify(summary, null, 2) + "\n" : renderText(summary));
  return 0;
}
