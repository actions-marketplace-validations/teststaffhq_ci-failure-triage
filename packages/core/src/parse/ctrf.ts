import { LIMITS } from "../limits";
import type { Status } from "../model";
import type { RawAttempt } from "../normalize";
import { asArray, asNumber, asRecord, asString, capStack, cleanText, commitFrom, makeRelativizer, parseTime } from "../util";
import { ParseError, type ParsedReport, type ParsedTest } from "./types";

/**
 * CTRF JSON (guide 11 §6.2, schema v0.3.0), read leniently: older reporters omit `reportFormat` and `specVersion`,
 * and some write `suite` as a "a > b" string instead of an array. `flaky: true`, or a passed test with failed
 * `retryAttempts`, is Flaky (retry); `pending` and `other` count as skipped.
 */

function suitePath(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(asString).filter(Boolean);
  const s = asString(v);
  return s ? s.split(/\s+>\s+/).filter(Boolean) : [];
}

function attemptFrom(src: Record<string, unknown>, index: number): RawAttempt {
  const status = asString(src["status"]);
  return {
    index,
    kind: status === "timedOut" || asString(src["rawStatus"]) === "timedOut" ? "timedOut" : "failed",
    message: cleanText(src["message"], LIMITS.maxMessageChars),
    stack: capStack(asString(src["trace"])),
    file: null,
    line: asNumber(src["line"]),
  };
}

export function parseCtrf(json: Record<string, unknown>): ParsedReport {
  const results = asRecord(json["results"]);
  if (!results) throw new ParseError("unsupported");
  const list = asArray(results["tests"]);
  if (list.length > LIMITS.maxTestsPerRun) throw new ParseError("too-many-tests");
  const records = list.map(asRecord).filter((t): t is Record<string, unknown> => t !== null);
  const rel = makeRelativizer(records.map((t) => asString(t["filePath"])));

  const tests: ParsedTest[] = records.map((t) => {
    const raw = asString(t["status"]);
    const retryAttempts = asArray(t["retryAttempts"])
      .map(asRecord)
      .filter((a): a is Record<string, unknown> => a !== null)
      .sort((a, b) => (asNumber(a["attempt"]) ?? 0) - (asNumber(b["attempt"]) ?? 0));
    const failedRetries = retryAttempts.filter((a) => asString(a["status"]) === "failed" || asString(a["status"]) === "timedOut");
    let status: Status;
    if (raw === "failed") status = "failed";
    else if (raw === "passed") status = t["flaky"] === true || failedRetries.length > 0 ? "flaky" : "passed";
    else status = "skipped";

    const attempts: RawAttempt[] = failedRetries.map((a, i) => attemptFrom(a, i));
    if (status === "failed") {
      // The final attempt is the test itself; some reporters also list it as the last retry attempt.
      const final = attemptFrom(t, attempts.length);
      const last = attempts[attempts.length - 1];
      if (!last || last.message !== final.message || last.stack !== final.stack) attempts.push(final);
    } else if (status === "flaky" && attempts.length === 0) {
      // flaky: true without retryAttempts: the report says it failed first but keeps no message.
      attempts.push({ ...attemptFrom(t, 0), kind: "failed" });
    }
    const path = suitePath(t["suite"]);
    const d = asNumber(t["duration"]);
    const retries = asNumber(t["retries"]);
    return {
      suite: path.join(" › "),
      file: rel(asString(t["filePath"])),
      name: asString(t["name"]),
      status,
      retries: retries !== null && retries >= 0 ? Math.round(retries) : Math.max(0, attempts.length - (status === "failed" ? 1 : 0)),
      durationMs: d !== null && d >= 0 ? Math.round(d) : null,
      attempts,
    };
  });

  const summary = asRecord(results["summary"]);
  const start = parseTime(summary?.["start"]);
  const stop = parseTime(summary?.["stop"]);
  const env = asRecord(results["environment"]);
  return {
    format: "ctrf-json",
    startedAt: start,
    durationMs: start !== null && stop !== null && stop >= start ? stop - start : null,
    commit: commitFrom(env?.["commit"]) ?? commitFrom(env?.["commitSha"]),
    shard: null,
    tests,
    runErrors: [],
    notices: tests.length ? [] : ["empty-report"],
  };
}
