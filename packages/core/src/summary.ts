import { THRESHOLDS } from "./limits";
import type { Cluster, FlakyTest, Run, Summary, SummaryFormat, TestResult } from "./model";

/**
 * The summary-link numbers (spec §6.5 "What may leave"): integers and the format enum, nothing else. Never a test
 * name, message, file or path. `summaryParams` is the exact query the page shows the visitor before the click.
 */

export const SUMMARY_KEYS = [
  "runs",
  "tests",
  "failed_tests",
  "failed_attempts",
  "groups",
  "top3_share_pct",
  "flaky_tests",
  "intermittent_tests",
  "new_failures",
  "format",
] as const satisfies readonly (keyof Summary)[];

export function buildSummary(runs: Run[], tests: TestResult[], clusters: Cluster[], flaky: FlakyTest[]): Summary {
  const keys = new Set<string>();
  const failedKeys = new Set<string>();
  let failedAttempts = 0;
  for (const t of tests) {
    keys.add(t.key);
    if (t.status === "failed") failedKeys.add(t.key);
    failedAttempts += t.attempts.length;
  }
  const top = clusters.slice(0, THRESHOLDS.headlineTopGroups).reduce((n, c) => n + c.failedAttempts, 0);
  const formats = new Set(runs.map((r) => r.format));
  const format: SummaryFormat = formats.size === 1 ? [...formats][0]! : "mixed";
  return {
    runs: runs.length,
    tests: keys.size,
    failed_tests: failedKeys.size,
    failed_attempts: failedAttempts,
    groups: clusters.length,
    top3_share_pct: failedAttempts ? Math.round((top / failedAttempts) * 100) : 0,
    flaky_tests: flaky.filter((f) => f.primary !== "intermittent").length,
    intermittent_tests: flaky.filter((f) => f.primary === "intermittent").length,
    new_failures: clusters.filter((c) => c.newInLatest).length,
    format,
  };
}

export function summaryParams(s: Summary): Record<(typeof SUMMARY_KEYS)[number], string> {
  const out = {} as Record<(typeof SUMMARY_KEYS)[number], string>;
  for (const k of SUMMARY_KEYS) out[k] = String(s[k]);
  return out;
}

export function headline(clusters: Cluster[], failedAttempts: number): string | null {
  if (!failedAttempts || !clusters.length) return null;
  const n = Math.min(THRESHOLDS.headlineTopGroups, clusters.length);
  const share = Math.round((clusters.slice(0, n).reduce((x, c) => x + c.failedAttempts, 0) / failedAttempts) * 100);
  return n === 1 ? `The top group covers ${share}% of failed attempts` : `The top ${n} groups cover ${share}% of failed attempts`;
}

export function flakyHeadline(clusters: Cluster[]): string | null {
  const total = clusters.reduce((n, c) => n + c.retryFlakeAttempts, 0);
  if (!total) return null;
  const top = clusters
    .filter((c) => c.retryFlakeAttempts > 0)
    .sort((a, b) => b.retryFlakeAttempts - a.retryFlakeAttempts || a.rank - b.rank)
    .slice(0, THRESHOLDS.headlineTopGroups);
  const share = Math.round((top.reduce((n, c) => n + c.retryFlakeAttempts, 0) / total) * 100);
  return `${top.length} ${top.length === 1 ? "cause explains" : "causes explain"} ${share}% of your flaky failures`;
}
