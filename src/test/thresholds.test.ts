import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { formatApdex } from "../format.js";
import { parseDurationSpec, parsePercent, parseScore } from "../thresholds.js";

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

test("parseScore and formatApdex", () => {
  for (const [raw, value] of [["0", 0], ["1", 1], ["0.85", 0.85], [".9", 0.9], ["1.00", 1], [" 0.5 ", 0.5]] as const) {
    assert.equal(parseScore(raw), value, raw);
  }
  for (const bad of ["1.5", "-0.1", "85%", "abc", "", "0."]) assert.equal(parseScore(bad), null, bad);
  // Rounds down, so a score just under a limit never prints as equal to it.
  assert.equal(formatApdex(0.849), "0.84");
  assert.equal(formatApdex(0.29), "0.29");
  assert.equal(formatApdex(1), "1.00");
});

test("--apdex reports a score and --min-apdex gates on it", async () => {
  const report = await exec([SAMPLE, "--apdex", "500ms"]);
  assert.equal(report.code, 0);
  assert.match(report.out, /Apdex: {7}0\.84 \(T = 500 ms: 24 satisfied, 1 tolerating, 4 frustrated\)/);

  assert.equal((await exec([SAMPLE, "--apdex", "500ms", "--min-apdex", "0.84"])).code, 0);
  const failed = await exec([SAMPLE, "--apdex", "500ms", "--min-apdex", "0.9"]);
  assert.equal(failed.code, 3);
  assert.match(failed.err, /threshold exceeded: Apdex 0\.84 \(T = 500 ms\) is below --min-apdex 0\.90/);
  // A looser target raises the score.
  assert.equal((await exec([SAMPLE, "--apdex", "2s", "--min-apdex", "0.85"])).code, 0);
});

test("--min-apdex warns instead of failing when the log has no durations", async () => {
  const line = '1.2.3.4 - - [01/Jan/2026:00:00:00 +0000] "GET / HTTP/1.1" 200 1';
  const { code, err } = await exec(["--apdex", "1s", "--min-apdex", "0.5"], line);
  assert.equal(code, 0);
  assert.match(err, /warning: --min-apdex not checked/);
});

test("invalid --apdex options exit with code 2", async () => {
  for (const argv of [["--apdex", "0"], ["--apdex", "fast"], ["--min-apdex", "0.9"], ["--apdex", "1s", "--min-apdex", "2"]]) {
    const { code, err } = await exec([SAMPLE, ...argv]);
    assert.equal(code, 2, argv.join(" "));
    assert.match(err, /^logscope: /);
  }
});

test("--max-4xx-rate gates on client errors", async () => {
  const failed = await exec([SAMPLE, "--max-4xx-rate", "15"]);
  assert.equal(failed.code, 3);
  assert.match(failed.err, /threshold exceeded: 4xx rate 17\.2% \(5 of 29\) exceeds --max-4xx-rate 15\.0%/);
  assert.equal((await exec([SAMPLE, "--max-4xx-rate", "20%"])).code, 0);
  // Scanners' 404s are a common cause; dropping bots brings the rate down to 1 of 22.
  assert.equal((await exec([SAMPLE, "--max-4xx-rate", "15", "--exclude-bots"])).code, 0);
  assert.equal((await exec([SAMPLE, "--max-4xx-rate", "150"])).code, 2);
});
