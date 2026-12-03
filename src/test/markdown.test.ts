import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "../cli.js";
import { code } from "../markdown.js";

/** Runs the CLI, asserts success and returns stdout. */
async function output(argv: string[]): Promise<string> {
  let out = "";
  let err = "";
  const exit = await run(argv, {
    stdin: Readable.from([""]),
    stdout: (t) => (out += t),
    stderr: (t) => (err += t),
  });
  assert.equal(exit, 0, err);
  return out;
}

const SAMPLE = join("examples", "access.log");

test("code() escapes pipes and handles backticks", () => {
  assert.equal(code("/a_b*c"), "`/a_b*c`");
  assert.equal(code("/a|b"), "`/a\\|b`");
  assert.equal(code("x`y"), "`` x`y ``");
});

test("--format markdown renders headings and GFM tables", async () => {
  const md = await output([SAMPLE, "--format", "markdown", "--top", "3"]);
  assert.match(md, /^# Access log report\n\n- \*\*Requests:\*\* 29 \(1 malformed line skipped\)\n/);
  assert.match(md, /- \*\*Unique clients:\*\* 5\n/);
  assert.match(md, /- \*\*Automated clients:\*\* 7 \(24\.1%\)/);
  assert.match(md, /## Methods\n\n\| Count \| Share \| Method \|\n\| ---: \| ---: \| --- \|\n\| 21 \| 72\.4% \| `GET` \|/);
  assert.match(md, /## Status classes\n\n\| Class \| Requests \| Share \|\n\| --- \| ---: \| ---: \|\n\| 2xx \| 18 \| 62\.1% \|/);
  assert.match(md, /## Traffic \(1m buckets, UTC\)/);
  assert.match(md, /\| `POST \/api\/checkout` \| 4 \| 2\.42 s \| 5\.00 s \| 5\.00 s \| 50\.0% \|/);

  // Every table row has the same number of cells as its header.
  for (const block of md.split("\n\n").filter((b) => b.startsWith("|"))) {
    const rows = block.split("\n").filter((row) => row !== "");
    const widths = rows.map((row) => row.split(/(?<!\\)\|/).length);
    assert.equal(new Set(widths).size, 1, block);
  }
});

test("md is accepted as an alias, and an empty report says so", async () => {
  const md = await output([SAMPLE, "-f", "md", "--status", "1xx"]);
  assert.match(md, /^# Access log report\n\nNo requests matched \(1 malformed line skipped\)\.\n$/);
});

test("--json still works and conflicts with other formats", async () => {
  const json = await output([SAMPLE, "--json", "--format", "json"]);
  assert.equal(JSON.parse(json).parsed, 29);

  let err = "";
  const exit = await run([SAMPLE, "--json", "--format", "markdown"], {
    stdin: Readable.from([""]),
    stdout: () => {},
    stderr: (t) => (err += t),
  });
  assert.equal(exit, 2);
  assert.match(err, /--json conflicts with --format markdown/);
});
