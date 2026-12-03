/**
 * JSON config files for --config. Keys are the long option names, values
 * use the same syntax as on the command line:
 *
 *   {
 *     "exclude": ["^/healthz$", "^/static/"],
 *     "exclude-bots": true,
 *     "group-ids": true,
 *     "max-error-rate": "1%",
 *     "max-p95": "800ms",
 *     "top": 5
 *   }
 *
 * Command-line options win over the file; for repeatable options (exclude,
 * baseline) the file's values come first and the command line adds to them.
 */
import { readFileSync } from "node:fs";

export interface OptionSpec {
  type: "string" | "boolean";
  multiple?: boolean;
}

export type ConfigValue = string | boolean | string[];

export class ConfigError extends Error {}

/** Options that make no sense in a file. */
const NOT_CONFIGURABLE = new Set(["config", "help", "version"]);

/** Validates a parsed config object against the CLI's option definitions. */
export function validateConfig(raw: unknown, spec: Record<string, OptionSpec>): Record<string, ConfigValue> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ConfigError("must contain a JSON object");
  }
  const result: Record<string, ConfigValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    const option = spec[key];
    if (!option || NOT_CONFIGURABLE.has(key)) throw new ConfigError(`unknown option "${key}"`);

    if (option.type === "boolean") {
      if (typeof value !== "boolean") throw new ConfigError(`"${key}" must be true or false`);
      result[key] = value;
      continue;
    }

    const asString = (v: unknown): string => {
      if (typeof v === "string") return v;
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
      throw new ConfigError(`"${key}" must be a string${option.multiple ? " or a list of strings" : " or number"}`);
    };
    if (option.multiple) {
      result[key] = Array.isArray(value) ? value.map(asString) : [asString(value)];
    } else {
      if (Array.isArray(value)) throw new ConfigError(`"${key}" takes a single value, not a list`);
      result[key] = asString(value);
    }
  }
  return result;
}

/** Reads and validates a config file. Throws ConfigError with a readable message. */
export function loadConfig(path: string, spec: Record<string, OptionSpec>): Record<string, ConfigValue> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new ConfigError(`cannot read file: ${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    throw new ConfigError(`invalid JSON: ${(err as Error).message}`);
  }
  return validateConfig(parsed, spec);
}

/**
 * Merges config values under command-line values. Repeatable options are
 * concatenated (config first); other options keep the command-line value
 * when one was given.
 */
export function mergeConfig(
  cli: Record<string, ConfigValue | undefined>,
  config: Record<string, ConfigValue>,
  spec: Record<string, OptionSpec>,
): Record<string, ConfigValue | undefined> {
  const merged = { ...cli };
  for (const [key, value] of Object.entries(config)) {
    if (spec[key]?.multiple) {
      merged[key] = [...(value as string[]), ...((cli[key] as string[] | undefined) ?? [])];
    } else if (merged[key] === undefined) {
      merged[key] = value;
    }
  }
  return merged;
}
