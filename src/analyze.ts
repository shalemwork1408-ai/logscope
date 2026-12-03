import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import type { Readable } from "node:stream";
import { parseJsonLine } from "./jsonlog.js";
import { parseLine, type LogEntry } from "./parser.js";
import type { Analyzer } from "./stats.js";

export type EntryFilter = (entry: LogEntry) => boolean;
export type EntryTransform = (entry: LogEntry) => LogEntry;

export interface AnalyzeOptions {
  /** Entries for which this returns false are skipped. Runs before `transform`. */
  filter?: EntryFilter;
  /** Rewrites each kept entry before it is counted (e.g. path templating). */
  transform?: EntryTransform;
}

/** Opens a log file for reading, transparently gunzipping `*.gz` files. */
export function openLog(path: string): Readable {
  const file = createReadStream(path);
  if (!path.endsWith(".gz")) return file;
  const gunzip = createGunzip();
  // Surface read errors (missing file, permissions) on the stream we return,
  // and release the file handle if decompression fails (corrupt archive).
  file.on("error", (err) => gunzip.destroy(err));
  gunzip.on("error", () => file.destroy());
  return file.pipe(gunzip);
}

/**
 * Feeds every line of `input` into `analyzer`. Blank lines are ignored,
 * unparseable lines are counted as malformed, and entries rejected by
 * `options.filter` are skipped. Rejects if the stream errors (e.g. corrupt gzip).
 */
export async function analyzeStream(
  input: Readable,
  analyzer: Analyzer,
  options: AnalyzeOptions = {},
): Promise<void> {
  const { filter, transform } = options;
  // readline does not forward input errors to its async iterator on every
  // supported Node version, so race the read loop against the error event.
  const failed = new Promise<never>((_, reject) => input.once("error", reject));
  failed.catch(() => {});

  const consume = async () => {
    const rl = createInterface({ input, crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.trim() === "") continue;
      // Structured (JSON) and classic text lines may be mixed in one file.
      const entry = line.trimStart().startsWith("{") ? parseJsonLine(line) : parseLine(line);
      if (!entry) {
        analyzer.addMalformed();
        continue;
      }
      if (filter && !filter(entry)) continue;
      analyzer.add(transform ? transform(entry) : entry);
    }
  };

  try {
    await Promise.race([consume(), failed]);
  } catch (err) {
    input.destroy();
    throw err;
  }
}

/**
 * Builds a status filter from a spec such as `5xx`, `404` or `4xx,503`.
 * Throws on anything else.
 */
export function statusFilter(spec: string): EntryFilter {
  const tests = spec.split(",").map((raw) => {
    const part = raw.trim().toLowerCase();
    if (/^[1-5]xx$/.test(part)) {
      const cls = Number(part[0]);
      return (status: number) => Math.floor(status / 100) === cls;
    }
    if (/^[1-5]\d\d$/.test(part)) {
      const code = Number(part);
      return (status: number) => status === code;
    }
    throw new Error(`invalid status filter "${raw}" (expected e.g. 5xx, 404 or 4xx,503)`);
  });
  return (entry) => tests.some((t) => t(entry.status));
}

function compilePatterns(option: string, patterns: string[]): RegExp[] {
  return patterns.map((pattern) => {
    try {
      return new RegExp(pattern);
    } catch {
      throw new Error(`invalid --${option} pattern "${pattern}"`);
    }
  });
}

/**
 * Drops entries whose path matches any of the given regular expressions.
 * Paths are matched after the query string is removed. Throws on an invalid pattern.
 */
export function excludeFilter(patterns: string[]): EntryFilter {
  const regexes = compilePatterns("exclude", patterns);
  return (entry) => !regexes.some((re) => re.test(entry.path));
}

/**
 * Keeps only entries whose path matches at least one of the given regular
 * expressions (query string removed). Throws on an invalid pattern.
 */
export function includeFilter(patterns: string[]): EntryFilter {
  const regexes = compilePatterns("include", patterns);
  return (entry) => regexes.some((re) => re.test(entry.path));
}

/**
 * Keeps entries whose HTTP method is in a comma-separated list such as
 * `GET` or `post,put,delete` (case-insensitive). Throws on an invalid list.
 */
export function methodFilter(spec: string): EntryFilter {
  const methods = new Set<string>();
  for (const raw of spec.split(",")) {
    const method = raw.trim().toUpperCase();
    if (!/^[A-Z]+$/.test(method)) {
      throw new Error(`invalid method "${raw.trim()}" in --method (expected e.g. GET or POST,PUT)`);
    }
    methods.add(method);
  }
  return (entry) => methods.has(entry.method.toUpperCase());
}

/** Keeps entries whose timestamp falls in [since, until). Either bound may be omitted. */
export function timeFilter(since?: Date, until?: Date): EntryFilter {
  return (entry) =>
    (!since || entry.time >= since) && (!until || entry.time < until);
}

export function combineFilters(filters: EntryFilter[]): EntryFilter | undefined {
  if (filters.length === 0) return undefined;
  return (entry) => filters.every((f) => f(entry));
}
