/**
 * Parser for the NCSA Combined Log Format used by nginx and Apache, with an
 * optional trailing request-duration field.
 *
 *   127.0.0.1 - frank [10/Oct/2000:13:55:36 -0700] "GET /a.gif HTTP/1.0" 200 2326 "http://ref/" "Mozilla/4.08" 0.042
 *
 * The Common Log Format (no referer / user agent) is accepted too.
 */

export interface LogEntry {
  ip: string;
  user: string | null;
  time: Date;
  method: string;
  path: string;
  protocol: string;
  status: number;
  bytes: number;
  referer: string | null;
  userAgent: string | null;
  /** Request duration in milliseconds, when the log line carries one. */
  durationMs: number | null;
}

const LINE_RE =
  /^(\S+) \S+ (\S+) \[([^\]]+)\] "((?:[^"\\]|\\.)*)" (\d{3}) (\d+|-)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?(?: (\S+))?\s*$/;

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

const TIME_RE = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;

/** Parses `10/Oct/2000:13:55:36 -0700` into a UTC-correct Date, or null. */
export function parseLogTime(raw: string): Date | null {
  const m = TIME_RE.exec(raw);
  if (!m) return null;
  const [, dd, mon, yyyy, hh, mi, ss, sign, oh, om] = m as unknown as string[];
  const month = MONTHS[mon!];
  if (month === undefined) return null;
  const offsetMin = (Number(oh) * 60 + Number(om)) * (sign === "-" ? -1 : 1);
  const utc = Date.UTC(Number(yyyy), month, Number(dd), Number(hh), Number(mi), Number(ss));
  const date = new Date(utc - offsetMin * 60_000);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Interprets the trailing duration field. nginx's `$request_time` is in
 * seconds with a decimal point ("0.042"); Apache's `%D` is an integer number
 * of microseconds ("42000"). A value of "-" means unknown.
 */
export function parseDuration(raw: string | undefined): number | null {
  if (raw === undefined || raw === "-") return null;
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  const ms = raw.includes(".") ? n * 1000 : n / 1000;
  // Round to whole microseconds to drop float noise (0.029 * 1000 = 29.000000000000004).
  return Math.round(ms * 1000) / 1000;
}

function unescape(field: string | undefined): string | null {
  if (field === undefined || field === "-") return null;
  return field.replace(/\\(.)/g, "$1");
}

/** Strips the query string so `/search?q=a` and `/search?q=b` group together. */
export function normalizePath(target: string): string {
  const q = target.search(/[?#]/);
  const path = q === -1 ? target : target.slice(0, q);
  return path === "" ? "/" : path;
}

/** Parses one log line. Returns null for blank or malformed lines. */
export function parseLine(line: string): LogEntry | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const [, ip, user, rawTime, request, status, bytes, referer, ua, duration] = m;

  const time = parseLogTime(rawTime!);
  if (!time) return null;

  // A request line looks like "GET /path HTTP/1.1"; garbage such as "\x16\x03"
  // from TLS probes is kept but marked with method "-".
  const parts = unescape(request)?.split(" ") ?? [];
  const looksValid = parts.length === 3 && /^[A-Z]+$/.test(parts[0]!);

  return {
    ip: ip!,
    user: user === "-" ? null : user!,
    time,
    method: looksValid ? parts[0]! : "-",
    path: looksValid ? normalizePath(parts[1]!) : "-",
    protocol: looksValid ? parts[2]! : "-",
    status: Number(status),
    bytes: bytes === "-" ? 0 : Number(bytes),
    referer: unescape(referer),
    userAgent: unescape(ua),
    durationMs: parseDuration(duration),
  };
}
