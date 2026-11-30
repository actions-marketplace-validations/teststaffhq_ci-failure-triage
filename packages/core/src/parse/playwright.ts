import { LIMITS } from "../limits";
import type { AttemptKind, Status } from "../model";
import type { RawAttempt } from "../normalize";
import { asArray, asNumber, asRecord, asString, capStack, cleanText, commitFrom, makeRelativizer, parseTime } from "../util";
import { ParseError, type ParsedReport, type ParsedTest } from "./types";

/**
 * Playwright's JSON reporter (guide 11 §6.2, verified with 1.65.0): suites (file → describe…) → specs → tests (one
 * per project) → results (one per attempt). ANSI codes are in messages even with FORCE_COLOR=0: cleanText strips
 * them. Attachments, stdout and stderr are never read.
 */

const COMMIT_KEYS = ["commit", "commitSha", "commit_sha", "gitCommit", "git.commit", "git.commit.hash", "sha", "revision", "ci"];

function commitOf(metadata: Record<string, unknown> | null): string | null {
  if (!metadata) return null;
  for (const k of COMMIT_KEYS) {
    const v = metadata[k];
    const c = commitFrom(v) ?? commitFrom(asRecord(v)?.["commitHash"]) ?? commitFrom(asRecord(asRecord(v)?.["commit"])?.["hash"]);
    if (c) return c;
  }
  return null;
}

const FAILED_STATUSES = new Set(["failed", "timedOut", "interrupted"]);

function attemptKind(status: string): AttemptKind {
  return status === "timedOut" ? "timedOut" : status === "interrupted" ? "interrupted" : "failed";
}

export function parsePlaywright(json: Record<string, unknown>): ParsedReport {
  const config = asRecord(json["config"]);
  const stats = asRecord(json["stats"]);
  const rootDir = asString(config?.["rootDir"]) || null;

  // Collect paths first so absolute ones can be made relative to rootDir (or their shared directory).
  const rawTests: { suite: string; file: string; name: string; test: Record<string, unknown> }[] = [];
  const paths: string[] = [];

  const walk = (suite: Record<string, unknown>, titles: string[], depth: number) => {
    if (depth > 64) return;
    for (const specRaw of asArray(suite["specs"])) {
      const spec = asRecord(specRaw);
      if (!spec) continue;
      const file = asString(spec["file"]) || asString(suite["file"]);
      paths.push(file);
      for (const testRaw of asArray(spec["tests"])) {
        const test = asRecord(testRaw);
        if (!test) continue;
        const project = asString(test["projectName"]);
        const path = [...titles, asString(spec["title"])].filter(Boolean).join(" › ");
        rawTests.push({ suite: "", file, name: project ? `[${project}] ${path}` : path, test });
        if (rawTests.length > LIMITS.maxTestsPerRun) throw new ParseError("too-many-tests");
      }
    }
    for (const childRaw of asArray(suite["suites"])) {
      const child = asRecord(childRaw);
      if (child) walk(child, [...titles, asString(child["title"])], depth + 1);
    }
  };
  // The top-level suites are files; their titles are not part of the test name.
  for (const s of asArray(json["suites"])) {
    const suite = asRecord(s);
    if (suite) walk(suite, [], 0);
  }

  const errorFiles: string[] = [];
  for (const r of rawTests) {
    for (const res of asArray(r.test["results"])) {
      const loc = asRecord(asRecord(asRecord(res)?.["error"])?.["location"]) ?? asRecord(asRecord(res)?.["errorLocation"]);
      if (loc) errorFiles.push(asString(loc["file"]));
    }
  }
  const rel = makeRelativizer([...paths, ...errorFiles], rootDir);

  const tests: ParsedTest[] = rawTests.map(({ suite, file, name, test }) => {
    const testStatus = asString(test["status"]);
    const expected = asString(test["expectedStatus"]) || "passed";
    const results = asArray(test["results"]).map(asRecord).filter((r): r is Record<string, unknown> => r !== null);
    const status: Status =
      testStatus === "flaky" ? "flaky" : testStatus === "unexpected" ? "failed" : testStatus === "skipped" ? "skipped" : "passed";
    const attempts: RawAttempt[] = [];
    if (status === "failed" || status === "flaky") {
      for (let i = 0; i < results.length; i++) {
        const res = results[i]!;
        const st = asString(res["status"]);
        if (st === expected || st === "skipped") continue;
        if (!FAILED_STATUSES.has(st) && st !== "passed") continue;
        attempts.push(attemptFrom(res, asNumber(res["retry"]) ?? i, st, rel));
      }
    }
    let duration = 0;
    let haveDuration = false;
    for (const res of results) {
      const d = asNumber(res["duration"]);
      if (d !== null && d >= 0) {
        duration += d;
        haveDuration = true;
      }
    }
    return {
      suite,
      file: rel(file),
      name,
      status,
      retries: status === "skipped" ? 0 : Math.max(0, results.length - 1),
      durationMs: haveDuration ? Math.round(duration) : null,
      attempts,
    };
  });

  const runErrors: RawAttempt[] = asArray(json["errors"]).map((e, i) => {
    const err = asRecord(e) ?? {};
    const loc = asRecord(err["location"]);
    return {
      index: i,
      kind: "error",
      message: cleanText(err["message"], LIMITS.maxMessageChars),
      stack: capStack(asString(err["stack"])),
      file: loc ? rel(asString(loc["file"])) || null : null,
      line: loc ? asNumber(loc["line"]) : null,
    };
  });

  const shardRaw = asRecord(config?.["shard"]);
  const current = asNumber(shardRaw?.["current"]);
  const total = asNumber(shardRaw?.["total"]);
  const notices: ParsedReport["notices"] = [];
  if (tests.length === 0 && runErrors.length > 0) notices.push("did-not-start");
  else if (tests.length === 0) notices.push("empty-report");

  return {
    format: "playwright-json",
    startedAt: parseTime(stats?.["startTime"]),
    durationMs: asNumber(stats?.["duration"]) !== null ? Math.round(asNumber(stats?.["duration"])!) : null,
    commit: commitOf(asRecord(config?.["metadata"])),
    shard: current !== null && total !== null && total > 1 && current >= 1 && current <= total ? { current, total } : null,
    tests,
    runErrors,
    notices,
  };
}

function attemptFrom(res: Record<string, unknown>, index: number, status: string, rel: (p: string) => string): RawAttempt {
  const error = asRecord(res["error"]) ?? asRecord(asArray(res["errors"])[0]);
  const loc = asRecord(error?.["location"]) ?? asRecord(res["errorLocation"]);
  let message = cleanText(error?.["message"], LIMITS.maxMessageChars);
  if (!message && status === "passed") message = "Expected to fail, but passed";
  if (!message && status === "timedOut") message = "Test timed out";
  return {
    index,
    kind: attemptKind(status),
    message,
    stack: capStack(asString(error?.["stack"])),
    file: loc ? rel(asString(loc["file"])) || null : null,
    line: loc ? asNumber(loc["line"]) : null,
  };
}
