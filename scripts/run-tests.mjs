// Runs every compiled test file with the built-in node:test runner.
// Listing files explicitly works the same on Node 18, 20 and 22 and on every OS
// (passing a directory or a shell glob to `node --test` does not).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dir = join("dist", "test");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".test.js"))
  .map((f) => join(dir, f));

if (files.length === 0) {
  console.error(`no test files found in ${dir}`);
  process.exit(1);
}

const { status } = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(status ?? 1);
