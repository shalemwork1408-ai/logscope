import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { parseDurationSpec, parsePercent } from "../thresholds.js";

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

test("parsePercent", () => {
  assert.equal(parsePercent("1"), 0.01);
  assert.equal(parsePercent("1%"), 0.01);
  assert.equal(parsePercent("0.5%"), 0.005);
  assert.equal(parsePercent("0"), 0);
  assert.equal(parsePercent("100"), 1);
  for (const bad of ["101", "-1", "abc", "1%%", ""]) assert.equal(parsePercent(bad), null, bad);
});

test("parseDurationSpec", () => {
  assert.equal(parseDurationSpec("250"), 250);
  assert.equal(parseDurationSpec("250ms"), 250);
  assert.equal(parseDurationSpec("1.5s"), 1500);
  for (const bad of ["fast", "1m", "-5ms", ""]) assert.equal(parseDurationSpec(bad), null, bad);
});

test("passes when within limits, still printing the report", async () => {
  // Sample: 3 of 29 requests are 5xx (10.3%), overall p95 is 3002 ms.
  const { code, out, err } = await exec([SAMPLE, "--max-error-rate", "11%", "--max-p95", "3.1s"]);
  assert.equal(code, 0, err);
  assert.equal(err, "");
  assert.match(out, /^29 requests/);
});

test("exits 3 and explains each exceeded limit", async () => {
  const { code, out, err } = await exec([SAMPLE, "--max-error-rate", "5", "--max-p95", "800ms", "--json"]);
  assert.equal(code, 3);
  assert.equal(JSON.parse(out).parsed, 29, "report is still printed");
  assert.match(err, /threshold exceeded: 5xx rate 10\.3% \(3 of 29\) exceeds --max-error-rate 5\.0%/);
  assert.match(err, /threshold exceeded: p95 latency 3\.00 s exceeds --max-p95 800 ms/);
});

test("warns instead of failing when p95 cannot be measured", async () => {
  const line = '1.2.3.4 - - [01/Jan/2026:00:00:00 +0000] "GET / HTTP/1.1" 200 10\n';
  const { code, err } = await exec(["--max-p95", "1s"], line);
  assert.equal(code, 0);
  assert.match(err, /warning: --max-p95 not checked: the log has no request durations/);
});

test("rejects malformed threshold values", async () => {
  assert.equal((await exec(["--max-error-rate", "lots"])).code, 2);
  assert.equal((await exec(["--max-p95", "1 minute"])).code, 2);
});
