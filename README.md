# logscope

[![CI](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml/badge.svg)](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml)

A small, dependency-free command-line tool that turns nginx / Apache access logs into a quick
health report: status code breakdown, traffic over time, overall and per-endpoint p50/p95/p99
latency, busiest and most error-prone paths, top clients and user agents, and how much traffic
comes from bots and scripts.

Reports can be printed as text, JSON or Markdown, and `--max-error-rate` / `--max-p95` turn
logscope into a pass/fail check for CI and deploy pipelines.

It streams input line by line, so it works on multi-gigabyte logs and on `.gz` rotations
without unpacking them first.

## Install

Requires Node.js 18 or newer.

```sh
git clone https://github.com/shalemwork1408-ai/logscope.git
cd logscope
npm install
npm run build
npm link        # optional: puts `logscope` on your PATH
```

## Usage

```sh
logscope /var/log/nginx/access.log
logscope access.log access.log.1 access.log.2.gz   # several files, gzip included
tail -n 10000 access.log | logscope                 # standard input
logscope access.log --status 5xx --top 5            # only server errors
logscope access.log --since 2026-12-02T09:00:00Z --until 2026-12-02T10:00:00Z
logscope access.log --json | jq '.slowest[0]'       # machine-readable output

# per-route latency, ignoring health checks and static files, hourly traffic
logscope access.log --group-ids -x '^/healthz$' -x '^/static/' --interval 1h

# human traffic only, as a Markdown report to paste into an issue or PR
logscope access.log --exclude-bots --format markdown > report.md

# fail a canary check if more than 1% of requests are 5xx or p95 is above 800 ms
logscope canary.log --max-error-rate 1% --max-p95 800ms || echo "canary unhealthy"
```

Running it on the bundled sample,
`logscope examples/access.log -g -x '^/healthz$' -x '^/static/' --top 3`, prints:

```text
24 requests (1 malformed line skipped)
Time range:  2026-12-02T09:00:01.000Z to 2026-12-02T09:06:32.000Z
Transferred: 97.5 kB
Automated:   4 requests (16.7%) from bots, scripts and probes
Latency:     p50 46 ms, p95 3.00 s, p99 5.00 s, max 5.00 s (24 timed)

Status classes
  2xx  13  54.2%
  3xx   3  12.5%
  4xx   5  20.8%
  5xx   3  12.5%

Traffic (1m buckets, UTC; peak 6 at 2026-12-02 09:00)
  2026-12-02 09:00  ########################################  6
  2026-12-02 09:01  ###########################               4  (1 5xx)
  2026-12-02 09:02  ###########################               4
  2026-12-02 09:03  ####################                      3  (1 5xx)
  2026-12-02 09:04                                            0
  2026-12-02 09:05  #############                             2  (1 5xx)
  2026-12-02 09:06  #################################         5
...
Top error paths (4xx/5xx; share of all errors)
  count  share  path
      2  25.0%  /api/checkout
      1  12.5%  -
      1  12.5%  /.env
...
Top user agents
  count  share  user agent
      8  33.3%  Mozilla/5.0 (Macintosh)
      6  25.0%  Mozilla/5.0 (X11; Linux x86_64)
      6  25.0%  okhttp/4.12.0

Slowest endpoints (by p95)
     p50     p95     max  reqs    5xx  endpoint
  2.42 s  5.00 s  5.00 s     4  50.0%  POST /api/checkout
  410 ms  650 ms  650 ms     2  50.0%  GET /api/products/:id/reviews
  215 ms  230 ms  230 ms     2   0.0%  POST /login
```

### Options

| Option | Description |
| --- | --- |
| `-n, --top <n>` | Rows per top-N list (default 10) |
| `--status <spec>` | Only count matching statuses: `5xx`, `404`, `4xx,503` |
| `--since <time>` | Only count requests at or after this ISO 8601 time |
| `--until <time>` | Only count requests before this ISO 8601 time |
| `-x, --exclude <regex>` | Skip requests whose path matches; repeat for several patterns |
| `-B, --exclude-bots` | Skip crawlers, scripts, HTTP libraries, probes and requests without a user agent |
| `-g, --group-ids` | Group paths by route: numeric, UUID and long hex segments become `:id`, `:uuid`, `:hash` |
| `-i, --interval <span>` | Timeline bucket size such as `5m`, `1h`, `1d` (default: chosen to fit about 60 rows) |
| `--min-requests <n>` | Hide endpoints with fewer timed requests from the latency table (default 1) |
| `--max-error-rate <pct>` | Exit with code 3 if the 5xx share is above this, e.g. `1`, `0.5%` |
| `--max-p95 <time>` | Exit with code 3 if overall p95 latency is above this, e.g. `800ms`, `1.5s` |
| `-f, --format <fmt>` | `text` (default), `json` or `markdown` (`md`) |
| `--json` | Shorthand for `--format json` |
| `-h, --help` / `-v, --version` | Help and version |

Exit codes: `0` success, `1` a file could not be read (missing, unreadable, corrupt gzip),
`2` invalid arguments, `3` a `--max-*` threshold was exceeded. With `3`, the report is still
printed to stdout and each exceeded limit is explained on stderr.

## Log format

logscope reads the NCSA **combined** format (the default for both nginx and Apache) and the
shorter **common** format. To get latency numbers, append the request duration as the last
field:

```nginx
# nginx: $request_time is in seconds, e.g. 0.042
log_format timed '$remote_addr - $remote_user [$time_local] "$request" '
                 '$status $body_bytes_sent "$http_referer" "$http_user_agent" $request_time';
access_log /var/log/nginx/access.log timed;
```

```apache
# Apache: %D is in microseconds, e.g. 42000
LogFormat "%h %l %u %t \"%r\" %>s %b \"%{Referer}i\" \"%{User-agent}i\" %D" timed
CustomLog logs/access_log timed
```

Both units are detected automatically (a decimal point means seconds). Details worth knowing:

- Query strings are stripped, so `/search?q=a` and `/search?q=b` are grouped as `/search`.
- Lines that cannot be parsed are counted as malformed and skipped, not treated as fatal.
- Non-HTTP noise such as TLS handshakes sent to a plain-HTTP port is kept with method `-`,
  so it still shows up in status and client counts.
- `--exclude` matches the query-stripped path and runs before `--group-ids`, so you can
  exclude a specific object (`-x '^/orders/42$'`) and still group the rest.
- Timeline buckets are aligned to UTC and include quiet periods as zero rows. If an explicit
  `--interval` would produce more than 10,000 rows, a wider one is used; the JSON output
  reports the width actually used in `timeline.intervalMinutes`.
- Percentiles use the nearest-rank method; latency samples are held in memory per endpoint.
- Bot detection is a user-agent heuristic: it catches clients that identify themselves
  (crawlers, `curl`, `python-requests`, `kube-probe`, uptime monitors...) and treats a missing
  user agent as automated. Mobile app HTTP clients such as `okhttp` are not flagged. It is not
  a defence against bots that spoof a browser.
- If `--max-p95` is set but the log has no durations, logscope prints a warning and does not
  fail.

## Development

```sh
npm install
npm test          # builds with tsc, then runs node:test suites in dist/test
npm run typecheck
```

| Module | Responsibility |
| --- | --- |
| `src/parser.ts` | Parse one log line into a typed entry |
| `src/stats.ts` | Streaming aggregation: counts, percentiles, timeline |
| `src/analyze.ts` | File/stdin/gzip input and entry filters |
| `src/paths.ts` | Route templating for `--group-ids` |
| `src/bots.ts` | Automated-client heuristic |
| `src/thresholds.ts` | `--max-*` limit parsing and checks |
| `src/format.ts`, `src/markdown.ts` | Text and Markdown renderers |
| `src/cli.ts`, `src/bin.ts` | Argument parsing and entry point |

## License

[MIT](LICENSE)
