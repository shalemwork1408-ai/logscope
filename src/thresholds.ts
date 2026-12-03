import { formatChange, relativeChange, type Comparison } from "./compare.js";
import { formatApdex, formatMs, pct } from "./format.js";
import type { Summary } from "./stats.js";

export interface Thresholds {
  /** Highest acceptable share of 5xx responses, as a fraction (0.01 = 1%). */
  maxErrorRate?: number;
  /** Highest acceptable share of 4xx responses, as a fraction. */
  maxClientErrorRate?: number;
  /** Highest acceptable overall p95 latency in milliseconds. */
  maxP95Ms?: number;
  /** Highest acceptable relative growth of overall p95 vs the baseline (0.2 = +20%). */
  maxP95Increase?: number;
  /** Lowest acceptable Apdex score, 0..1. */
  minApdex?: number;
}

export interface ThresholdResult {
  /** Limits that were exceeded; any entry means the check failed. */
  failures: string[];
  /** Limits that could not be evaluated (e.g. no durations in the log). */
  warnings: string[];
}

/** Parses "1", "1%", "0.5%" into a fraction (0.01, 0.01, 0.005). Accepts 0..100. */
export function parsePercent(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n <= 100 ? n / 100 : null;
}

/** Parses "250", "250ms", "1.5s" into milliseconds. A bare number means ms. */
export function parseDurationSpec(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "s" ? n * 1000 : n;
}

/** Parses an Apdex score such as "0.85" (0..1), or returns null. */
export function parseScore(raw: string): number | null {
  const text = raw.trim();
  return /^(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)$/.test(text) ? Number(text) : null;
}

/** Compares a summary against the configured limits. */
export function checkThresholds(s: Summary, t: Thresholds, comparison: Comparison | null = null): ThresholdResult {
  const failures: string[] = [];
  const warnings: string[] = [];

  if (t.maxErrorRate !== undefined) {
    const errors = s.statusClasses["5xx"] ?? 0;
    const rate = s.parsed === 0 ? 0 : errors / s.parsed;
    if (rate > t.maxErrorRate) {
      failures.push(
        `5xx rate ${pct(errors, s.parsed)} (${errors} of ${s.parsed}) exceeds --max-error-rate ${pct(t.maxErrorRate, 1)}`,
      );
    }
  }

  if (t.maxClientErrorRate !== undefined) {
    const errors = s.statusClasses["4xx"] ?? 0;
    const rate = s.parsed === 0 ? 0 : errors / s.parsed;
    if (rate > t.maxClientErrorRate) {
      failures.push(
        `4xx rate ${pct(errors, s.parsed)} (${errors} of ${s.parsed}) exceeds --max-4xx-rate ${pct(t.maxClientErrorRate, 1)}`,
      );
    }
  }

  if (t.maxP95Ms !== undefined) {
    if (!s.latency) {
      warnings.push("--max-p95 not checked: the log has no request durations");
    } else if (s.latency.p95 > t.maxP95Ms) {
      failures.push(`p95 latency ${formatMs(s.latency.p95)} exceeds --max-p95 ${formatMs(t.maxP95Ms)}`);
    }
  }

  if (t.minApdex !== undefined) {
    if (!s.apdex) {
      warnings.push("--min-apdex not checked: the log has no request durations");
    } else if (s.apdex.score < t.minApdex) {
      failures.push(
        `Apdex ${formatApdex(s.apdex.score)} (T = ${formatMs(s.apdex.thresholdMs)}) is below --min-apdex ${formatApdex(t.minApdex)}`,
      );
    }
  }

  if (t.maxP95Increase !== undefined && comparison) {
    const before = comparison.baseline.latency?.p95;
    const after = comparison.current.latency?.p95;
    if (before === undefined || after === undefined) {
      warnings.push("--max-p95-increase not checked: the current or baseline log has no request durations");
    } else {
      const change = relativeChange(before, after);
      if (change !== null && change > t.maxP95Increase) {
        failures.push(
          `p95 latency rose ${formatChange(change)} (${formatMs(before)} -> ${formatMs(after)}) ` +
            `exceeding --max-p95-increase ${formatChange(t.maxP95Increase).replace("+", "")}`,
        );
      }
    }
  }

  return { failures, warnings };
}
