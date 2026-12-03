import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePath, parseDuration, parseLine, parseLogTime } from "../parser.js";

const COMBINED =
  '203.0.113.7 - alice [10/Oct/2026:13:55:36 -0700] "GET /api/users?page=2 HTTP/1.1" 200 2326 "https://example.com/" "curl/8.4.0" 0.042';

test("parses a full combined log line with nginx request_time", () => {
  const e = parseLine(COMBINED);
  assert.ok(e);
  assert.equal(e.ip, "203.0.113.7");
  assert.equal(e.user, "alice");
  assert.equal(e.method, "GET");
  assert.equal(e.path, "/api/users");
  assert.equal(e.protocol, "HTTP/1.1");
  assert.equal(e.status, 200);
  assert.equal(e.bytes, 2326);
  assert.equal(e.referer, "https://example.com/");
  assert.equal(e.userAgent, "curl/8.4.0");
  assert.equal(e.durationMs, 42);
  assert.equal(e.time.toISOString(), "2026-10-10T20:55:36.000Z");
});

test("parses common log format without referer, agent or duration", () => {
  const e = parseLine('10.0.0.1 - - [01/Jan/2026:00:00:00 +0000] "POST /login HTTP/1.0" 302 -');
  assert.ok(e);
  assert.equal(e.user, null);
  assert.equal(e.bytes, 0);
  assert.equal(e.referer, null);
  assert.equal(e.userAgent, null);
  assert.equal(e.durationMs, null);
});

test("keeps escaped quotes inside the user agent", () => {
  const e = parseLine(
    '10.0.0.1 - - [01/Jan/2026:00:00:00 +0000] "GET / HTTP/1.1" 200 5 "-" "bot \\"v2\\""',
  );
  assert.ok(e);
  assert.equal(e.userAgent, 'bot "v2"');
  assert.equal(e.referer, null);
});

test("marks non-HTTP request lines instead of dropping them", () => {
  const e = parseLine('10.0.0.1 - - [01/Jan/2026:00:00:00 +0000] "\\x16\\x03\\x01" 400 157 "-" "-"');
  assert.ok(e);
  assert.equal(e.method, "-");
  assert.equal(e.path, "-");
  assert.equal(e.status, 400);
});

test("returns null for malformed lines", () => {
  assert.equal(parseLine(""), null);
  assert.equal(parseLine("not a log line"), null);
  assert.equal(parseLine('1.2.3.4 - - [bad time] "GET / HTTP/1.1" 200 1'), null);
  assert.equal(parseLine('1.2.3.4 - - [01/Foo/2026:00:00:00 +0000] "GET / HTTP/1.1" 200 1'), null);
});

test("parseLogTime applies the timezone offset", () => {
  assert.equal(parseLogTime("01/Jan/2026:05:30:00 +0530")?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(parseLogTime("2026-01-01T00:00:00Z"), null);
});

test("parseDuration understands nginx seconds and Apache microseconds", () => {
  assert.equal(parseDuration("1.5"), 1500);
  assert.equal(parseDuration("250000"), 250);
  assert.equal(parseDuration("-"), null);
  assert.equal(parseDuration(undefined), null);
  assert.equal(parseDuration("fast"), null);
  assert.equal(parseDuration("0.029"), 29);
  assert.equal(parseDuration("1234"), 1.234);
});

test("normalizePath drops query strings and fragments", () => {
  assert.equal(normalizePath("/a/b?x=1"), "/a/b");
  assert.equal(normalizePath("/a#top"), "/a");
  assert.equal(normalizePath("?x=1"), "/");
});
