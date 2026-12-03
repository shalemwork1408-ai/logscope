import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { formatChange, formatPoints, relativeChange, type Comparison } from "../compare.js";

const TEXT_LOG = join("examples", "access.log");
const JSON_LOG = join("examples", "access.json.log");

async function exec(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    stdin: Readable.from([""]),
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  return { code, out, err };
}

test("relativeChange, formatChange and formatPoints", () => {
  assert.equal(relativeChange(100, 125), 0.25);
  assert.equal(relativeChange(0, 5), null);
  assert.equal(formatChange(0.25), "+25.0%");
  assert.equal(formatChange(-0.031), "-3.1%");
  assert.equal(formatChange(0), "0.0%");
  assert.equal(formatChange(-0.0001), "0.0%");
  assert.equal(formatChange(null), "n/a");
  assert.equal(formatPoints(0.2, 0.103), "-9.7 pp");
  assert.equal(formatPoints(0.01, 0.025), "+1.5 pp");
  assert.equal(formatPoints(0.1, 0.1), "0.0 pp");
});

test("--baseline adds a comparison to the JSON output", async () => {
  const { code, out, err } = await exec([TEXT_LOG, "--baseline", JSON_LOG, "--json"]);
  assert.equal(code, 0, err);
  const c = (JSON.parse(out) as { comparison: Comparison }).comparison;

  assert.equal(c.baseline.requests, 5);
  assert.equal(c.current.requests, 29);
  assert.equal(c.baseline.errorRate, 0.2);
  assert.equal(c.baseline.clientErrorRate, 0.2);
  assert.equal(c.baseline.latency?.p95, 4010);
  assert.equal(c.current.latency?.p95, 3002);

  assert.deepEqual(
    c.endpoints.map((e) => [e.endpoint, e.baselineP95, e.currentP95]),
    [
      ["POST /api/checkout", 4010, 5000],
      ["GET /api/products", 81, 91],
      ["GET /.env", 1, 1],
      ["GET /healthz", 1, 1],
    ],
  );
});

test("the text report gains comparison tables", async () => {
  const { out } = await exec([TEXT_LOG, "-b", JSON_LOG]);
  assert.match(out, /Compared with baseline \(5 requests\)/);
  assert.match(out, /requests\/min\s+3\.0\s+4\.5\s+\+46\.9%/);
  assert.match(out, /5xx rate\s+20\.0%\s+10\.3%\s+-9\.7 pp/);
  assert.match(out, /p95 latency\s+4\.01 s\s+3\.00 s\s+-25\.1%/);
  assert.match(out, /Endpoint p95 vs baseline \(largest increase first\)\n.*\n\s+4\.01 s\s+5\.00 s\s+\+24\.7%\s+POST \/api\/checkout\n/);
});

test("the Markdown report gains comparison tables", async () => {
  const { out } = await exec([TEXT_LOG, "-b", JSON_LOG, "-f", "md"]);
  assert.match(out, /## Compared with baseline \(5 requests\)\n\n\| Metric \| Baseline \| Current \| Change \|/);
  assert.match(out, /\| `POST \/api\/checkout` \| 4\.01 s \| 5\.00 s \| \+24\.7% \|/);
});

test("filters apply to the baseline too", async () => {
  const { out } = await exec([TEXT_LOG, "-b", JSON_LOG, "--exclude-bots", "--json"]);
  const c = (JSON.parse(out) as { comparison: Comparison }).comparison;
  assert.equal(c.baseline.requests, 3);
});

test("--max-p95-increase fails only when p95 grew too much", async () => {
  // access.log -> access.json.log: p95 3.00 s -> 4.01 s (+33.6%).
  const worse = await exec([JSON_LOG, "-b", TEXT_LOG, "--max-p95-increase", "20%"]);
  assert.equal(worse.code, 3);
  assert.match(worse.err, /p95 latency rose \+33\.6% \(3\.00 s -> 4\.01 s\) exceeding --max-p95-increase 20\.0%/);

  assert.equal((await exec([JSON_LOG, "-b", TEXT_LOG, "--max-p95-increase", "40"])).code, 0);
  // The other direction is an improvement.
  assert.equal((await exec([TEXT_LOG, "-b", JSON_LOG, "--max-p95-increase", "0"])).code, 0);
});

test("baseline usage errors", async () => {
  assert.equal((await exec([TEXT_LOG, "--max-p95-increase", "10"])).code, 2);
  assert.equal((await exec([TEXT_LOG, "-b", JSON_LOG, "--max-p95-increase", "lots"])).code, 2);
  assert.equal((await exec([TEXT_LOG, "-b", "-"])).code, 2);
  const missing = await exec([TEXT_LOG, "-b", "no-such-baseline.log"]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no-such-baseline\.log/);
});
