import { THRESHOLDS } from "./limits";
import { basename, toPosix } from "./util";

/**
 * Stack frame parsers (V8, Java, Python, .NET, Go, Ruby) and the runner-frame filter (guide 11 §6.4 step 5).
 * Lines are already capped at LIMITS.maxLineChars; parsing is by string search, not by backtracking regexes.
 */

export interface Frame {
  fn: string | null;
  file: string;
  line: number | null;
}

/** Path or function fragments of runner, framework and dependency frames. */
export const RUNNER_FRAME_MARKERS = [
  "node_modules/",
  "node:",
  "@playwright/test",
  "playwright-core",
  "cypress_runner",
  "__cypress",
  "jest-circus",
  "jest-jasmine",
  "mocha/lib",
  "vitest/dist",
  "@vitest/runner",
  "org.junit",
  "junit.framework",
  "org.testng",
  "org.apache.maven.surefire",
  "org.gradle",
  // Assertion, mocking and waiting libraries: their frames sit on top of the user's stack and are no helper of theirs.
  "org.hamcrest",
  "org.assertj",
  "org.opentest4j",
  "org.awaitility",
  "org.mockito",
  "org.springframework.test",
  "com.google.common.truth",
  "io.kotest",
  "FluentAssertions",
  "Shouldly",
  "Moq.",
  "/chai/",
  "/expect/build/",
  "java.base",
  "java.lang.reflect",
  "java.util.",
  "jdk.internal",
  "sun.reflect",
  "kotlin.",
  "_pytest",
  "pluggy",
  "site-packages/",
  "dist-packages/",
  "lib/python",
  "unittest/",
  "Microsoft.VisualStudio.TestPlatform",
  "NUnit.Framework",
  "Xunit.",
  "System.Runtime",
  "System.Threading",
  "System.Reflection",
  "/gems/",
  "rspec-core",
  "rspec-expectations",
  "minitest",
  "testing/testing.go",
  "runtime/panic.go",
  "/usr/local/go/src/",
  "/usr/lib/go",
  "<anonymous>:",
] as const;

const TEST_FILE_PATTERNS: RegExp[] = [
  /\.(spec|test)\.[a-z0-9]+$/i,
  /_(spec|test)\.[a-z0-9]+$/i,
  /^test_[^/]*\.py$/i,
  /Tests?\.(java|kt|scala|cs|fs|vb)$/,
  /(IT|Spec)\.(java|kt|scala|groovy)$/,
  /\.cy\.[a-z]+$/i,
  /\.e2e\.[a-z]+$/i,
];

export function isTestFile(file: string): boolean {
  const b = basename(file);
  return TEST_FILE_PATTERNS.some((re) => re.test(b));
}

/** Any marker, as one expression: one scan of the frame instead of one per marker (the perf budget, guide 11 §6.9). */
const RUNNER_FRAME_RE = new RegExp(RUNNER_FRAME_MARKERS.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));

export function isRunnerFrame(frame: Frame): boolean {
  return RUNNER_FRAME_RE.test(`${toPosix(frame.file)} ${frame.fn ?? ""}`);
}

function splitLineSuffix(loc: string): { file: string; line: number | null; parts: number } {
  // "path:12:34", "path:12", "File.java:42", "index 0"
  let rest = loc;
  const nums: number[] = [];
  for (let k = 0; k < 2; k++) {
    const i = rest.lastIndexOf(":");
    if (i <= 0) break;
    const tail = rest.slice(i + 1);
    if (!/^\d{1,7}$/.test(tail)) break;
    nums.unshift(Number(tail));
    rest = rest.slice(0, i);
  }
  return { file: rest, line: nums.length ? nums[0]! : null, parts: nums.length };
}

/** A path ending in an extension; spaces are fine (`C:\Users\John Doe\…`), "index 0" has no extension. */
function looksLikeFile(p: string): boolean {
  return /\.[A-Za-z0-9]{1,6}$/.test(p);
}

/** `at fn (loc)`, `at loc`, `at pkg.Class.method(File.java:42)`, `at Ns.Class.M() in C:\x\File.cs:line 42`. */
function parseAtLine(rest: string): Frame | null {
  const inIdx = rest.lastIndexOf(" in ");
  const lineIdx = rest.lastIndexOf(":line ");
  if (inIdx > 0 && lineIdx > inIdx) {
    const fn = rest.slice(0, inIdx).trim();
    const file = rest.slice(inIdx + 4, lineIdx);
    const line = Number(rest.slice(lineIdx + 6));
    return { fn: stripArgs(fn), file, line: Number.isFinite(line) ? line : null };
  }
  let fn: string | null = null;
  let loc = rest.trim();
  if (loc.endsWith(")")) {
    const open = loc.lastIndexOf("(");
    if (open >= 0) {
      fn = loc.slice(0, open).trim() || null;
      loc = loc.slice(open + 1, -1);
    }
  }
  if (fn && fn.startsWith("async ")) fn = fn.slice(6);
  if (fn && fn.startsWith("new ")) fn = fn.slice(4);
  const { file, line, parts } = splitLineSuffix(toPosix(loc));
  if (!looksLikeFile(file) && !file.startsWith("node:")) {
    // .NET without a file ("at Ns.Class.Method()"), or "at async Promise.all (index 0)"
    return null;
  }
  // A V8 frame without a function always has line and column; Playwright's snippet header ("at helper.ts:2") has
  // only a line and is not a frame.
  if (!fn && parts < 2) return null;
  return { fn, file, line };
}

/** Drops a trailing argument list: `Shop.Cart.Add(Item item)`, Go's `pkg.(*Cart).Item(...)`. */
function stripArgs(fn: string): string {
  const t = fn.trim();
  if (!t.endsWith(")")) return t;
  const i = t.lastIndexOf("(");
  return i > 0 ? t.slice(0, i) : t;
}

/** Parses the frames of a stack in any of the supported languages, in order (innermost first where it applies). */
export function parseFrames(stack: string): Frame[] {
  const frames: Frame[] = [];
  const lines = stack.split("\n");
  let pythonTraceback = false;
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]!;
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("at ")) {
      const f = parseAtLine(line.slice(3));
      if (f) frames.push(f);
      continue;
    }
    if (line.startsWith('File "')) {
      // Python: File "/x/test_cart.py", line 12, in test_total
      const close = line.indexOf('"', 6);
      if (close > 6) {
        const file = line.slice(6, close);
        const m = /^, line (\d+)(?:, in (.+))?$/.exec(line.slice(close + 1));
        pythonTraceback = true;
        frames.push({ fn: m?.[2] ?? null, file, line: m ? Number(m[1]) : null });
      }
      continue;
    }
    // pytest short form: "tests/test_cart.py:12: AssertionError" / "tests/test_cart.py:12: in test_total"
    const py = /^(\S+\.py):(\d+):(?: in (\S+)| |$)/.exec(line);
    if (py) {
      // pytest also lists the outermost call first.
      pythonTraceback = true;
      const prev = frames[frames.length - 1];
      if (prev && prev.file === py[1] && prev.line === Number(py[2])) continue;
      frames.push({ fn: py[3] ?? null, file: py[1]!, line: Number(py[2]) });
      continue;
    }
    // Ruby: /x/spec/cart_spec.rb:12:in `block (2 levels) in <top (required)>'
    const rbAt = line.indexOf(".rb:");
    if (rbAt > 0) {
      const head = line.replace(/^# /, "");
      const m = /^(\S+?\.rb):(\d+)(?::in [`'](.*)')?/.exec(head);
      if (m) {
        frames.push({ fn: m[3] ?? null, file: m[1]!, line: Number(m[2]) });
        continue;
      }
    }
    // Go: "\t/x/cart_test.go:42 +0x1d" after a "pkg.Func(...)" line, or t.Errorf output "cart_test.go:42: msg".
    const goAt = line.indexOf(".go:");
    if (goAt > 0) {
      const m = /^(\S+?\.go):(\d+)/.exec(line);
      if (m) {
        const prev = idx > 0 ? lines[idx - 1]!.trim() : "";
        const fn = raw.startsWith("\t") && prev && !prev.includes(".go:") ? stripArgs(prev) : null;
        frames.push({ fn, file: m[1]!, line: Number(m[2]) });
        continue;
      }
    }
  }
  // A Python traceback lists the outermost call first; flip it so every language is innermost first.
  if (pythonTraceback) frames.reverse();
  return frames;
}

function shortFn(fn: string | null): string {
  if (!fn) return "<anonymous>";
  // Java/.NET/Kotlin: keep Class.method; V8 "Context.<anonymous>" stays.
  const parts = fn.split(".");
  return parts.length > 2 ? parts.slice(-2).join(".") : fn;
}

export function frameLabel(f: Frame): string {
  return `${shortFn(f.fn)}@${basename(f.file)}`;
}

export interface FrameSummary {
  frames: string[];
  helperFrame: string | null;
}

/** Top own frames (runner and dependency frames dropped) and the helper frame (the top own frame outside a test file). */
export function summarizeFrames(stack: string): FrameSummary {
  const own = parseFrames(stack).filter((f) => !isRunnerFrame(f));
  const frames: string[] = [];
  for (const f of own) {
    const label = frameLabel(f);
    if (frames[frames.length - 1] !== label) frames.push(label);
    if (frames.length >= THRESHOLDS.ownFrames) break;
  }
  const helper = own.find((f) => !isTestFile(f.file));
  return { frames, helperFrame: helper ? frameLabel(helper) : null };
}
