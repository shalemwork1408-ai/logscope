# logscope

[![CI](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml/badge.svg)](https://github.com/shalemwork1408-ai/logscope/actions/workflows/ci.yml)

A small, dependency-free command-line tool that turns nginx / Apache access logs into a quick
health report: status code breakdown, busiest paths, top clients and the slowest endpoints by
p50/p95 latency.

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
```

Running it on the bundled sample, `logscope examples/access.log --top 5`, prints:

```text
29 requests (1 malformed line skipped)
Time range:  2026-12-02T09:00:01.000Z to 2026-12-02T09:06:32.000Z
Transferred: 193.8 kB

Status classes
  2xx  18  62.1%
  3xx   3  10.3%
  4xx   5  17.2%
  5xx   3  10.3%
...
Slowest endpoints (by p95)
     p50     p95     max  reqs    5xx  endpoint
  2.42 s  5.00 s  5.00 s     4  50.0%  POST /api/checkout
  410 ms  650 ms  650 ms     2  50.0%  GET /api/products/7/reviews
  215 ms  230 ms  230 ms     2   0.0%  POST /login
```

### Options

| Option | Description |
| --- | --- |
| `-n, --top <n>` | Rows per top-N list (default 10) |
| `--status <spec>` | Only count matching statuses: `5xx`, `404`, `4xx,503` |
| `--since <time>` | Only count requests at or after this ISO 8601 time |
| `--until <time>` | Only count requests before this ISO 8601 time |
| `--min-requests <n>` | Hide endpoints with fewer timed requests from the latency table (default 1) |
| `--json` | Print the full summary as JSON |
| `-h, --help` / `-v, --version` | Help and version |

Exit codes: `0` success, `1` a file could not be read (missing, unreadable, corrupt gzip),
`2` invalid arguments.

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
- Percentiles use the nearest-rank method; latency samples are held in memory per endpoint.

## Development

```sh
npm install
npm test          # builds with tsc, then runs node:test suites in dist/test
npm run typecheck
```

The code is split into a parser (`src/parser.ts`), a streaming aggregator (`src/stats.ts`),
input handling and filters (`src/analyze.ts`), text rendering (`src/format.ts`) and the
argument parsing / entry point (`src/cli.ts`, `src/bin.ts`).

## License

[MIT](LICENSE)
