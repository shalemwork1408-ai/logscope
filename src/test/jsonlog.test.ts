import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { parseJsonLine, parseJsonTime } from "../jsonlog.js";
import type { Summary } from "../stats.js";

test("parses an nginx escape=json record", () => {
  const e = parseJsonLine(
    '{"time":"2026-12-02T10:00:01+02:00","remote_addr":"1.2.3.4","remote_user":"","request_method":"GET",' +
      '"request_uri":"/a/b?x=1","server_protocol":"HTTP/2.0","status":200,"body_bytes_sent":512,' +
      '"request_time":0.042,"http_referer":"","http_user_agent":"curl/8.4.0"}',
  );
  assert.ok(e);
  assert.equal(e.ip, "1.2.3.4");
  assert.equal(e.user, null);
  assert.equal(e.time.toISOString(), "2026-12-02T08:00:01.000Z");
  assert.equal(e.method, "GET");
  assert.equal(e.path, "/a/b");
  assert.equal(e.protocol, "HTTP/2.0");
  assert.equal(e.status, 200);
  assert.equal(e.bytes, 512);
  assert.equal(e.durationMs, 42);
  assert.equal(e.referer, null);
  assert.equal(e.userAgent, "curl/8.4.0");
});

test("accepts aliases, string numbers, a combined request field and duration_ms", () => {
  const e = parseJsonLine(
    '{"@timestamp":1764669601,"client_ip":"5.6.7.8","request":"DELETE /items/3 HTTP/1.1",' +
      '"status_code":"204","bytes":"0","duration_ms":12.5,"user_agent":"app/1.0"}',
  );
  assert.ok(e);
  assert.equal(e.time.toISOString(), "2025-12-02T10:00:01.000Z");
  assert.equal(e.method, "DELETE");
  assert.equal(e.path, "/items/3");
  assert.equal(e.protocol, "HTTP/1.1");
  assert.equal(e.status, 204);
  assert.equal(e.durationMs, 12.5);
});

test("rejects records that are not requests", () => {
  for (const line of [
    '{"level":"info","msg":"worker started"}',
    '{"time":"2026-12-02T10:00:00Z","remote_addr":"1.2.3.4","status":999}',
    '{"time":"yesterday","remote_addr":"1.2.3.4","status":200}',
    '{"time":"2026-12-02T10:00:00Z","status":200}',
    "[1,2,3]",
    "{not json",
  ]) {
    assert.equal(parseJsonLine(line), null, line);
  }
});

test("parseJsonTime handles ISO, CLF and epoch seconds/milliseconds", () => {
  assert.equal(parseJsonTime("2026-01-01T00:00:00Z")?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(parseJsonTime("01/Jan/2026:00:00:00 +0000")?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(parseJsonTime(1767225600)?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(parseJsonTime(1767225600000)?.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(parseJsonTime("2026"), null);
  assert.equal(parseJsonTime(null), null);
});

test("the CLI reads JSON logs and mixes them with text logs", async () => {
  let out = "";
  const exit = await run([join("examples", "access.json.log"), join("examples", "access.log"), "--json"], {
    stdin: Readable.from([""]),
    stdout: (t) => (out += t),
    stderr: () => {},
  });
  assert.equal(exit, 0);
  const s = JSON.parse(out) as Summary;
  assert.equal(s.parsed, 29 + 5);
  assert.equal(s.malformed, 1 + 1);
  assert.equal(s.statusClasses["5xx"], 3 + 1);
  assert.equal(s.firstSeen, "2026-12-02T09:00:01.000Z");
  assert.equal(s.lastSeen, "2026-12-02T10:01:40.000Z");
});
