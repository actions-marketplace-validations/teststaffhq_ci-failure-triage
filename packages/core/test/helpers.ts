import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { InputFile, Result } from "../src/index";

export const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

export function fixture(rel: string, lastModified?: number): InputFile {
  return { name: rel.split("/").pop()!, lastModified: lastModified ?? null, data: new Uint8Array(readFileSync(FIXTURES + rel)) };
}

/** Golden scenarios: one analysis per entry, over these fixture files. */
export const SCENARIOS: Record<string, string[]> = {
  "playwright-shards": ["playwright/report-shard1.json", "playwright/report-shard2.json"],
  "playwright-broken": ["playwright/report-broken.json"],
  "playwright-mixed": ["playwright/report-mixed.json"],
  "playwright-ci-color-and-nocolor": ["playwright/report-ci.json", "playwright/report-ci-nocolor.json"],
  "playwright-three-runs": ["playwright/report-shard1.json", "playwright/report-shard2.json", "playwright/report-ci.json"],
  "playwright-junit-shards": ["playwright/junit-shard1.xml", "playwright/junit-shard2.xml"],
  "playwright-junit-broken": ["playwright/junit-broken.xml"],
  "mochawesome-single": ["mochawesome/run1.json"],
  "mochawesome-two-runs": ["mochawesome/run1.json", "mochawesome/run2.json"],
  "mochawesome-merged": ["mochawesome/merged.json"],
  "junit-surefire-reruns": ["junit/surefire-reruns.xml"],
  "junit-jest": ["junit/jest-junit.xml"],
  "junit-pytest": ["junit/pytest.xml"],
  "junit-duplicate-testcases": ["junit/duplicate-testcases.xml"],
  "ctrf-v0.3": ["ctrf/ctrf-v0.3.json"],
  "ctrf-legacy": ["ctrf/ctrf-legacy.json"],
};

export interface SynthTest {
  name: string;
  status: "passed" | "failed" | "skipped";
  message?: string;
  trace?: string;
  flaky?: boolean;
  file?: string;
}

/** A synthetic CTRF report (the most compact format to write tests in). */
export function ctrf(name: string, tests: SynthTest[], opts: { start?: number; commit?: string } = {}): InputFile {
  const body = {
    reportFormat: "CTRF",
    specVersion: "0.0.0",
    results: {
      tool: { name: "synthetic" },
      summary: { tests: tests.length, passed: 0, failed: 0, skipped: 0, pending: 0, other: 0, start: opts.start ?? 0, stop: opts.start ?? 0 },
      tests: tests.map((t) => ({
        name: t.name,
        status: t.status,
        duration: 10,
        filePath: t.file ?? "tests/x.spec.ts",
        ...(t.message ? { message: t.message } : {}),
        ...(t.trace ? { trace: t.trace } : {}),
        ...(t.flaky ? { flaky: true, retries: 1, retryAttempts: [{ attempt: 1, status: "failed", message: t.message ?? "Error: flaked" }] } : {}),
      })),
      ...(opts.commit ? { environment: { commit: opts.commit } } : {}),
    },
  };
  return { name, data: JSON.stringify(body) };
}

export const DAY = 24 * 3600 * 1000;
export const T0 = Date.UTC(2026, 10, 1);

/** A readable projection of a result for golden files: what a reviewer checks, without bulky raw text. */
export function view(r: Result) {
  const testName = (key: string) => r.tests.find((t) => t.key === key)?.name ?? key;
  const runLabel = (id: string) => r.runs.find((x) => x.id === id)?.label ?? id;
  return {
    summary: r.summary,
    headline: r.headline,
    flakyHeadline: r.flakyHeadline,
    tierBSkipped: r.tierBSkipped,
    issues: r.issues.map((i) => `${i.file}: ${i.code}`),
    runs: r.runs.map((x) => ({
      id: x.id,
      label: x.label,
      format: x.format,
      order: x.order,
      orderSource: x.orderSource,
      startedAt: x.startedAt !== null ? new Date(x.startedAt).toISOString() : null,
      commit: x.commit,
      shard: x.shard,
      shards: x.shards,
      counts: { tests: x.tests, passed: x.passed, failed: x.failed, flaky: x.flaky, skipped: x.skipped },
      didNotStart: x.didNotStart,
      runErrors: x.runErrors.map((e) => ({ firstLine: e.firstLine, template: e.template, category: e.category, file: e.file })),
      notices: x.notices.map((n) => n.code),
    })),
    tests: r.tests.map((t) => ({
      run: runLabel(t.runId),
      name: t.name,
      file: t.file,
      suite: t.suite,
      status: t.status,
      retries: t.retries,
      attempts: t.attempts.map((a) => `${a.kind} · ${a.errorType ?? "-"} · ${a.category}/${a.rule} · ${a.template} · [${a.frames.join(", ")}]${a.helperFrame ? ` helper=${a.helperFrame}` : ""}`),
    })),
    clusters: r.clusters.map((c) => ({
      id: c.id,
      rank: c.rank,
      title: c.title,
      template: c.template,
      errorType: c.errorType,
      category: `${c.category}/${c.rule}`,
      reason: c.reason,
      counts: { failedAttempts: c.failedAttempts, tests: c.tests, runs: c.runs, files: c.files, share: Math.round(c.share * 1000) / 1000, retryFlakeAttempts: c.retryFlakeAttempts },
      firstRun: runLabel(c.firstRunId),
      lastRun: runLabel(c.lastRunId),
      perRun: c.perRun.map((p) => `${p.attempts}/${p.tests}`).join(" "),
      newInLatest: c.newInLatest,
      notInLatest: c.notInLatest,
      tests: c.testKeys.map(testName),
      examples: c.examples.map((e) => `${e.testName} :: ${e.message.split("\n")[0]}`),
    })),
    flaky: r.flaky.map((f) => ({
      name: f.name,
      labels: f.labels,
      hint: f.hint,
      rate: Math.round(f.rate * 1000) / 1000,
      runs: `${f.flakyRuns} flaky / ${f.failedRuns} failed / ${f.ranRuns} ran`,
      strip: f.strip.map((s) => s.status).join(" "),
      text: f.text,
    })),
    byFile: r.byFile,
  };
}
