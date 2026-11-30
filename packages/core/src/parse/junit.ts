import { LIMITS } from "../limits";
import type { AttemptKind, Status } from "../model";
import type { RawAttempt } from "../normalize";
import { child, type XmlElement } from "../xml";
import { asNumber, capStack, cleanText, commitFrom, makeRelativizer, parseTime } from "../util";
import { ParseError, type ParsedReport, type ParsedTest } from "./types";

/**
 * JUnit XML (guide 11 §6.2): nested suites; `failure` and `error` both mean failed. Covers Playwright's JUnit (one
 * body with every attempt, split on the `Retry #n` divider; flakes invisible), Surefire reruns (`flaky*` = passed on
 * a rerun, `rerun*` = later failed runs), and runners that write one testcase per attempt (merged in runs.ts).
 */

export const JUNIT_SKIP_TEXT = new Set(["system-out", "system-err", "properties"]);

const JS_FILE = /\.[cm]?[jt]sx?$/;

interface Leaf {
  suite: XmlElement;
  cases: XmlElement[];
}

function collectSuites(el: XmlElement, out: Leaf[], depth: number) {
  if (depth > 64) return;
  const cases = el.children.filter((c) => c.name === "testcase");
  if (el.name === "testsuite" && cases.length) out.push({ suite: el, cases });
  for (const c of el.children) if (c.name === "testsuite" || c.name === "testsuites") collectSuites(c, out, depth + 1);
}

function isPlaywrightDivider(line: string): boolean {
  const t = line.trim();
  return t.startsWith("Retry #") && t.endsWith("─");
}

function isPlaywrightHeader(line: string): boolean {
  const t = line.trim();
  return t.endsWith("─") && t.includes(" › ");
}

/** Splits a Playwright failure body into one text per attempt (header line dropped). */
export function splitPlaywrightBody(body: string): string[] {
  const lines = body.split("\n");
  const segments: string[][] = [[]];
  let headerSeen = false;
  for (const line of lines) {
    if (!headerSeen && isPlaywrightHeader(line)) {
      headerSeen = true;
      continue;
    }
    if (isPlaywrightDivider(line)) {
      segments.push([]);
      continue;
    }
    segments[segments.length - 1]!.push(line);
  }
  return segments.map((s) => s.join("\n").trim()).filter((s, i) => s.length > 0 || i === 0);
}

function commitFromProperties(el: XmlElement): string | null {
  const props = child(el, "properties");
  if (!props) return null;
  for (const p of props.children) {
    if (p.name !== "property") continue;
    const name = (p.attrs.get("name") ?? "").toLowerCase();
    if (/^(git[._-]?)?(commit|sha|revision)([._-]?(id|hash|sha))?$/.test(name)) {
      const c = commitFrom(p.attrs.get("value") ?? p.text);
      if (c) return c;
    }
  }
  return null;
}

function elementAttempt(el: XmlElement, index: number, kind: AttemptKind, playwrightText?: string): RawAttempt {
  const typeAttr = el.attrs.get("type") ?? null;
  const msgAttr = cleanText(el.attrs.get("message") ?? "", LIMITS.maxMessageChars);
  const stackChild = child(el, "stackTrace");
  const bodyRaw = playwrightText ?? (stackChild ? stackChild.text : el.text);
  const body = cleanText(bodyRaw, LIMITS.maxMessageChars * 2);
  let message = playwrightText !== undefined ? body : msgAttr || body;
  // pytest: the body's "E   " lines are the error as pytest printed it; the message attribute of a setup error wraps
  // the whole error in quotes ("failed on setup with \"…\""), which the <str> mask would swallow.
  if (playwrightText === undefined) {
    const eLines = body
      .split("\n")
      .filter((l) => /^E\s{2,}\S/.test(l))
      .map((l) => l.replace(/^E\s+/, ""));
    if (eLines.length) {
      const phase = /^(?:failed on|error at) (setup|teardown)\b/i.exec(msgAttr);
      if (phase) eLines[0] = `failed on ${phase[1]!.toLowerCase()}: ${eLines[0]}`;
      message = eLines.join("\n");
    }
  }
  let k = kind;
  if (playwrightText !== undefined && /^\s*Test timeout of \d+ms exceeded/.test(body)) k = "timedOut";
  return {
    index,
    kind: k,
    message: cleanText(message, LIMITS.maxMessageChars),
    stack: capStack(body),
    typeAttr,
    file: null,
    line: null,
  };
}

export function parseJunit(root: XmlElement): ParsedReport {
  if (root.name !== "testsuites" && root.name !== "testsuite") throw new ParseError("unsupported");
  const leaves: Leaf[] = [];
  collectSuites(root, leaves, 0);

  const allCases = leaves.reduce((n, l) => n + l.cases.length, 0);
  if (allCases > LIMITS.maxTestsPerRun) throw new ParseError("too-many-tests");

  // Playwright's JUnit: root `<testsuites id="" name="">`, one suite per file with the project in `hostname`, and
  // every testcase's classname is that file.
  const playwright =
    (root.name === "testsuites" && root.attrs.get("id") === "" && root.attrs.get("name") === "") ||
    (leaves.length > 0 &&
      leaves.every((l) => l.suite.attrs.has("hostname") && l.cases.every((c) => c.attrs.get("classname") === l.suite.attrs.get("name"))) &&
      leaves.some((l) => JS_FILE.test(l.suite.attrs.get("name") ?? "")));

  const paths: string[] = [];
  for (const l of leaves) for (const c of l.cases) paths.push(c.attrs.get("file") ?? c.attrs.get("classname") ?? "");
  const rel = makeRelativizer(paths);

  const tests: ParsedTest[] = [];
  let startedAt: number | null = parseTime(root.attrs.get("timestamp"));
  let commit: string | null = commitFromProperties(root);
  let suiteSeconds = 0;
  let haveSuiteSeconds = false;

  for (const { suite, cases } of leaves) {
    const ts = parseTime(suite.attrs.get("timestamp"));
    if (ts !== null && (startedAt === null || ts < startedAt)) startedAt = ts;
    commit ??= commitFromProperties(suite);
    const st = asNumber(suite.attrs.get("time"));
    if (st !== null) {
      suiteSeconds += st;
      haveSuiteSeconds = true;
    }
    const suiteName = suite.attrs.get("name") ?? "";
    const project = suite.attrs.get("hostname") ?? "";
    for (const tc of cases) {
      const rawName = tc.attrs.get("name") ?? "";
      const classname = tc.attrs.get("classname") ?? "";
      let name: string;
      let file: string;
      let suiteKey: string;
      if (playwright) {
        name = project ? `[${project}] ${rawName}` : rawName;
        file = rel(classname);
        suiteKey = "";
      } else {
        const own = classname && classname !== rawName && !rawName.startsWith(classname);
        name = own ? `${classname} › ${rawName}` : rawName;
        // jest-junit writes the full test name as the classname too: then the suite (its file or describe) is the
        // best "file" there is. Java, pytest and others put the class or module there.
        // mocha-junit-reporter (Cypress) puts the spec path on the testsuite, not the testcase.
        const fileAttr = tc.attrs.get("file") || suite.attrs.get("file") || "";
        file = rel(fileAttr || (own ? classname : suiteName || classname));
        suiteKey = suiteName;
      }

      const primary = tc.children.find((c) => c.name === "failure" || c.name === "error");
      const reruns = tc.children.filter((c) => c.name === "rerunFailure" || c.name === "rerunError");
      const flakes = tc.children.filter((c) => c.name === "flakyFailure" || c.name === "flakyError");
      const skipped = tc.children.some((c) => c.name === "skipped");

      const attempts: RawAttempt[] = [];
      let status: Status = "passed";
      if (primary) {
        status = "failed";
        const kind: AttemptKind = primary.name === "error" ? "error" : "failed";
        if (playwright) {
          const segments = splitPlaywrightBody(primary.text);
          segments.forEach((seg, i) => attempts.push(elementAttempt(primary, i, kind, seg)));
        } else {
          attempts.push(elementAttempt(primary, 0, kind));
        }
        for (const r of reruns) attempts.push(elementAttempt(r, attempts.length, r.name === "rerunError" ? "error" : "failed"));
      } else if (flakes.length) {
        status = "flaky";
        flakes.forEach((f, i) => attempts.push(elementAttempt(f, i, f.name === "flakyError" ? "error" : "failed")));
      } else if (skipped) {
        status = "skipped";
      }
      const time = asNumber(tc.attrs.get("time"));
      tests.push({
        suite: suiteKey,
        file,
        name,
        status,
        retries: status === "failed" ? attempts.length - 1 : status === "flaky" ? attempts.length : 0,
        durationMs: time !== null && time >= 0 ? Math.round(time * 1000) : null,
        attempts,
      });
    }
  }

  const rootTime = asNumber(root.attrs.get("time"));
  const notices: ParsedReport["notices"] = [];
  if (playwright && tests.length) notices.push("playwright-junit-flakes-hidden");
  if (!tests.length) notices.push("empty-report");

  return {
    format: "junit-xml",
    startedAt,
    durationMs: rootTime !== null ? Math.round(rootTime * 1000) : haveSuiteSeconds ? Math.round(suiteSeconds * 1000) : null,
    commit,
    shard: null,
    tests,
    runErrors: [],
    notices,
  };
}
