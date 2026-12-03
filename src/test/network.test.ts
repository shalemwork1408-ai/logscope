import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { expandIpv6, networkOf } from "../network.js";
import type { Summary } from "../stats.js";

test("IPv4 addresses group to their /24", () => {
  assert.equal(networkOf("203.0.113.77"), "203.0.113.0/24");
  assert.equal(networkOf("10.0.0.5"), "10.0.0.0/24");
});

test("IPv6 addresses group to their /64", () => {
  assert.equal(networkOf("2001:db8:85a3:8d3:1319:8a2e:370:7348"), "2001:db8:85a3:8d3::/64");
  assert.equal(networkOf("2001:DB8::1"), "2001:db8:0:0::/64");
  assert.equal(networkOf("::1"), "0:0:0:0::/64");
  assert.equal(networkOf("fe80::1%eth0"), "fe80:0:0:0::/64");
});

test("IPv4-mapped IPv6 addresses are treated as IPv4", () => {
  assert.equal(networkOf("::ffff:192.0.2.128"), "192.0.2.0/24");
  assert.equal(networkOf("::ffff:c000:280"), "192.0.2.0/24");
});

test("anything that is not an address is left alone", () => {
  for (const value of ["-", "localhost", "999.1.1.1", "1.2.3", "2001:db8::1::2", "12345::", "1:2:3:4:5:6:7:8:9"]) {
    assert.equal(networkOf(value), value, value);
  }
});

test("expandIpv6", () => {
  assert.deepEqual(expandIpv6("::"), [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(expandIpv6("1::8"), [1, 0, 0, 0, 0, 0, 0, 8]);
  assert.deepEqual(expandIpv6("1:2:3:4:5:6:7:8"), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(expandIpv6("1:2:3:4:5:6:7"), null);
  assert.equal(expandIpv6("1:2:3:4:5:6:7:8::"), null);
});

test("--group-ips merges clients from the same network", async () => {
  const log = [
    '198.51.100.7 - - [01/Jan/2026:00:00:00 +0000] "GET /a HTTP/1.1" 200 1',
    '198.51.100.8 - - [01/Jan/2026:00:00:01 +0000] "GET /b HTTP/1.1" 200 1',
    '198.51.100.9 - - [01/Jan/2026:00:00:02 +0000] "GET /c HTTP/1.1" 200 1',
    '2001:db8:1:2::10 - - [01/Jan/2026:00:00:03 +0000] "GET /d HTTP/1.1" 200 1',
    '2001:db8:1:2::11 - - [01/Jan/2026:00:00:04 +0000] "GET /e HTTP/1.1" 200 1',
    '192.0.2.1 - - [01/Jan/2026:00:00:05 +0000] "GET /f HTTP/1.1" 200 1',
  ].join("\n");
  let out = "";
  const code = await run(["--group-ips", "--json"], {
    stdin: Readable.from([log]),
    stdout: (t) => (out += t),
    stderr: () => {},
  });
  assert.equal(code, 0);
  assert.deepEqual((JSON.parse(out) as Summary).topIps, [
    { key: "198.51.100.0/24", count: 3 },
    { key: "2001:db8:1:2::/64", count: 2 },
    { key: "192.0.2.0/24", count: 1 },
  ]);
});

test("--group-ips combines with --group-ids and applies to slow requests", async () => {
  let out = "";
  await run([join("examples", "access.log"), "-G", "-g", "--json"], {
    stdin: Readable.from([""]),
    stdout: (t) => (out += t),
    stderr: () => {},
  });
  const s = JSON.parse(out) as Summary;
  assert.ok(s.topIps.every((r) => r.key.endsWith("/24")));
  assert.equal(s.slowRequests[0]?.ip, "192.0.2.0/24");
  assert.ok(s.topPaths.some((r) => r.key === "/api/products/:id"));
});
