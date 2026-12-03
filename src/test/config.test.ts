import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { ConfigError, mergeConfig, validateConfig, type OptionSpec } from "../config.js";
import type { Summary } from "../stats.js";

const SAMPLE = join("examples", "access.log");
const CONFIG = join("examples", "logscope.config.json");

const SPEC: Record<string, OptionSpec> = {
  top: { type: "string" },
  exclude: { type: "string", multiple: true },
  "group-ids": { type: "boolean" },
  config: { type: "string" },
  help: { type: "boolean" },
};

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

test("validateConfig normalises values to command-line shapes", () => {
  assert.deepEqual(validateConfig({ top: 5, exclude: "^/x$", "group-ids": true }, SPEC), {
    top: "5",
    exclude: ["^/x$"],
    "group-ids": true,
  });
});

test("validateConfig rejects bad files with a clear reason", () => {
  const cases: [unknown, RegExp][] = [
    [[], /JSON object/],
    [{ nope: 1 }, /unknown option "nope"/],
    [{ help: true }, /unknown option "help"/],
    [{ config: "other.json" }, /unknown option "config"/],
    [{ "group-ids": "yes" }, /must be true or false/],
    [{ top: [1, 2] }, /single value/],
    [{ top: { n: 1 } }, /must be a string or number/],
    [{ exclude: [1, null] }, /list of strings/],
  ];
  for (const [raw, message] of cases) {
    assert.throws(() => validateConfig(raw, SPEC), (err: Error) => err instanceof ConfigError && message.test(err.message));
  }
});

test("mergeConfig: command line wins, repeatable options are combined", () => {
  const merged = mergeConfig(
    { top: "3", exclude: ["^/cli$"], "group-ids": undefined },
    { top: "5", exclude: ["^/file$"], "group-ids": true },
    SPEC,
  );
  assert.deepEqual(merged, { top: "3", exclude: ["^/file$", "^/cli$"], "group-ids": true });
});

test("--config applies the file's options", async () => {
  const { code, out, err } = await exec([SAMPLE, "--config", CONFIG, "--json"]);
  assert.equal(code, 0, err);
  const s = JSON.parse(out) as Summary;
  // Bots, /healthz and /static/ are excluded; ids are grouped; top is 5.
  assert.equal(s.parsed, 20);
  assert.equal(s.automated, 0);
  assert.ok(s.topPaths.some((r) => r.key === "/api/products/:id"));
  assert.equal(s.topPaths.length, 5);
});

test("command-line options override the config file", async () => {
  const { out } = await exec([SAMPLE, "-c", CONFIG, "--top", "2", "-x", "^/login$", "--json"]);
  const s = JSON.parse(out) as Summary;
  assert.equal(s.topPaths.length, 2);
  assert.equal(s.parsed, 17);
});

test("thresholds from the config file are enforced", async () => {
  const { code, err } = await exec([SAMPLE, "-c", CONFIG, "--max-p95", "1s"]);
  assert.equal(code, 3);
  assert.match(err, /exceeds --max-p95 1\.00 s/);
});

test("config file errors exit with code 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "logscope-config-"));
  try {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    const unknown = join(dir, "unknown.json");
    writeFileSync(unknown, '{"colour": "blue"}');
    const badValue = join(dir, "bad-value.json");
    writeFileSync(badValue, '{"max-p95": "soon"}');

    for (const [file, message] of [
      [bad, /invalid JSON/],
      [unknown, /unknown option "colour"/],
      [join(dir, "missing.json"), /cannot read file/],
    ] as const) {
      const { code, err } = await exec([SAMPLE, "--config", file]);
      assert.equal(code, 2, file);
      assert.match(err, message);
    }
    // Values are validated by the same rules as command-line options.
    const { code, err } = await exec([SAMPLE, "--config", badValue]);
    assert.equal(code, 2);
    assert.match(err, /--max-p95 must look like 800ms or 1\.5s/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
