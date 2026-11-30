import type { Category, Cluster, FlakyLabel, Result, Status } from "./model";
import { ruleLabel } from "./normalize";

/**
 * Exports (guide 11 §6.8): issue-ready Markdown, the engine's JSON (per-test part in the ingest `tests[]` shape) and
 * a redacted prompt (templates and counts only). The attribution line is on by default (owner, 2026-11-30).
 */

export const ATTRIBUTION = "Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage";

export const CATEGORY_NAMES: Record<Category, string> = {
  timeout: "timeout",
  "element-not-found": "element not found",
  assertion: "assertion",
  network: "network",
  snapshot: "snapshot mismatch",
  auth: "auth",
  crash: "crash or infrastructure",
  hook: "setup or teardown hook",
  "code-error": "code error",
  other: "other",
};

export const LABEL_NAMES: Record<FlakyLabel, string> = {
  retry: "Flaky (retry)",
  "same-commit": "Flaky (same commit)",
  intermittent: "Intermittent",
};

/** Escapes Markdown punctuation in plain text (test names, titles), so report strings cannot format or link. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!|<>~]/g, (c) => `\\${c}`).replace(/\n/g, " ");
}

function longestRun(text: string, ch: string): number {
  let best = 0;
  let cur = 0;
  for (const c of text) {
    cur = c === ch ? cur + 1 : 0;
    if (cur > best) best = cur;
  }
  return best;
}

/** An inline code span that holds any text, backticks included. */
export function codeSpan(text: string): string {
  const t = text.replace(/\n/g, " ");
  const fence = "`".repeat(longestRun(t, "`") + 1);
  const pad = t.startsWith("`") || t.endsWith("`") || t.startsWith(" ") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** A fenced block that holds any text. */
export function codeBlock(text: string, lang = "text"): string {
  const fence = "`".repeat(Math.max(3, longestRun(text, "`") + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function counts(c: Cluster, totalRuns: number): string {
  const parts = [plural(c.failedAttempts, "failed attempt"), plural(c.tests, "test"), `${c.runs} of ${plural(totalRuns, "run")}`, plural(c.files, "file")];
  let s = `${parts.join(" · ")} (${Math.round(c.share * 100)}% of failed attempts)`;
  if (c.retryFlakeAttempts) s += ` · ${plural(c.retryFlakeAttempts, "retry flake")}`;
  return s;
}

export interface MarkdownOptions {
  attribution?: boolean;
  maxGroups?: number;
}

export function exportMarkdown(result: Result, options: MarkdownOptions = {}): string {
  const { attribution = true, maxGroups = 10 } = options;
  const s = result.summary;
  const out: string[] = [];
  out.push("# CI failure triage", "");
  out.push(
    [
      `**Runs:** ${s.runs}`,
      `**Tests:** ${s.tests}`,
      `**Failed tests:** ${s.failed_tests}`,
      `**Failed attempts:** ${s.failed_attempts}`,
      `**Failure groups:** ${s.groups}`,
      `**Flaky:** ${s.flaky_tests}`,
      `**Intermittent:** ${s.intermittent_tests}`,
    ].join(" · "),
    "",
  );
  if (result.headline) out.push(`${result.headline}.`, "");
  if (result.flakyHeadline) out.push(`${result.flakyHeadline}.`, "");

  const runFindings = result.runs.filter((r) => r.runErrors.length);
  if (runFindings.length) {
    out.push("## Runs that reported errors outside tests", "");
    for (const r of runFindings) {
      out.push(`- ${escapeMarkdown(r.label)}${r.didNotStart ? " (did not start)" : ""}`);
      for (const e of r.runErrors) out.push(`  - ${codeSpan(e.firstLine)}`);
    }
    out.push("");
  }

  if (result.clusters.length) {
    out.push("## Failure groups", "");
    for (const c of result.clusters.slice(0, maxGroups)) {
      out.push(`### ${c.rank}. ${escapeMarkdown(c.title)}`, "");
      out.push(`- Pattern: ${codeSpan(c.display)}`);
      out.push(`- Category: ${CATEGORY_NAMES[c.category]} (${ruleLabel(c.rule)})`);
      out.push(`- Why grouped: ${escapeMarkdown(c.reason.text)}`);
      out.push(`- Counts: ${counts(c, result.runs.length)}`);
      if (c.newInLatest) out.push("- New in the latest run");
      else if (c.notInLatest) out.push("- Not in the latest run");
      const ex = c.examples[0];
      if (ex) {
        out.push(`- Example: ${escapeMarkdown(ex.testName)}${ex.file ? ` (${codeSpan(ex.file)})` : ""}`, "");
        out.push(codeBlock(ex.message), "");
      } else out.push("");
    }
    if (result.clusters.length > maxGroups) out.push(`…and ${plural(result.clusters.length - maxGroups, "more group")}.`, "");
  }

  if (result.flaky.length) {
    out.push("## Flaky and intermittent tests", "");
    for (const f of result.flaky) {
      out.push(`- **${escapeMarkdown(f.name)}**${f.file ? ` (${codeSpan(f.file)})` : ""}: ${LABEL_NAMES[f.primary]}, ${escapeMarkdown(f.text)}`);
    }
    out.push("");
  }

  const notices = [...new Set(result.runs.flatMap((r) => r.notices.map((n) => n.message)))];
  if (notices.length) {
    out.push("## Notes", "");
    for (const n of notices) out.push(`- ${escapeMarkdown(n)}`);
    out.push("");
  }
  if (attribution) out.push("---", "", ATTRIBUTION, "");
  return out.join("\n");
}

/** The ingest `tests[]` shape (guide 08 §4.1). */
export interface IngestTest {
  name: string;
  file: string;
  status: Status;
  retries: number;
  duration_ms: number | null;
}

export interface JsonOptions {
  attribution?: boolean;
}

/** Test key → name, built once (a find per key would be keys × tests on a large result). */
function namesByKey(result: Result): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of result.tests) if (!m.has(t.key)) m.set(t.key, t.name);
  return m;
}

export function exportJson(result: Result, options: JsonOptions = {}): string {
  const { attribution = true } = options;
  const names = namesByKey(result);
  const runs = result.runs.map((r) => ({
    id: r.id,
    label: r.label,
    format: r.format,
    order: r.order,
    started_at: r.startedAt !== null ? new Date(r.startedAt).toISOString() : null,
    commit: r.commit,
    passed: r.passed,
    failed: r.failed,
    flaky: r.flaky,
    skipped: r.skipped,
    duration_ms: r.durationMs,
    did_not_start: r.didNotStart,
    notices: r.notices.map((n) => n.message),
    run_errors: r.runErrors.map((e) => ({ message: e.message, template: e.template, category: e.category, file: e.file, line: e.line })),
    tests: result.tests
      .filter((t) => t.runId === r.id)
      .map((t): IngestTest => ({ name: t.name, file: t.file, status: t.status, retries: t.retries, duration_ms: t.durationMs })),
  }));
  const body = {
    tool: "TestStaff CI Failure Triage",
    engine_version: result.engineVersion,
    summary: result.summary,
    headline: result.headline,
    flaky_headline: result.flakyHeadline,
    runs,
    clusters: result.clusters.map((c) => ({
      id: c.id,
      rank: c.rank,
      title: c.title,
      template: c.template,
      display: c.display,
      error_type: c.errorType,
      category: c.category,
      rule: c.rule,
      reason: c.reason.text,
      failed_attempts: c.failedAttempts,
      tests: c.tests,
      runs: c.runs,
      files: c.files,
      share: Math.round(c.share * 1000) / 1000,
      retry_flake_attempts: c.retryFlakeAttempts,
      new_in_latest: c.newInLatest,
      not_in_latest: c.notInLatest,
      first_run: c.firstRunId,
      last_run: c.lastRunId,
      per_run: c.perRun,
      member_templates: c.memberTemplates,
      examples: c.examples,
      test_names: c.testKeys.map((k) => names.get(k) ?? k),
    })),
    flaky: result.flaky.map((f) => ({
      name: f.name,
      file: f.file,
      labels: f.labels,
      hint: f.hint,
      flaky_runs: f.flakyRuns,
      failed_runs: f.failedRuns,
      ran_runs: f.ranRuns,
      rate: Math.round(f.rate * 1000) / 1000,
      small_sample: f.smallSample,
      commit: f.commit,
      text: f.text,
      strip: f.strip,
    })),
    by_file: result.byFile,
    issues: result.issues,
    ...(attribution ? { attribution: ATTRIBUTION } : {}),
  };
  return JSON.stringify(body, null, 2);
}

export interface PromptOptions {
  /** Test names are left out unless the visitor ticks "include test names". */
  includeTestNames?: boolean;
  maxGroups?: number;
}

/**
 * A prompt for the assistant the visitor's company already approved: templates (masks applied) and counts only, no
 * raw values, files or paths; test names only when asked. The page shows this exact text before it is copied.
 */
export function exportPrompt(result: Result, options: PromptOptions = {}): string {
  const { includeTestNames = false, maxGroups = 15 } = options;
  const names = namesByKey(result);
  const s = result.summary;
  const out: string[] = [];
  out.push(
    "You are helping triage failing CI tests. Below are failure groups produced by a rule-based tool from test reports.",
    "Each pattern is the error message with variable parts masked: <n> number, <str> long or numeric quoted text, <url>, <host>, <ip>, <email>, <uuid>, <hex>, <ts> date or time, <l:c> line and column, <*> words that differ between members; file paths keep only the file name.",
    "For each group, give the most likely cause and the first thing to check. Say when the pattern is not enough to tell. Do not invent details that are not shown.",
    "",
    `Summary: ${s.runs} runs, ${s.tests} tests, ${s.failed_tests} failed tests, ${s.failed_attempts} failed attempts, ${s.groups} groups, ${s.flaky_tests} flaky tests, ${s.intermittent_tests} intermittent tests.`,
    "",
  );
  for (const c of result.clusters.slice(0, maxGroups)) {
    out.push(
      `Group ${c.rank} · ${CATEGORY_NAMES[c.category]} · ${plural(c.failedAttempts, "failed attempt")} in ${plural(c.tests, "test")} across ${plural(c.runs, "run")}${c.retryFlakeAttempts ? ` · ${plural(c.retryFlakeAttempts, "retry flake")}` : ""}${c.newInLatest ? " · new in the latest run" : ""}`,
    );
    if (c.errorType) out.push(`Error type: ${c.errorType}`);
    // The lowercase template, not the display: an unmasked token (an API key the masks missed) goes to the assistant
    // without its working case.
    out.push(`Pattern: ${c.template}`);
    if (includeTestNames) {
      const list = c.testKeys.slice(0, 10).map((k) => names.get(k) ?? "");
      out.push(`Tests: ${list.join("; ")}${c.testKeys.length > 10 ? `; and ${c.testKeys.length - 10} more` : ""}`);
    }
    out.push("");
  }
  if (result.clusters.length > maxGroups) out.push(`(${plural(result.clusters.length - maxGroups, "more group")} not listed.)`, "");
  if (result.flaky.length) {
    const byLabel = (l: FlakyLabel) => result.flaky.filter((f) => f.primary === l).length;
    out.push(
      `Flaky tests: ${byLabel("retry")} passed only on a retry, ${byLabel("same-commit")} failed and passed on the same commit, ${byLabel("intermittent")} intermittent across runs (commit unknown).`,
    );
    if (includeTestNames) for (const f of result.flaky.slice(0, 20)) out.push(`- ${f.name}: ${LABEL_NAMES[f.primary]}, ${f.text}`);
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}
