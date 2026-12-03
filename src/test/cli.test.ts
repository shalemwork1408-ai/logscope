import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
// Async rm: on Windows a just-destroyed stream closes its handle on the next
// tick, and rmSync's synchronous retries would block that from happening.
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { run } from "../cli.js";
import { formatBytes, formatMs, truncate } from "../format.js";
import type { Summary } from "../stats.js";

// Tests run from the repository root (see scripts/run-tests.mjs).
const SAMPLE = join("examples", "access.log");

async function exec(argv: string[], stdin = "") {
  let out = "";
  let err = "";
  const code = await run(argv, {
    stdin: Readable.from([stdin]),
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  return { code, out, err };
}

async function json(argv: string[], stdin = ""): Promise<Summary> {
  const { code, out, err } = await exec(["--json", ...argv], stdin);
  assert.equal(code, 0, err);
  return JSON.parse(out) as Summary;
}

test("summarizes the bundled example log", async () => {
  const s = await json([SAMPLE]);
  assert.equal(s.lines, 30);
  assert.equal(s.parsed, 29);
  assert.equal(s.malformed, 1);
  assert.deepEqual(s.statusClasses, { "1xx": 0, "2xx": 18, "3xx": 3, "4xx": 5, "5xx": 3 });
  assert.equal(s.firstSeen, "2026-12-02T09:00:01.000Z");
  assert.equal(s.lastSeen, "2026-12-02T09:06:32.000Z");
  assert.deepEqual(s.topIps[0], { key: "198.51.100.23", count: 8 });
  assert.deepEqual(s.topUserAgents[0], { key: "Mozilla/5.0 (Macintosh)", count: 8 });

  assert.equal(s.automated, 7);
  assert.deepEqual(s.slowRequests[0], {
    time: "2026-12-02T09:05:30.000Z",
    method: "POST",
    path: "/api/checkout",
    status: 504,
    durationMs: 5000,
    ip: "192.0.2.55",
  });
  assert.deepEqual(s.slowRequests.slice(1, 3).map((r) => r.durationMs), [3002, 2415]);
  assert.deepEqual(s.topReferers[0], { key: "https://shop.example/", count: 8 });
  assert.deepEqual(s.topPathsByBytes[0], { key: "/static/app.js", count: 84211 });
  assert.deepEqual(s.topErrorPaths[0], { key: "/api/checkout", count: 2 });
  assert.equal(s.topErrorPaths.reduce((n, r) => n + r.count, 0), 8);
  assert.deepEqual(s.latency,{ count: 29, p50: 29, p95: 3002, p99: 5000, max: 5000 });

  const checkout = s.slowest[0]!;
  assert.equal(checkout.endpoint, "POST /api/checkout");
  assert.equal(checkout.count, 4);
  assert.equal(checkout.p95, 5000);
  assert.equal(checkout.errorRate, 0.5);
});

test("renders a readable text report", async () => {
  const { code, out } = await exec([SAMPLE, "--top", "3"]);
  assert.equal(code, 0);
  assert.match(out, /^29 requests \(1 malformed line skipped\)/);
  assert.match(out, /Status classes/);
  assert.match(out, /Top user agents/);
  assert.match(out, /Slowest requests\n\s+duration\s+status\s+time \(UTC\)\s+client\s+request\n\s+5\.00 s\s+504\s+2026-12-02 09:05:30\s+192\.0\.2\.55\s+POST \/api\/checkout\n/);
  assert.match(out, /Top referrers\n.*\n\s+8\s+27\.6%\s+https:\/\/shop\.example\/\n/);
  assert.match(out, /Top paths by bytes sent\n\s+bytes\s+share\s+path\n\s+84\.2 kB\s+43\.5%\s+\/static\/app\.js\n/);
  assert.match(out, /Top error paths \(4xx\/5xx; share of all errors\)\n.*\n\s+2\s+25\.0%\s+\/api\/checkout\n/);
  assert.match(out, /Latency: {5}p50 29 ms, p95 3\.00 s, p99 5\.00 s, max 5\.00 s \(29 timed\)/);
  assert.match(out, /Slowest endpoints \(by p95\)/);
  assert.match(out, /5\.00 s .*POST \/api\/checkout/);
});

test("reads from stdin when no file is given", async () => {
  const line = '1.2.3.4 - - [01/Jan/2026:00:00:00 +0000] "GET /x HTTP/1.1" 200 10\n';
  const s = await json([], line + line);
  assert.equal(s.parsed, 2);
  assert.deepEqual(s.topPaths, [{ key: "/x", count: 2 }]);
});

test("reads gzip-compressed logs and multiple files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "logscope-"));
  try {
    const gz = join(dir, "access.log.1.gz");
    writeFileSync(gz, gzipSync(readFileSync(SAMPLE)));
    const s = await json([SAMPLE, gz]);
    assert.equal(s.parsed, 58);
    assert.equal(s.malformed, 2);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("--status and time filters narrow the report", async () => {
  assert.equal((await json([SAMPLE, "--status", "5xx"])).parsed, 3);
  assert.equal((await json([SAMPLE, "--status", "404,403"])).parsed, 3);
  const window = await json([SAMPLE, "--since", "2026-12-02T09:04:00Z", "--until", "2026-12-02T09:05:00Z"]);
  assert.deepEqual(window.topPaths, [{ key: "/healthz", count: 3 }]);
});

test("--group-ids merges requests to the same route", async () => {
  const s = await json([SAMPLE, "--group-ids", "--top", "20"]);
  const paths = new Map(s.topPaths.map((r) => [r.key, r.count]));
  assert.equal(paths.get("/api/products/:id"), 2);
  assert.equal(paths.get("/api/products/:id/reviews"), 2);
  assert.equal(paths.get("/api/orders/:id"), 1);
  assert.equal(paths.has("/api/products/42"), false);
  assert.ok(s.slowest.some((e) => e.endpoint === "GET /api/products/:id" && e.count === 2));

  const ungrouped = await json([SAMPLE, "--top", "20"]);
  assert.ok(ungrouped.topPaths.some((r) => r.key === "/api/products/42"));
});

test("--exclude drops matching paths and can be repeated", async () => {
  assert.equal((await json([SAMPLE, "--exclude", "^/healthz$"])).parsed, 26);
  const s = await json([SAMPLE, "-x", "^/healthz$", "-x", "^/static/", "--top", "50"]);
  assert.equal(s.parsed, 24);
  assert.ok(!s.topPaths.some((r) => r.key === "/healthz" || r.key.startsWith("/static/")));
  // Query strings are stripped before matching.
  assert.equal((await json([SAMPLE, "-x", "page="])).parsed, 29);
});

test("--include keeps only matching paths and can be repeated", async () => {
  const api = await json([SAMPLE, "--include", "^/api/", "--top", "50"]);
  assert.equal(api.parsed, 14);
  assert.ok(api.topPaths.every((r) => r.key.startsWith("/api/")));
  assert.equal((await json([SAMPLE, "-I", "^/api/", "-I", "^/login"])).parsed, 17);
  // --exclude still applies to what --include kept.
  assert.equal((await json([SAMPLE, "-I", "^/api/", "-x", "^/api/products$"])).parsed, 10);
});

test("--method keeps only the listed HTTP methods", async () => {
  assert.equal((await json([SAMPLE, "--method", "GET"])).parsed, 21);
  const post = await json([SAMPLE, "-m", "post", "--top", "50"]);
  assert.equal(post.parsed, 7);
  assert.deepEqual(
    post.topPaths.map((r) => r.key),
    ["/api/checkout", "/login", "/api/cart"],
  );
  assert.equal((await json([SAMPLE, "-m", "GET, POST"])).parsed, 28);
});

test("reports HTTP methods and unique clients", async () => {
  const s = await json([SAMPLE]);
  assert.deepEqual(s.methods, [
    { key: "GET", count: 21 },
    { key: "POST", count: 7 },
    { key: "-", count: 1 },
  ]);
  assert.equal(s.uniqueClients, 5);
  assert.equal((await json([SAMPLE, "--group-ips"])).uniqueClients, 4);
  // Unlike topIps, the unique count is not cut off by --top.
  assert.equal((await json([SAMPLE, "--top", "1"])).uniqueClients, 5);
  const { out } = await exec([SAMPLE]);
  assert.match(out, /Clients: {5}5 unique/);
  assert.match(out, /Methods\n {2}count {2}share {2}method\n {5}21 {2}72\.4% {2}GET\n/);
});

test("--path-depth rolls paths up to a prefix and combines with --group-ids", async () => {
  const one = await json([SAMPLE, "--path-depth", "1", "--top", "50"]);
  assert.deepEqual(one.topPaths.slice(0, 3), [
    { key: "/api", count: 14 },
    { key: "/healthz", count: 3 },
    { key: "/login", count: 3 },
  ]);
  assert.equal(one.slowRequests[0]?.path, "/api");
  const two = await json([SAMPLE, "-d", "3", "-g", "--top", "50"]);
  assert.equal(two.topPaths.find((r) => r.key === "/api/products/:id")?.count, 4);
  assert.equal((await exec([SAMPLE, "-d", "0"])).code, 2);
});

test("text report ranks clients by bytes and lists referring sites", async () => {
  const { out } = await exec([SAMPLE]);
  assert.match(out, /Top clients by bytes received\n {5}bytes {2}share {2}ip\n {2}112\.0 kB {2}57\.8% {2}203\.0\.113\.10\n/);
  assert.match(out, /Top referring sites\n {2}count {2}share {2}site\n {5}15 {2}51\.7% {2}shop\.example\n/);
});

test("multi-day logs get an hour-of-day profile in text and Markdown", async () => {
  const line = (day: number, hour: number) =>
    `10.0.0.1 - - [0${day}/Jan/2026:${String(hour).padStart(2, "0")}:00:00 +0000] "GET / HTTP/2.0" 200 1`;
  const log = [line(1, 9), line(1, 14), line(2, 9), line(2, 23)].join("\n");
  const { out } = await exec([], log);
  assert.match(out, /Traffic by hour of day \(UTC; busiest 09:00\)\n {2}00:00 {44}0\n/);
  assert.match(out, /\n {2}09:00 {2}#{40} {2}2\n/);
  assert.match(out, /Protocols\n {2}count {3}share {2}protocol\n {6}4 {2}100\.0% {2}HTTP\/2\.0\n/);
  const md = (await exec(["-f", "md"], log)).out;
  assert.match(md, /## Traffic by hour of day \(UTC\)\n\n\| Hour \| Requests \| Share \|\n\| --- \| ---: \| ---: \|\n\| 00:00 \| 0 \| 0\.0% \|/);
  // The bundled sample covers a few minutes, so it has no profile.
  assert.equal((await json([SAMPLE])).hourOfDay, null);
  assert.doesNotMatch((await exec([SAMPLE])).out, /hour of day/);
});

test("names bots and reports security probes", async () => {
  const s = await json([SAMPLE]);
  assert.deepEqual(s.topBots, [
    { key: "kube-probe", count: 3 },
    { key: "python-requests", count: 3 },
    { key: "(no user agent)", count: 1 },
  ]);
  assert.deepEqual(s.probes, {
    requests: 2,
    clients: 1,
    topPaths: [
      { key: "/.env", count: 1 },
      { key: "/wp-login.php", count: 1 },
    ],
    topClients: [{ key: "203.0.113.77", count: 2 }],
  });
  const { out } = await exec([SAMPLE]);
  assert.match(out, /Probes: {6}2 requests from 1 client scanning for known weaknesses\n/);
  assert.match(out, /Top probed paths\n {2}count {2}share {2}path\n {6}1 {2}50\.0% {2}\/\.env\n/);
  const md = (await exec([SAMPLE, "-f", "md"])).out;
  assert.match(md, /- \*\*Security probes:\*\* 2 requests from 1 client\n/);
  assert.match(md, /## Top bots\n/);
  // Without bots there is nothing to name and nobody probing.
  const clean = await json([SAMPLE, "--exclude-bots"]);
  assert.deepEqual(clean.topBots, []);
  assert.equal(clean.probes, null);
  assert.doesNotMatch((await exec([SAMPLE, "-B"])).out, /Probes:|Top bots/);
});

test("--since and --until accept spans relative to now", async () => {
  // The sample runs from 09:00:01 to 09:06:32; pretend it is 09:10 now.
  const now = () => new Date("2026-12-02T09:10:00Z");
  const run5 = async (argv: string[]) => {
    let out = "";
    const code = await run(["--json", SAMPLE, ...argv], {
      stdin: Readable.from([""]),
      stdout: (t) => (out += t),
      stderr: () => {},
      now,
    });
    assert.equal(code, 0);
    return JSON.parse(out) as Summary;
  };
  const recent = await run5(["--since", "5m"]);
  assert.ok(recent.parsed > 0 && recent.parsed < 29);
  assert.ok(recent.firstSeen! >= "2026-12-02T09:05:00.000Z");
  const older = await run5(["--until", "5m"]);
  assert.equal(older.parsed + recent.parsed, 29);
  assert.equal((await run5(["--since", "1h"])).parsed, 29);
  assert.equal((await run5(["--since", "1d", "--until", "2h"])).parsed, 0);
  const bad = await exec([SAMPLE, "--since", "5 minutes"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--since must be an ISO 8601 time or a span such as 2h/);
});

test("reports response sizes and throughput", async () => {
  const s = await json([SAMPLE]);
  assert.deepEqual(s.throughput, { averageRps: 29 / 391, peakRps: 2, peakAt: "2026-12-02T09:00:02.000Z" });
  assert.equal(s.responseBytes?.p50, 412);
  const { out } = await exec([SAMPLE]);
  assert.match(out, /\nTransferred: 193\.8 kB \(median 412 B, p95 20\.5 kB, max 84\.2 kB per response\)\n/);
  assert.match(out, /\nThroughput: {2}0\.07 req\/s on average, peak 2 req\/s at 2026-12-02 09:00:02 UTC\n/);
  assert.match((await exec([SAMPLE, "-f", "md"])).out, /- \*\*Throughput:\*\* 0\.07 req\/s on average/);
});

test("--exclude-bots drops automated clients", async () => {
  const s = await json([SAMPLE, "--exclude-bots"]);
  assert.equal(s.parsed, 22);
  assert.equal(s.automated, 0);
  assert.ok(!s.topUserAgents.some((r) => /python-requests|kube-probe/.test(r.key) || r.key === "-"));
  const { out } = await exec([SAMPLE]);
  assert.match(out, /Automated: {3}7 requests \(24\.1%\) from bots, scripts and probes/);
});

test("--exclude runs before --group-ids", async () => {
  const s = await json([SAMPLE, "-g", "-x", "^/api/products/7", "--top", "50"]);
  assert.equal(s.topPaths.find((r) => r.key === "/api/products/:id")?.count, 1);
});

test("traffic timeline in JSON and text output", async () => {
  const auto = await json([SAMPLE]);
  assert.equal(auto.timeline?.intervalMinutes, 1);
  assert.deepEqual(
    auto.timeline?.buckets.map((b) => b.requests),
    [8, 4, 4, 3, 3, 2, 5],
  );
  assert.equal(auto.timeline?.buckets[1]?.errors, 1);

  const five = await json([SAMPLE, "--interval", "5m"]);
  assert.deepEqual(
    five.timeline?.buckets.map((b) => [b.start, b.requests, b.errors]),
    [
      ["2026-12-02T09:00:00.000Z", 22, 2],
      ["2026-12-02T09:05:00.000Z", 7, 1],
    ],
  );

  const { out } = await exec([SAMPLE]);
  assert.match(out, /Traffic \(1m buckets, UTC; peak 8 at 2026-12-02 09:00\)/);
  assert.match(out, /2026-12-02 09:00  #{40}  8\n/);
  assert.match(out, /2026-12-02 09:01  #{20} {20}  4  \(1 5xx\)\n/);
});

test("spikes are marked in the text and Markdown timelines", async () => {
  const line = (m: number, s: number) =>
    '1.2.3.4 - - [01/Jan/2026:10:0' + m + ':' + String(s).padStart(2, "0") + ' +0000] "GET / HTTP/1.1" 200 10\n';
  let log = "";
  for (let m = 0; m < 6; m++) for (let s = 0; s < 3; s++) log += line(m, s);
  for (let s = 0; s < 20; s++) log += line(6, s);

  const text = (await exec([], log)).out;
  assert.match(text, /peak 20 at 2026-01-01 10:06\) - 1 spike flagged/);
  assert.match(text, /2026-01-01 10:06  #{40}  20  <- spike\n/);
  assert.doesNotMatch(text, /10:05 .*spike/);

  const md = (await exec(["-f", "md"], log)).out;
  assert.match(md, /\| 2026-01-01 10:06 \| 20 \| 0 \| \*\*spike\*\* \|/);
  assert.match(md, /\| 2026-01-01 10:05 \| 3 \| 0 \|  \|/);
});

test("reports a missing file with exit code 1", async () => {
  const { code, err } = await exec(["does-not-exist.log"]);
  assert.equal(code, 1);
  assert.match(err, /does-not-exist\.log/);
});

test("reports a corrupt gzip file with exit code 1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "logscope-"));
  try {
    const bad = join(dir, "bad.log.gz");
    writeFileSync(bad, "definitely not gzip");
    const { code, err } = await exec([bad]);
    assert.equal(code, 1);
    assert.match(err, /bad\.log\.gz/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("rejects invalid options with exit code 2", async () => {
  for (const argv of [
    ["--top", "0"],
    ["--top", "abc"],
    ["--status", "200x"],
    ["--exclude", "(unclosed"],
    ["--include", "[bad"],
    ["--method", "GET,"],
    ["--method", "GE T"],
    ["--interval", "90s"],
    ["--since", "yesterday-ish"],
    ["--since", "2026-02-01", "--until", "2026-01-01"],
    ["--no-such-flag"],
  ]) {
    const { code, err } = await exec(argv);
    assert.equal(code, 2, `expected usage error for ${argv.join(" ")}`);
    assert.match(err, /^logscope: /);
  }
});

test("--help and --version", async () => {
  assert.match((await exec(["--help"])).out, /^Usage: logscope/);
  assert.match((await exec(["-v"])).out, /^\d+\.\d+\.\d+\n$/);
});

test("truncate shortens long strings only", () => {
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("exactly10!", 10), "exactly10!");
  assert.equal(truncate("this is far too long", 10), "this is...");
});

test("formatBytes and formatMs edge cases", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(999), "999 B");
  assert.equal(formatBytes(1500), "1.5 kB");
  assert.equal(formatBytes(999_950), "1.0 MB");
  assert.equal(formatBytes(2.5e15), "2.5 PB");
  assert.equal(formatBytes(Number.NaN), "NaN");
  assert.equal(formatMs(0.8), "0.8 ms");
  assert.equal(formatMs(42.4), "42 ms");
  assert.equal(formatMs(1250), "1.25 s");
  assert.equal(formatMs(Number.NaN), "-");
});

test("--output writes the report to a file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "logscope-out-"));
  try {
    const file = join(dir, "report.md");
    const { code, out } = await exec([SAMPLE, "-f", "md", "-o", file]);
    assert.equal(code, 0);
    assert.equal(out, "");
    assert.match(readFileSync(file, "utf8"), /^# Access log report\n/);

    // The report is still written when a threshold fails.
    const failed = await exec([SAMPLE, "--max-error-rate", "1", "--output", file, "--json"]);
    assert.equal(failed.code, 3);
    assert.equal((JSON.parse(readFileSync(file, "utf8")) as Summary).parsed, 29);

    // "-" means standard output.
    assert.match((await exec([SAMPLE, "-o", "-"])).out, /^29 requests/);

    const bad = await exec([SAMPLE, "-o", join(dir, "missing", "report.txt")]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /^logscope: cannot write .*report\.txt: /);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
