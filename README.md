# logscope

[![CI](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml/badge.svg)](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml)

A small, dependency-free command-line tool that turns nginx / Apache access logs into a quick
health report: status code breakdown, traffic over time, overall and per-endpoint p50/p95/p99
latency, busiest, heaviest and most error-prone paths, top clients, user agents and referrers,
and how much traffic comes from bots and scripts.

It reads classic text logs and JSON-per-line logs (even mixed in one file), can compare a log
against a baseline such as "the hour before the deploy", and prints text, JSON or Markdown.
`--max-error-rate`, `--max-p95` and `--max-p95-increase` turn it into a pass/fail check for CI
and deploy pipelines.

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

# what changed since the deploy? fail if p95 got more than 20% worse
logscope after-deploy.log --baseline before-deploy.log --max-p95-increase 20%

# is a whole network hammering us? group clients by /24 (IPv4) or /64 (IPv6)
logscope access.log --group-ips --top 5

# keep the team's standard options in a file
logscope access.log --config logscope.config.json
```

Running it on the bundled sample,
`logscope examples/access.log -g -x '^/healthz$' -x '^/static/' --top 3`, prints:

```text
24 requests (1 malformed line skipped)
Time range:  2026-12-02T09:00:01.000Z to 2026-12-02T09:06:32.000Z
Transferred: 97.5 kB
Clients:     4 unique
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
| `-c, --config <file>` | Read default options from a JSON file (see below) |
| `-n, --top <n>` | Rows per top-N list (default 10) |
| `--status <spec>` | Only count matching statuses: `5xx`, `404`, `4xx,503` |
| `--since <time>` | Only count requests at or after this time: ISO 8601, or a span before now such as `30m`, `2h`, `7d` |
| `--until <time>` | Only count requests before this time (same forms) |
| `-I, --include <regex>` | Only count requests whose path matches; repeat to keep several patterns |
| `-m, --method <list>` | Only count these HTTP methods, e.g. `POST` or `post,put,delete` |
| `-x, --exclude <regex>` | Skip requests whose path matches; repeat for several patterns |
| `-B, --exclude-bots` | Skip crawlers, scripts, HTTP libraries, probes and requests without a user agent |
| `-g, --group-ids` | Group paths by route: numeric, UUID and long hex segments become `:id`, `:uuid`, `:hash` |
| `-d, --path-depth <n>` | Keep only the first n path segments, e.g. `/api/products/42` becomes `/api/products` with `2` |
| `-G, --group-ips` | Group clients by network: IPv4 /24, IPv6 /64 |
| `-i, --interval <span>` | Timeline bucket size such as `5m`, `1h`, `1d` (default: chosen to fit about 60 rows) |
| `--min-requests <n>` | Hide endpoints with fewer timed requests from the latency table (default 1) |
| `--max-error-rate <pct>` | Exit with code 3 if the 5xx share is above this, e.g. `1`, `0.5%` |
| `--max-4xx-rate <pct>` | Exit with code 3 if the 4xx share is above this, e.g. `5%` |
| `--max-p95 <time>` | Exit with code 3 if overall p95 latency is above this, e.g. `800ms`, `1.5s` |
| `--apdex <time>` | Report an Apdex score for this target response time, e.g. `500ms` |
| `--min-apdex <score>` | With `--apdex`: exit with code 3 if the score is below this, e.g. `0.85` |
| `-b, --baseline <file>` | Compare against an earlier log (repeatable); the same filters apply to it |
| `--max-p95-increase <pct>` | With `--baseline`: exit with code 3 if overall p95 grew by more than this, e.g. `20%` |
| `-f, --format <fmt>` | `text` (default), `json` or `markdown` (`md`) |
| `--json` | Shorthand for `--format json` |
| `-o, --output <file>` | Write the report to a file instead of standard output (`-` means stdout) |
| `-h, --help` / `-v, --version` | Help and version |

Exit codes: `0` success, `1` a file could not be read (missing, unreadable, corrupt gzip)
or the `--output` file could not be written, `2` invalid arguments, `3` a `--max-*` or
`--min-apdex` threshold was not met. With `3`, the report is still printed and each failed
limit is explained on stderr.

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

Both units are detected automatically (a decimal point means seconds).

### JSON logs

Lines that start with `{` are read as JSON records, so nginx's `escape=json` format and logs
shipped through a pipeline work without configuration:

```nginx
log_format json escape=json '{"time":"$time_iso8601","remote_addr":"$remote_addr",'
  '"request_method":"$request_method","request_uri":"$request_uri","status":$status,'
  '"body_bytes_sent":$body_bytes_sent,"request_time":$request_time,'
  '"http_referer":"$http_referer","http_user_agent":"$http_user_agent"}';
```

Common alternative field names are recognised too (`timestamp`/`@timestamp`, `client_ip`,
`method`, `path`/`url`, a combined `request` field, `status_code`, `bytes`, `user_agent`,
`duration_ms`...). Times may be ISO 8601, CLF or epoch seconds/milliseconds, and numbers may
be JSON strings. Records without a time, client address and valid status, such as application
log lines, are counted as malformed.

### Details worth knowing

- Query strings are stripped, so `/search?q=a` and `/search?q=b` are grouped as `/search`.
- Lines that cannot be parsed are counted as malformed and skipped, not treated as fatal.
- Non-HTTP noise such as TLS handshakes sent to a plain-HTTP port is kept with method `-`,
  so it still shows up in status and client counts.
- `--include` and `--exclude` match the query-stripped path and run before `--group-ids`, so
  you can exclude a specific object (`-x '^/orders/42$'`) and still group the rest. A request
  must match at least one `--include` pattern and no `--exclude` pattern to be counted.
- Timeline buckets are aligned to UTC and include quiet periods as zero rows. If an explicit
  `--interval` would produce more than 10,000 rows, a wider one is used; the JSON output
  reports the width actually used in `timeline.intervalMinutes`.
- Percentiles use the nearest-rank method; latency samples are held in memory per endpoint.
- The "Slowest requests" table lists individual requests (time, status, client, request), so
  you can find them in the raw log. Its length follows `--top`.
- Traffic spikes are flagged when a timeline bucket's request count exceeds
  `median + max(3.5 x 1.4826 x MAD, median, 5)`, where MAD is the median absolute deviation.
  That is a robust z-score that the spikes themselves cannot inflate, and it also requires at
  least double the typical traffic and five extra requests. Timelines with fewer than six
  buckets are never flagged. In JSON each bucket has a `spike` field.
- `--path-depth` is applied after `--group-ids`, so `-g -d 3` turns `/api/products/42/reviews`
  into `/api/products/:id`. It changes the paths in every table, including latency.
- "Top referring sites" groups referrers by host, dropping a leading `www.`; values that are
  not absolute URLs are left out of it. "Top clients by bytes received" ranks clients by the
  response bytes sent to them, which helps spot scrapers and heavy downloaders.
- When the log covers at least 24 hours, the report adds a "Traffic by hour of day" profile:
  requests per UTC hour, summed over every day, to show daily peaks. Shorter logs leave it out,
  and JSON reports `hourOfDay: null`.
- The "Protocols" table counts HTTP versions (`HTTP/1.1`, `HTTP/2.0`...). JSON logs without a
  protocol field are counted as `-`.
- With `--output`, warnings and threshold failures still go to stderr, and the report is
  written even when the exit code is `3`.
- "Throughput" divides the request count by the time range in seconds (at least one) for the
  average, and reports the busiest single second as the peak. Log timestamps have one-second
  resolution, so shorter bursts cannot be seen.
- Response sizes are the logged body bytes (`$body_bytes_sent` in nginx); `-` counts as 0.
- Relative `--since`/`--until` values are measured from the current time, which suits live
  logs: `logscope --since 15m /var/log/nginx/access.log`.
- `--group-ips` treats IPv4-mapped IPv6 addresses (`::ffff:192.0.2.1`) as IPv4 and leaves
  values that are not IP addresses unchanged.
- "Top bots" names each automated client by the user-agent token that identified it
  (`Googlebot`, `python-requests`, `kube-probe`...), with shares of all automated requests.
- "Probes" counts requests that look like vulnerability scanning: dotfiles such as `/.env` and
  `/.git/`, WordPress paths, admin panels such as `/phpmyadmin/`, `/cgi-bin/`, backup and
  dump files (`.bak`, `.sql`) and path traversal (`../`, `%2e%2e%2f`). A match means someone
  looked, not that it worked; check the status codes. The section is left out when nothing
  matched, and JSON reports `probes: null`.
- Scanners' 404s inflate the 4xx rate, so `--max-4xx-rate` is usually combined with
  `--exclude-bots`.
- Bot detection is a user-agent heuristic: it catches clients that identify themselves
  (crawlers, `curl`, `python-requests`, `kube-probe`, uptime monitors...) and treats a missing
  user agent as automated. Mobile app HTTP clients such as `okhttp` are not flagged. It is not
  a defence against bots that spoof a browser.
- If `--max-p95` or `--min-apdex` is set but the log has no durations, logscope prints a
  warning and does not fail.
- Apdex follows the usual definition for a target time T: timed requests at or under T are
  satisfied, those up to 4T are tolerating, and slower ones are frustrated, as is any 5xx
  response regardless of speed. The score is `(satisfied + tolerating / 2) / timed requests`,
  from 0 to 1. It is printed rounded down to two decimals, so `0.849` shows as `0.84`.

## Config files

`--config` reads a JSON object whose keys are the long option names. The values use the same
syntax as on the command line, and numbers are accepted where a number makes sense:

```json
{
  "exclude": ["^/healthz$", "^/static/"],
  "exclude-bots": true,
  "group-ids": true,
  "top": 5,
  "max-error-rate": "15%",
  "max-p95": "4s"
}
```

Options given on the command line override the file. Repeatable options (`exclude`,
`baseline`) are combined, with the file's values first. Unknown keys, wrong value types,
unreadable files and invalid JSON stop logscope with exit code `2` and a message naming the
problem. A ready-made example is in `examples/logscope.config.json`.

## Comparing with a baseline

`--baseline` reads one or more earlier logs, applies the same `--status`, `--exclude`,
`--exclude-bots`, time and `--group-ids` options, and appends a comparison to the report.
With `examples/access.json.log` as the baseline for `examples/access.log`:

```text
Compared with baseline (5 requests)
  metric        baseline  current   change
  requests             5       29  +480.0%
  requests/min       3.0      4.5   +46.9%
  5xx rate         20.0%    10.3%  -9.7 pp
  4xx rate         20.0%    17.2%  -2.8 pp
  p50 latency      81 ms    29 ms   -64.2%
  p95 latency     4.01 s   3.00 s   -25.1%
  p99 latency     4.01 s   5.00 s   +24.7%

Endpoint p95 vs baseline (largest increase first)
  baseline  current  change  endpoint
    4.01 s   5.00 s  +24.7%  POST /api/checkout
     81 ms    91 ms  +12.3%  GET /api/products
```

Error rates are compared in percentage points (pp) and everything else as a relative change.
Requests per minute are measured over each log's own time span, so logs of different lengths
can still be compared. Only endpoints timed in both logs appear in the endpoint table. In JSON
output, the same data is under `comparison`.

## Development

```sh
npm install
npm test          # builds with tsc, then runs node:test suites in dist/test
npm run typecheck
```

| Module | Responsibility |
| --- | --- |
| `src/parser.ts` | Parse one text (CLF) log line into a typed entry |
| `src/jsonlog.ts` | Parse one JSON log line, with field-name aliases |
| `src/stats.ts` | Streaming aggregation: counts, percentiles, timeline |
| `src/analyze.ts` | File/stdin/gzip input and entry filters |
| `src/paths.ts` | Route templating for `--group-ids` |
| `src/network.ts` | IPv4/IPv6 network grouping for `--group-ips` |
| `src/config.ts` | `--config` loading, validation and merging |
| `src/bots.ts` | Automated-client heuristic and bot names |
| `src/probes.ts` | Vulnerability-scan path patterns |
| `src/compare.ts` | Baseline comparison metrics and formatting |
| `src/thresholds.ts` | `--max-*` and `--min-apdex` limit parsing and checks |
| `src/format.ts`, `src/markdown.ts` | Text and Markdown renderers |
| `src/cli.ts`, `src/bin.ts` | Argument parsing and entry point |

## License

[MIT](LICENSE)
