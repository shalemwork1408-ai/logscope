/**
 * Parser for structured (JSON-per-line) access logs, such as nginx with
 * `log_format ... escape=json`, Caddy-style flat logs, or anything shipped
 * through a log pipeline that emits one JSON object per request.
 *
 * Field names vary between setups, so each field is looked up under several
 * common aliases. The first alias present wins.
 */
import { normalizePath, parseLogTime, type LogEntry } from "./parser.js";

type Json = Record<string, unknown>;

const ALIASES = {
  time: ["time", "timestamp", "@timestamp", "time_iso8601", "time_local", "ts"],
  ip: ["remote_addr", "client_ip", "remote_ip", "ip", "client"],
  user: ["remote_user", "user"],
  method: ["request_method", "method"],
  uri: ["request_uri", "uri", "path", "url"],
  request: ["request"],
  protocol: ["server_protocol", "protocol", "proto"],
  status: ["status", "status_code", "response_status"],
  bytes: ["body_bytes_sent", "bytes_sent", "bytes", "size", "response_size"],
  referer: ["http_referer", "referer", "referrer"],
  userAgent: ["http_user_agent", "user_agent", "useragent", "agent"],
  /** Seconds, like nginx's $request_time. */
  seconds: ["request_time", "duration_s", "response_time"],
  /** Milliseconds. */
  millis: ["duration_ms", "request_time_ms", "response_time_ms", "latency_ms"],
} as const;

function pick(obj: Json, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== "" && value !== "-") return value;
  }
  return undefined;
}

function str(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}

/** ISO 8601 strings, CLF timestamps, or epoch seconds / milliseconds. */
export function parseJsonTime(value: unknown): Date | null {
  if (typeof value === "number") {
    // Heuristic: anything past ~2001 in milliseconds is > 1e12.
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value !== "string") return null;
  const clf = parseLogTime(value);
  if (clf) return clf;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Parses one JSON log line. Returns null if it is not a usable request record. */
export function parseJsonLine(line: string): LogEntry | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return null;
  const rec = obj as Json;

  const time = parseJsonTime(pick(rec, ALIASES.time));
  const status = num(pick(rec, ALIASES.status));
  const ip = str(pick(rec, ALIASES.ip));
  if (!time || status === null || !Number.isInteger(status) || status < 100 || status > 599 || !ip) {
    return null;
  }

  let method = str(pick(rec, ALIASES.method));
  let target = str(pick(rec, ALIASES.uri));
  let protocol = str(pick(rec, ALIASES.protocol));
  // Fall back to a combined "GET /path HTTP/1.1" request field.
  const request = str(pick(rec, ALIASES.request));
  if ((!method || !target) && request) {
    const parts = request.split(" ");
    if (parts.length === 3) {
      method ??= parts[0]!;
      target ??= parts[1]!;
      protocol ??= parts[2]!;
    }
  }

  const seconds = num(pick(rec, ALIASES.seconds));
  const millis = num(pick(rec, ALIASES.millis));
  const durationMs =
    millis !== null ? millis : seconds !== null ? Math.round(seconds * 1_000_000) / 1000 : null;

  const user = str(pick(rec, ALIASES.user));
  const bytes = num(pick(rec, ALIASES.bytes));

  return {
    ip,
    user,
    time,
    method: method && /^[A-Z]+$/.test(method) ? method : "-",
    path: target ? normalizePath(target) : "-",
    protocol: protocol ?? "-",
    status,
    bytes: bytes !== null && bytes >= 0 ? bytes : 0,
    referer: str(pick(rec, ALIASES.referer)),
    userAgent: str(pick(rec, ALIASES.userAgent)),
    durationMs: durationMs !== null && durationMs >= 0 ? durationMs : null,
  };
}
