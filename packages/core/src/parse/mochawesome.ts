import { LIMITS } from "../limits";
import type { Status } from "../model";
import type { RawAttempt } from "../normalize";
import { asArray, asNumber, asRecord, asString, capStack, cleanText, makeRelativizer, parseTime, toPosix } from "../util";
import { ParseError, type ParsedReport, type ParsedTest } from "./types";

/**
 * Mochawesome JSON (guide 11 §6.2, verified with 8.1.1): `results[]` are root suites (title "", `file`) whose
 * `suites[]` hold tests and nested suites. Only the final attempt is kept, so retry flakes are invisible.
 * `mochawesome-merge` concatenates `results[]` and does not sum every count: tests are counted, `stats` is not.
 */

interface Found {
  file: string;
  titles: string[];
  test: Record<string, unknown>;
}

export function parseMochawesome(json: Record<string, unknown>): ParsedReport {
  const found: Found[] = [];
  const paths: string[] = [];

  const walk = (suite: Record<string, unknown>, titles: string[], file: string, depth: number) => {
    if (depth > 64) return;
    const f = asString(suite["file"]) || file;
    const lists = [asArray(suite["beforeHooks"]), asArray(suite["tests"]), asArray(suite["afterHooks"])];
    for (const list of lists) {
      for (const t of list) {
        const test = asRecord(t);
        if (!test) continue;
        // Hooks are listed whether they ran or not; only a failed hook is a finding.
        const isHook = list !== lists[1];
        if (isHook && asString(test["state"]) !== "failed") continue;
        found.push({ file: f, titles, test });
        paths.push(f);
        if (found.length > LIMITS.maxTestsPerRun) throw new ParseError("too-many-tests");
      }
    }
    for (const s of asArray(suite["suites"])) {
      const child = asRecord(s);
      if (child) walk(child, [...titles, asString(child["title"])].filter(Boolean), f, depth + 1);
    }
  };
  for (const r of asArray(json["results"])) {
    const root = asRecord(r);
    if (root) walk(root, asString(root["title"]) ? [asString(root["title"])] : [], "", 0);
  }

  // Mochawesome's `file` is relative to the working directory but starts with a separator ("\test\a.spec.js").
  const relFile = (f: string) => toPosix(f).replace(/^\/(?=[^/])/, "");
  const rel = makeRelativizer(paths.map(relFile));

  const tests: ParsedTest[] = found.map(({ file, titles, test }) => {
    const state = asString(test["state"]);
    const pending = test["pending"] === true || state === "pending" || test["skipped"] === true;
    const failed = state === "failed" || test["fail"] === true;
    const status: Status = failed ? "failed" : pending ? "skipped" : "passed";
    const attempts: RawAttempt[] = [];
    if (failed) {
      const err = asRecord(test["err"]) ?? {};
      const timedOut = test["timedOut"] === true;
      attempts.push({
        index: 0,
        kind: timedOut ? "timedOut" : "failed",
        message: cleanText(err["message"], LIMITS.maxMessageChars),
        stack: capStack(asString(err["estack"])),
        file: null,
        line: null,
      });
    }
    const d = asNumber(test["duration"]);
    return {
      suite: "",
      file: rel(relFile(file)),
      name: [...titles, asString(test["title"])].filter(Boolean).join(" › "),
      status,
      retries: 0,
      durationMs: d !== null && d >= 0 ? Math.round(d) : null,
      attempts,
    };
  });

  const stats = asRecord(json["stats"]);
  const start = parseTime(stats?.["start"]);
  const end = parseTime(stats?.["end"]);
  const notices: ParsedReport["notices"] = ["mochawesome-final-attempt-only"];
  if (!tests.length) notices.push("empty-report");
  return {
    format: "mochawesome-json",
    startedAt: start,
    durationMs: start !== null && end !== null && end >= start ? end - start : null,
    commit: null,
    shard: null,
    tests,
    runErrors: [],
    notices,
  };
}
