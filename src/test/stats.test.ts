import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogEntry } from "../parser.js";
import {
  Analyzer,
  MAX_BUCKETS,
  chooseInterval,
  detectSpikes,
  median,
  parseInterval,
  percentile,
  rank,
  refererHost,
} from "../stats.js";

function entry(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    ip: "10.0.0.1",
    user: null,
    time: new Date("2026-01-01T00:00:00Z"),
    method: "GET",
    path: "/",
    protocol: "HTTP/1.1",
    status: 200,
    bytes: 100,
    referer: null,
    userAgent: null,
    durationMs: null,
    ...overrides,
  };
}

test("percentile uses nearest-rank", () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(xs, 50), 5);
  assert.equal(percentile(xs, 95), 10);
  assert.equal(percentile(xs, 0), 1);
  assert.equal(percentile(xs, 100), 10);
  assert.equal(percentile([42], 95), 42);
  assert.ok(Number.isNaN(percentile([], 50)));
});

test("rank sorts by count then key and applies the limit", () => {
  const m = new Map([["b", 2], ["a", 2], ["c", 5], ["d", 1]]);
  assert.deepEqual(rank(m, 3), [
    { key: "c", count: 5 },
    { key: "a", count: 2 },
    { key: "b", count: 2 },
  ]);
});

test("summary counts lines, statuses, bytes and time range", () => {
  const a = new Analyzer();
  a.add(entry({ status: 200, bytes: 10, time: new Date("2026-01-01T00:00:05Z") }));
  a.add(entry({ status: 404, bytes: 20, time: new Date("2026-01-01T00:00:01Z") }));
  a.add(entry({ status: 503, bytes: 30, time: new Date("2026-01-01T00:00:09Z") }));
  a.addMalformed();

  const s = a.summary();
  assert.equal(s.lines, 4);
  assert.equal(s.parsed, 3);
  assert.equal(s.malformed, 1);
  assert.equal(s.totalBytes, 60);
  assert.equal(s.firstSeen, "2026-01-01T00:00:01.000Z");
  assert.equal(s.lastSeen, "2026-01-01T00:00:09.000Z");
  assert.deepEqual(s.statusClasses, { "1xx": 0, "2xx": 1, "3xx": 0, "4xx": 1, "5xx": 1 });
});

test("top lists respect the top option", () => {
  const a = new Analyzer();
  for (const ip of ["1.1.1.1", "1.1.1.1", "2.2.2.2", "3.3.3.3"]) a.add(entry({ ip }));
  const s = a.summary({ top: 2 });
  assert.equal(s.topIps.length, 2);
  assert.deepEqual(s.topIps[0], { key: "1.1.1.1", count: 2 });
});

test("slowest endpoints are ordered by p95 and include error rate", () => {
  const a = new Analyzer();
  for (const d of [10, 20, 30]) a.add(entry({ path: "/fast", durationMs: d }));
  a.add(entry({ path: "/slow", durationMs: 900 }));
  a.add(entry({ path: "/slow", durationMs: 1200, status: 502 }));
  a.add(entry({ path: "/untimed" }));

  const s = a.summary();
  assert.deepEqual(
    s.slowest.map((e) => e.endpoint),
    ["GET /slow", "GET /fast"],
  );
  const slow = s.slowest[0]!;
  assert.equal(slow.count, 2);
  assert.equal(slow.p50, 900);
  assert.equal(slow.p95, 1200);
  assert.equal(slow.max, 1200);
  assert.equal(slow.errorRate, 0.5);
});

test("overall latency covers every timed request across endpoints", () => {
  const a = new Analyzer();
  for (let i = 1; i <= 100; i++) a.add(entry({ path: i % 2 ? "/a" : "/b", durationMs: i }));
  a.add(entry({ path: "/untimed" }));
  assert.deepEqual(a.summary({ minRequests: 1000 }).latency, { count: 100, p50: 50, p95: 95, p99: 99, max: 100 });
});

test("overall latency is null without durations", () => {
  const a = new Analyzer();
  a.add(entry());
  assert.equal(a.summary().latency, null);
});

test("minRequests hides endpoints with too few samples", () => {
  const a = new Analyzer();
  a.add(entry({ path: "/once", durationMs: 5000 }));
  for (let i = 0; i < 5; i++) a.add(entry({ path: "/often", durationMs: 10 }));
  assert.deepEqual(
    a.summary({ minRequests: 5 }).slowest.map((e) => e.endpoint),
    ["GET /often"],
  );
});

test("counts user agents, using - when missing", () => {
  const a = new Analyzer();
  a.add(entry({ userAgent: "curl/8.4.0" }));
  a.add(entry({ userAgent: "curl/8.4.0" }));
  a.add(entry({ userAgent: null }));
  assert.deepEqual(a.summary().topUserAgents, [
    { key: "curl/8.4.0", count: 2 },
    { key: "-", count: 1 },
  ]);
});

test("parseInterval accepts m/h/d and rejects everything else", () => {
  assert.equal(parseInterval("1m"), 1);
  assert.equal(parseInterval("15m"), 15);
  assert.equal(parseInterval("2h"), 120);
  assert.equal(parseInterval("1d"), 1440);
  for (const bad of ["0m", "5", "1w", "1.5h", "-1m", "", "m"]) assert.equal(parseInterval(bad), null, bad);
});

test("chooseInterval picks the smallest standard width that fits", () => {
  assert.equal(chooseInterval(7), 1);
  assert.equal(chooseInterval(60), 1);
  assert.equal(chooseInterval(61), 5);
  assert.equal(chooseInterval(24 * 60), 30);
  assert.equal(chooseInterval(365 * 24 * 60), 10080);
});

test("timeline fills quiet buckets and counts 5xx per bucket", () => {
  const a = new Analyzer();
  const at = (iso: string, status = 200) => a.add(entry({ time: new Date(iso), status }));
  at("2026-01-01T10:00:10Z");
  at("2026-01-01T10:00:50Z", 503);
  at("2026-01-01T10:03:00Z");

  const t = a.summary().timeline;
  assert.ok(t);
  assert.equal(t.intervalMinutes, 1);
  assert.deepEqual(t.buckets, [
    { start: "2026-01-01T10:00:00.000Z", requests: 2, errors: 1, spike: false },
    { start: "2026-01-01T10:01:00.000Z", requests: 0, errors: 0, spike: false },
    { start: "2026-01-01T10:02:00.000Z", requests: 0, errors: 0, spike: false },
    { start: "2026-01-01T10:03:00.000Z", requests: 1, errors: 0, spike: false },
  ]);
});

test("timeline honours an explicit interval and aligns buckets to it", () => {
  const a = new Analyzer();
  a.add(entry({ time: new Date("2026-01-01T10:07:00Z") }));
  a.add(entry({ time: new Date("2026-01-01T10:58:00Z") }));
  a.add(entry({ time: new Date("2026-01-01T11:01:00Z") }));
  const t = a.summary({ intervalMinutes: 60 }).timeline!;
  assert.deepEqual(
    t.buckets.map((b) => [b.start, b.requests]),
    [["2026-01-01T10:00:00.000Z", 2], ["2026-01-01T11:00:00.000Z", 1]],
  );
});

test("timeline widens an interval that would create too many buckets", () => {
  const a = new Analyzer();
  a.add(entry({ time: new Date("2020-01-01T00:00:00Z") }));
  a.add(entry({ time: new Date("2026-01-01T00:00:00Z") }));
  const t = a.summary({ intervalMinutes: 1 }).timeline!;
  assert.ok(t.intervalMinutes > 1);
  assert.ok(t.buckets.length <= MAX_BUCKETS + 1);
  assert.equal(t.buckets.reduce((n, b) => n + b.requests, 0), 2);
});

test("ranks paths by 4xx/5xx responses only", () => {
  const a = new Analyzer();
  a.add(entry({ path: "/ok", status: 200 }));
  a.add(entry({ path: "/ok", status: 304 }));
  a.add(entry({ path: "/missing", status: 404 }));
  a.add(entry({ path: "/broken", status: 500 }));
  a.add(entry({ path: "/broken", status: 503 }));
  assert.deepEqual(a.summary().topErrorPaths, [
    { key: "/broken", count: 2 },
    { key: "/missing", count: 1 },
  ]);
});

test("an empty analyzer produces an empty summary", () => {
  const s = new Analyzer().summary();
  assert.equal(s.lines, 0);
  assert.equal(s.firstSeen, null);
  assert.deepEqual(s.topPaths, []);
  assert.deepEqual(s.slowest, []);
  assert.equal(s.timeline, null);
});

test("ranks referrers without query strings and skips missing ones", () => {
  const a = new Analyzer();
  a.add(entry({ referer: "https://a.example/search?q=1" }));
  a.add(entry({ referer: "https://a.example/search?q=2" }));
  a.add(entry({ referer: "https://b.example/#top" }));
  a.add(entry({ referer: null }));
  assert.deepEqual(a.summary().topReferers, [
    { key: "https://a.example/search", count: 2 },
    { key: "https://b.example/", count: 1 },
  ]);
});

test("ranks paths by bytes sent and leaves out zero-byte paths", () => {
  const a = new Analyzer();
  a.add(entry({ path: "/big", bytes: 5000 }));
  a.add(entry({ path: "/small", bytes: 10 }));
  a.add(entry({ path: "/small", bytes: 15 }));
  a.add(entry({ path: "/empty", bytes: 0 }));
  assert.deepEqual(a.summary().topPathsByBytes, [
    { key: "/big", count: 5000 },
    { key: "/small", count: 25 },
  ]);
});

test("keeps the slowest individual requests, slowest first, earliest on ties", () => {
  const a = new Analyzer({ slowRequests: 3 });
  const durations = [5, 9, 1, 9, 7, 3];
  durations.forEach((d, i) => a.add(entry({ ip: `10.0.0.${i}`, durationMs: d })));
  a.add(entry({ ip: "untimed" }));
  assert.deepEqual(
    a.summary().slowRequests.map((r) => [r.durationMs, r.ip]),
    [[9, "10.0.0.1"], [9, "10.0.0.3"], [7, "10.0.0.4"]],
  );
});

test("slowRequests respects top and a capacity of zero", () => {
  const a = new Analyzer();
  for (let i = 1; i <= 20; i++) a.add(entry({ durationMs: i }));
  assert.deepEqual(a.summary({ top: 2 }).slowRequests.map((r) => r.durationMs), [20, 19]);

  const none = new Analyzer({ slowRequests: 0 });
  none.add(entry({ durationMs: 50 }));
  assert.deepEqual(none.summary().slowRequests, []);
});

test("median handles odd, even and empty lists", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test("detectSpikes flags clear outliers only", () => {
  assert.deepEqual(detectSpikes([10, 10, 10, 10, 10, 10, 50]), [false, false, false, false, false, false, true]);
  // A second, smaller burst is still caught: the MAD ignores the big one.
  assert.deepEqual(
    detectSpikes([20, 22, 19, 21, 20, 400, 23, 90, 20]).map((s, i) => (s ? i : -1)).filter((i) => i >= 0),
    [5, 7],
  );
  // Normal variation, tiny logs and short timelines are not spikes.
  assert.ok(!detectSpikes([8, 4, 4, 3, 3, 2, 5]).includes(true));
  assert.ok(!detectSpikes([0, 0, 0, 0, 0, 4]).includes(true));
  assert.ok(!detectSpikes([1, 1, 1, 100]).includes(true));
});

test("timeline buckets carry the spike flag", () => {
  const a = new Analyzer();
  for (let m = 0; m < 6; m++) {
    for (let i = 0; i < 3; i++) a.add(entry({ time: new Date(Date.UTC(2026, 0, 1, 10, m, i)) }));
  }
  for (let i = 0; i < 20; i++) a.add(entry({ time: new Date(Date.UTC(2026, 0, 1, 10, 6, i)) }));
  const buckets = a.summary().timeline!.buckets;
  assert.deepEqual(buckets.map((b) => b.spike), [false, false, false, false, false, false, true]);
});

test("apdex buckets requests by the target time and counts 5xx as frustrated", () => {
  const a = new Analyzer({ apdexMs: 100 });
  for (const ms of [10, 100]) a.add(entry({ durationMs: ms })); // satisfied (T is inclusive)
  for (const ms of [101, 400]) a.add(entry({ durationMs: ms })); // tolerating (4T is inclusive)
  a.add(entry({ durationMs: 401 })); // frustrated: too slow
  a.add(entry({ durationMs: 5, status: 503 })); // frustrated: server error
  a.add(entry({ status: 404 })); // no duration: not counted
  assert.deepEqual(a.summary().apdex, {
    thresholdMs: 100,
    score: (2 + 2 / 2) / 6,
    satisfied: 2,
    tolerating: 2,
    frustrated: 2,
  });
});

test("apdex is null without a target or without durations", () => {
  const plain = new Analyzer();
  plain.add(entry({ durationMs: 10 }));
  assert.equal(plain.summary().apdex, null);
  const untimed = new Analyzer({ apdexMs: 100 });
  untimed.add(entry());
  assert.equal(untimed.summary().apdex, null);
});

test("refererHost extracts the site and ignores what is not a URL", () => {
  assert.equal(refererHost("https://www.Google.com/search?q=x"), "google.com");
  assert.equal(refererHost("http://news.ycombinator.com/item?id=1"), "news.ycombinator.com");
  assert.equal(refererHost("android-app://com.example.app/"), "com.example.app");
  for (const bad of ["not a url", "/relative/path", "about:blank"]) assert.equal(refererHost(bad), null, bad);
});

test("bytes per client and referring sites", () => {
  const a = new Analyzer();
  a.add(entry({ ip: "10.0.0.1", bytes: 500, referer: "https://www.google.com/" }));
  a.add(entry({ ip: "10.0.0.1", bytes: 500, referer: "https://google.com/search?q=logs" }));
  a.add(entry({ ip: "10.0.0.2", bytes: 2000, referer: "https://duckduckgo.com/" }));
  a.add(entry({ ip: "10.0.0.3", bytes: 0, referer: "junk" }));
  const s = a.summary();
  assert.deepEqual(s.topIpsByBytes, [
    { key: "10.0.0.2", count: 2000 },
    { key: "10.0.0.1", count: 1000 },
  ]);
  assert.deepEqual(s.topReferringSites, [
    { key: "google.com", count: 2 },
    { key: "duckduckgo.com", count: 1 },
  ]);
});

test("hourOfDay sums requests per UTC hour across days", () => {
  const a = new Analyzer();
  const at = (iso: string) => a.add(entry({ time: new Date(iso) }));
  at("2026-01-01T09:15:00Z");
  at("2026-01-01T09:59:59Z");
  at("2026-01-01T23:00:00Z");
  at("2026-01-02T09:00:00Z");
  at("2026-01-02T10:30:00Z");
  const hours = a.summary().hourOfDay;
  assert.equal(hours?.length, 24);
  assert.equal(hours?.[9], 3);
  assert.equal(hours?.[10], 1);
  assert.equal(hours?.[23], 1);
  assert.equal(hours?.reduce((x, y) => x + y, 0), 5);
});

test("hourOfDay is null for logs shorter than a day", () => {
  const a = new Analyzer();
  a.add(entry({ time: new Date("2026-01-01T00:00:00Z") }));
  a.add(entry({ time: new Date("2026-01-01T23:59:59Z") }));
  assert.equal(a.summary().hourOfDay, null);
  assert.equal(new Analyzer().summary().hourOfDay, null);
});

test("protocols are counted per version", () => {
  const a = new Analyzer();
  a.add(entry({ protocol: "HTTP/2.0" }));
  a.add(entry({ protocol: "HTTP/2.0" }));
  a.add(entry({ protocol: "HTTP/1.1" }));
  assert.deepEqual(a.summary().protocols, [
    { key: "HTTP/2.0", count: 2 },
    { key: "HTTP/1.1", count: 1 },
  ]);
});

test("throughput reports the average and the busiest second", () => {
  const a = new Analyzer();
  const at = (iso: string) => a.add(entry({ time: new Date(iso) }));
  at("2026-01-01T00:00:00Z");
  at("2026-01-01T00:00:05Z");
  at("2026-01-01T00:00:05Z");
  at("2026-01-01T00:00:07Z");
  at("2026-01-01T00:00:07Z");
  at("2026-01-01T00:00:10Z");
  assert.deepEqual(a.summary().throughput, {
    averageRps: 6 / 10,
    peakRps: 2,
    // Ties go to the earliest second.
    peakAt: "2026-01-01T00:00:05.000Z",
  });
  const single = new Analyzer();
  single.add(entry());
  assert.equal(single.summary().throughput?.averageRps, 1);
  assert.equal(new Analyzer().summary().throughput, null);
});

test("responseBytes gives size percentiles", () => {
  const a = new Analyzer();
  for (const bytes of [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 10_000]) a.add(entry({ bytes }));
  assert.deepEqual(a.summary().responseBytes, { p50: 500, p95: 10_000, max: 10_000 });
  assert.equal(new Analyzer().summary().responseBytes, null);
});
