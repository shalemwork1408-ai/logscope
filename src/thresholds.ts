import { formatMs, pct } from "./format.js";
import type { Summary } from "./stats.js";

export interface Thresholds {
  /** Highest acceptable share of 5xx responses, as a fraction (0.01 = 1%). */
  maxErrorRate?: number;
  /** Highest acceptable overall p95 latency in milliseconds. */
  maxP95Ms?: number;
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

/** Compares a summary against the configured limits. */
export function checkThresholds(s: Summary, t: Thresholds): ThresholdResult {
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

  if (t.maxP95Ms !== undefined) {
    if (!s.latency) {
      warnings.push("--max-p95 not checked: the log has no request durations");
    } else if (s.latency.p95 > t.maxP95Ms) {
      failures.push(`p95 latency ${formatMs(s.latency.p95)} exceeds --max-p95 ${formatMs(t.maxP95Ms)}`);
    }
  }

  return { failures, warnings };
}
