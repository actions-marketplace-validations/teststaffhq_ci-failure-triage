import { isRunnerFrame, parseFrames, summarizeFrames } from "./frames";
import { LIMITS, THRESHOLDS } from "./limits";
import type { Attempt, Category } from "./model";
import { basename, capLines } from "./util";

/**
 * Normalization of one failed attempt (guide 11 §6.4): clean → template (masks) → error type → category → frames.
 * Every regular expression here is linear in practice: no nested quantifiers, and every input line is capped at
 * LIMITS.maxLineChars before a regex sees it (a test runs each mask on an adversarial 2,000-character line).
 */

// ── 1. Clean: the leading meaningful lines ──────────────────────────────────────────────────────────────────────

/** Lines that end the meaningful part of a message: stack frames, code frames, call logs, Playwright context. */
function endsMeaningful(line: string): boolean {
  const t = line.trimStart();
  return (
    t.startsWith("at ") ||
    /^>?\s*\d+\s*\|/.test(t) ||
    /^\|\s/.test(t) ||
    t.startsWith("Call log:") ||
    t.startsWith("Error Context:") ||
    t.startsWith("Traceback (most recent call last)") ||
    t.startsWith("Stack trace:") ||
    t.startsWith("Stacktrace:") ||
    /^File "/.test(t)
  );
}

/** The leading meaningful lines of a message (Playwright: the error line, locator, expected/received, timeout). */
export function leadingLines(message: string, max: number = LIMITS.maxTemplateLines): string[] {
  const out: string[] = [];
  for (const raw of capLines(message).split("\n")) {
    if (endsMeaningful(raw)) break;
    const line = raw.trim();
    if (!line) continue;
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

// ── 2. Template: masks ──────────────────────────────────────────────────────────────────────────────────────────

const HOST_SUFFIXES = "com|net|org|io|dev|app|cloud|internal|local|localdomain|lan|corp|intra|svc|cluster";

export interface Mask {
  id: string;
  label: string;
  apply: (s: string) => string;
}

function pathToBasename(token: string): string {
  // Keep a :line:col suffix for the <l:c> mask.
  const m = /(:\d+){1,2}$/.exec(token);
  const suffix = m ? m[0] : "";
  const body = suffix ? token.slice(0, -suffix.length) : token;
  const b = basename(body.replace(/[\\/]+$/, ""));
  return (b || "<path>") + suffix;
}

const FILE_LIKE = /[\\/][^\\/]{0,200}\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d{1,7}){0,2}$/;
const ROOT_LIKE =
  /^(?:[A-Za-z]:[\\/]|\\\\|~\/|\/(?:home|Users|root|tmp|var|private|opt|mnt|usr|etc|srv|Volumes|workspace|builds|runner|github|work)\/)/;

/**
 * Runs `f` only when `s` can match: each guard is a literal (or a digit) that every match of the mask contains, so a
 * string without it is returned unchanged either way. It saves a regex scan per mask and attempt (guide 11 §6.15).
 */
function when(guard: (s: string) => boolean, f: (s: string) => string): (s: string) => string {
  return (s) => (guard(s) ? f(s) : s);
}
const has =
  (...lits: string[]) =>
  (s: string) =>
    lits.some((l) => s.includes(l));
const HAS_DIGIT = /\d/;
const hasDigit = (s: string) => HAS_DIGIT.test(s);
const HOST = new RegExp(`\\b[a-z0-9][a-z0-9-]{0,62}(?:\\.[a-z0-9-]{1,63}){0,6}\\.(?:${HOST_SUFFIXES})(?![\\w-]|\\.[a-z0-9])(?::\\d{1,5})?`, "gi");

/** The masks, in the order they run. Exported for the method section and for the per-mask tests. */
export const MASKS: Mask[] = [
  {
    id: "url",
    label: "URLs",
    apply: when(has("://"), (s) =>
      s
        .replace(/\bfile:\/\/\/?[^\s"'`<>()]+/gi, (t) => pathToBasename(t.replace(/^file:\/\/\/?/i, "/")))
        .replace(/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'`<>()]+/gi, "<url>"),
    ),
  },
  {
    id: "email",
    label: "emails",
    apply: when(has("@"), (s) => s.replace(/\b[\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}\b/gi, "<email>")),
  },
  {
    id: "uuid",
    label: "UUIDs",
    apply: when(has("-"), (s) => s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")),
  },
  {
    id: "ts",
    label: "dates and times",
    apply: when(has("-", ":"), (s) =>
      s
        .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, "<ts>")
        .replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d{1,9})?\b/g, "<ts>"),
    ),
  },
  {
    id: "path",
    label: "absolute paths (file name kept)",
    apply: when(has("/", "\\"), (s) =>
      s.replace(/(^|[\s("'`=,[{])((?:[A-Za-z]:[\\/]|\\\\|~\/|\/)[\w.@+-][^\s"'`()<>[\]{},;|]*)/g, (_m, pre: string, p: string) => {
        // A file path (its last segment has an extension) or anything under a home, system or drive root loses its
        // directories; other slash paths (API routes such as /api/users/42) stay, their numbers masked later.
        if (FILE_LIKE.test(p) || ROOT_LIKE.test(p)) return pre + pathToBasename(p);
        return pre + p;
      }),
    ),
  },
  {
    id: "ip",
    label: "IP addresses and ports",
    apply: when(has(".", "[", ":"), (s) =>
      s
        .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, "<ip>")
        .replace(/\[[0-9a-f:]{2,39}\](?::\d{1,5})?/gi, "<ip>")
        .replace(/\blocalhost:\d{1,5}\b/gi, "localhost:<port>"),
    ),
  },
  {
    id: "host",
    label: "host names",
    apply: when(has("."), (s) => s.replace(HOST, "<host>")),
  },
  {
    id: "hex",
    label: "hex ids and memory addresses",
    apply: when(hasDigit, (s) => s.replace(/\b0x[0-9a-f]{1,32}\b/gi, "<hex>").replace(/\b(?=[a-f]{0,63}\d)[0-9a-f]{8,64}\b/gi, "<hex>")),
  },
  { id: "lc", label: ":line:col suffixes", apply: when(has(":"), (s) => s.replace(/:\d{1,7}:\d{1,7}\b/g, "<l:c>")) },
  {
    id: "str",
    label: `quoted text over ${THRESHOLDS.longQuotedChars} characters or with 3+ digits`,
    apply: when(has('"', "'", "`"), (s) =>
      s.replace(/"[^"\n]{0,2000}"|(?<![\w])'[^'\n]{0,2000}'(?![\w])|`[^`\n]{0,2000}`/g, (q) =>
        q.length - 2 > THRESHOLDS.longQuotedChars || /\d{3}/.test(q) ? "<str>" : q,
      ),
    ),
  },
  {
    id: "n",
    label: "numbers (with ms, s, px, %)",
    apply: when(hasDigit, (s) => s.replace(/(?<![\w.])-?\d{1,20}(?:\.\d{1,20})?(?:(?:ms|s|px|kb|mb|gb|b)\b|%|(?![\w]))/gi, "<n>")),
  },
];

/** Masked, whitespace-collapsed message with its original case (≤ LIMITS.maxTemplateChars): what people read. */
export function displayTemplate(lines: string[]): string {
  let s = lines.join(" ");
  if (s.length > LIMITS.maxLineChars) s = s.slice(0, LIMITS.maxLineChars);
  for (const m of MASKS) s = m.apply(s);
  s = s.replace(/\s+/g, " ").trim();
  return s.length > LIMITS.maxTemplateChars ? s.slice(0, LIMITS.maxTemplateChars) : s;
}

/** Masked, lowercased, whitespace-collapsed message (≤ LIMITS.maxTemplateChars): what grouping compares. */
export function template(lines: string[]): string {
  return displayTemplate(lines).toLowerCase();
}

/**
 * The frame a single stack line holds (V8, Java, Python, .NET, Go, Ruby: frames.ts), or null. Every frame format names
 * a line number (":12", "line 12"), so a line without one is not parsed at all (the perf budget, guide 11 §6.9).
 */
function frameOf(line: string): ReturnType<typeof parseFrames>[number] | null {
  if (!/:\d|\bline \d/.test(line)) return null;
  const frames = parseFrames(line);
  return frames.length === 1 ? frames[0]! : null;
}

/** A stack line that is one of the user's own frames (not the runner, a library or Node). */
function isOwnFrameLine(line: string): boolean {
  const frame = frameOf(line);
  return frame !== null && !isRunnerFrame(frame);
}

/**
 * The lines an example shows (T2 G1: the call log and where it failed): the message's first non-empty lines, call log
 * and Playwright context included, up to LIMITS.maxEvidenceLines; then, when none of them is an own stack frame, the
 * first own frame of the stack. Each line is capped at LIMITS.maxLineChars.
 */
export function evidenceLines(message: string, stack: string): string {
  // Reports repeat one failure many times (a 10,000-test report holds a few distinct messages): computed once each.
  const key = `${message}\u0000${stack}`;
  const cached = evidenceCache.get(key);
  if (cached !== undefined) return cached;
  const text = computeEvidence(message, stack);
  if (evidenceCache.size >= EVIDENCE_CACHE_MAX) evidenceCache.clear();
  evidenceCache.set(key, text);
  return text;
}

const EVIDENCE_CACHE_MAX = 2_000;
const evidenceCache = new Map<string, string>();

function computeEvidence(message: string, stack: string): string {
  const out: string[] = [];
  let hasFrame = false;
  let inStack = false;
  for (const raw of capLines(message).split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const frame = frameOf(line);
    if (frame) {
      // Stack frames inside the message: keep the first own one, then stop.
      inStack = true;
      if (!isRunnerFrame(frame)) {
        out.push(line);
        hasFrame = true;
        break;
      }
      continue;
    }
    // Once the stack has started, the rest ("Caused by: …", "... 23 more") is not the message.
    if (inStack) continue;
    out.push(line);
    if (out.length >= LIMITS.maxEvidenceLines) break;
  }
  if (!hasFrame) {
    const own = capLines(stack)
      .split("\n")
      .find((l) => l.trim() !== "" && isOwnFrameLine(l));
    if (own) out.push(own.trimEnd());
  }
  return out.join("\n");
}

const MASK_TOKEN = /<(?:uuid|hex|ts|n|url|host|email|ip|port|l:c|str|path|\*)>/g;

/** Words of a template that are not masks or bare punctuation. */
export function meaningfulTokens(tpl: string): string[] {
  return tpl.split(" ").filter((t) => /[a-z0-9]/i.test(t.replace(MASK_TOKEN, "")));
}

export function isGeneric(tpl: string): boolean {
  return meaningfulTokens(tpl).length < THRESHOLDS.genericMinTokens;
}

// ── 3. Error type ───────────────────────────────────────────────────────────────────────────────────────────────

const TYPE_AT_START = /^\s*(?:Uncaught\s+|E\s+)?([A-Za-z_$][\w$.:]{0,150}?(?:Error|Exception|Failure|Fault|Panic)|Error|panic)(?:\s*\[[\w-]{1,40}\])?\s*:/;
const PY_E_LINE = /^E\s+([A-Za-z_][\w.]{0,150}?(?:Error|Exception|Failure))\b/;
const PY_LAST_LINE = /:\d+: ([A-Za-z_][\w.]{0,150}?(?:Error|Exception|Failure))$/;
const TYPE_ATTR = /^[A-Za-z_$][\w$.:]{0,150}$/;

export function errorTypeOf(message: string, stack: string, typeAttr?: string | null): string | null {
  const first = message.split("\n", 1)[0] ?? "";
  const m = TYPE_AT_START.exec(first);
  if (m) return m[1]!;
  for (const line of stack.split("\n")) {
    const t = line.trim();
    const e = PY_E_LINE.exec(t) ?? PY_LAST_LINE.exec(t);
    if (e) return e[1]!;
  }
  const s = stack.split("\n", 1)[0] ?? "";
  const sm = TYPE_AT_START.exec(s);
  if (sm) return sm[1]!;
  const attr = typeAttr?.trim();
  if (attr && TYPE_ATTR.test(attr)) return attr;
  return null;
}

// ── 4. Category ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface CategoryRule {
  id: string;
  category: Category;
  /** What the method section and the evidence panel say about the rule. */
  label: string;
  test: (c: { text: string; errorType: string; kind: Attempt["kind"]; testName: string }) => boolean;
}

const HOOK_TITLE = /"?(before|after) (all|each)"? hook/;

/** Evaluated in this order; the first match wins. The UI shows the rule's label. */
export const CATEGORY_RULES: CategoryRule[] = [
  {
    id: "hook",
    category: "hook",
    label: "the failure happened in a setup or teardown hook",
    // The test name counts only in Mocha's hook-title form ('"before each" hook for "x"'); a test merely named after
    // a setup wizard is not a hook.
    test: ({ text, testName }) =>
      HOOK_TITLE.test(testName.toLowerCase()) ||
      HOOK_TITLE.test(text) ||
      /\b(beforeall|afterall|beforeeach|aftereach|setupclass|teardownclass)\b|(?<![\w@])@(before|after)(class|each|all)?\b|\b(failed on|error at) (setup|teardown)\b|\bin (global )?(setup|teardown)\b|fixture .{0,80} (raised|failed)/.test(
        text,
      ),
  },
  {
    id: "snapshot",
    category: "snapshot",
    label: "a screenshot or snapshot did not match",
    test: ({ text }) =>
      /screenshot comparison failed|tohavescreenshot|tomatchsnapshot|tomatchinlinesnapshot|tomatchariasnapshot|snapshot .{0,40}(mismatch|does not match|doesn't match|failed)|\bpixels? \(ratio|images? (are )?different|obsolete snapshot/.test(
        text,
      ),
  },
  {
    id: "element",
    category: "element-not-found",
    label: "an element was not found on the page",
    test: ({ text, errorType }) =>
      /element\(s\) not found|no such element|nosuchelement|unable to (find|locate) (an )?element|locator resolved to 0 elements|expected to find (an )?element|never found it|element (is )?not (found|attached|visible)|waiting for (locator|selector)|cannot find element|could not find element/.test(
        text,
      ) || /nosuchelement|elementnotfound/i.test(errorType),
  },
  {
    id: "auth",
    category: "auth",
    label: "authentication or authorization failed",
    test: ({ text }) =>
      /\b(401|403)\b .{0,20}(unauthori[sz]ed|forbidden)|\bunauthori[sz]ed\b|\bforbidden\b|invalid (credentials|token|api key)|authentication (failed|required)|access denied|login failed|(jwt|token|session) (has )?expired|(?<!(eacces|eperm): )permission denied(?!, (open|mkdir|scandir|unlink|rename|access|stat))/.test(
        text,
      ),
  },
  {
    id: "network",
    category: "network",
    label: "a network request or connection failed",
    test: ({ text, errorType }) =>
      /econnrefused|econnreset|enotfound|etimedout|eai_again|ehostunreach|socket hang up|net::err_|network ?error|fetch failed|failed to fetch|connection (refused|reset|closed|aborted)|getaddrinfo|\bssl\b|\btls\b|certificate|\bdns\b|status (code )?(502|503|504)\b|(502|503|504) (bad gateway|service unavailable|gateway time-?out)|bad gateway|service unavailable|gateway time-?out|connectionerror|httperror|request failed with status/.test(
        text,
      ) || /connect|socket|network|http/i.test(errorType),
  },
  {
    id: "crash",
    category: "crash",
    label: "the browser, process or machine crashed or ran out of resources",
    test: ({ text, errorType }) =>
      /out of memory|heap out of memory|segmentation fault|sigsegv|sigkill|sigabrt|oomkilled|page crashed|browser (has been )?(closed|disconnected)|target (page, context or browser )?(has been )?closed|worker (process )?(exited|crashed|terminated)|enospc|no space left|eacces|eperm|disk full|cannot find module|module not found|executable doesn't exist|browsertype\.launch|core dumped|maximum call stack|stack overflow|test was interrupted|process exited unexpectedly/.test(
        text,
      ) || /outofmemory|stackoverflow/i.test(errorType),
  },
  {
    id: "timeout",
    category: "timeout",
    label: "a time limit was exceeded",
    test: ({ text, kind, errorType }) =>
      // "Timeout: 5000ms" is a parameter line of every Playwright expect message, not a timeout: the colon excludes it.
      kind === "timedOut" || /\btimed? ?out\b(?!:)|\btimeout\b(?!:)|deadline exceeded|took too long/.test(text) || /timeout/i.test(errorType),
  },
  {
    id: "assertion",
    category: "assertion",
    label: "an assertion failed (expected and received values differ)",
    test: ({ text, errorType }) =>
      /assert|expectation|comparison/i.test(errorType) ||
      /\bexpect\(|\bexpected\b|\bassert|\bto(be|equal|have|contain|match|throw)\w*\(|\bshould\b|\bbut (was|got|found)\b/.test(text),
  },
  {
    // Owner, 2026-11-30: "Code error" (these were "other"). Last before "other": an assertion or a timeout that
    // mentions a type wins.
    id: "code",
    category: "code-error",
    label: "the code threw an error of its own (a type error, a null reference, a missing attribute or name)",
    test: ({ text, errorType }) =>
      // A JSON parse error is usually a server answering HTML, and an undefined environment variable is setup: "other".
      !/\bjson\b|environment variable|env var/.test(text) &&
      (CODE_ERROR_TYPES.test(errorType.split(/[.:]/).pop() ?? "") ||
        /cannot read propert(y|ies) of (undefined|null)|is not a function|is not defined\b|is not iterable|cannot set propert(y|ies) of|object reference not set to an instance|nonetype' object|has no attribute|undefined method .{1,80} for nil/.test(text)),
  },
];

/** Error types that mean the code under test (or the test's own code) threw, across the languages the reports carry. */
const CODE_ERROR_TYPES =
  /^(TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|NullPointerException|ClassCastException|IllegalArgumentException|IllegalStateException|IndexOutOfBoundsException|ArrayIndexOutOfBoundsException|StringIndexOutOfBoundsException|ArithmeticException|NumberFormatException|UnsupportedOperationException|ConcurrentModificationException|AttributeError|NameError|KeyError|IndexError|ValueError|ZeroDivisionError|UnboundLocalError|RecursionError|NoMethodError|ArgumentError|NullReferenceException|InvalidOperationException|InvalidCastException|KeyNotFoundException|ArgumentNullException|ArgumentException|ArgumentOutOfRangeException|FormatException|NotImplementedException|NotImplementedError)$/;

export const OTHER_RULE = { id: "other", category: "other" as Category, label: "no rule matched" };

export function categorize(
  message: string,
  errorType: string | null,
  kind: Attempt["kind"],
  testName: string,
): { category: Category; rule: string } {
  const ctx = { text: message.toLowerCase(), errorType: errorType ?? "", kind, testName };
  for (const r of CATEGORY_RULES) if (r.test(ctx)) return { category: r.category, rule: r.id };
  return { category: OTHER_RULE.category, rule: OTHER_RULE.id };
}

export function ruleLabel(id: string): string {
  return CATEGORY_RULES.find((r) => r.id === id)?.label ?? OTHER_RULE.label;
}

// ── All steps ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The raw parts a parser gives; normalization fills the rest. */
export interface RawAttempt {
  index: number;
  kind: Attempt["kind"];
  message: string;
  stack: string;
  typeAttr?: string | null;
  file: string | null;
  line: number | null;
}

export function normalizeAttempt(raw: RawAttempt, testName: string): Attempt {
  const lines = leadingLines(raw.message);
  // A message with no meaningful line (e.g. it starts with a code frame): fall back to the stack's first lines.
  const useLines = lines.length ? lines : leadingLines(raw.stack);
  const message = useLines.join("\n");
  const errorType = errorTypeOf(raw.message || raw.stack, raw.stack, raw.typeAttr);
  const firstLine = useLines[0] ?? (raw.kind === "timedOut" ? "Test timed out" : "No error message in the report");
  const display = displayTemplate(useLines) || (raw.kind === "timedOut" ? "Test timed out" : "No error message");
  // Lowercasing can lengthen a string (U+0130 'İ' becomes two code units): cut again.
  const tpl = display.toLowerCase().slice(0, LIMITS.maxTemplateChars);
  // Categories read the meaningful lines only: stacks and code frames hold numbers and words (a `timers:503` frame,
  // a `test('… timeout')` source line) that would trip the rules.
  const { category, rule } = categorize(message || firstLine, errorType, raw.kind, testName);
  const fr = summarizeFrames(raw.stack || raw.message);
  return {
    index: raw.index,
    kind: raw.kind,
    message: message || firstLine,
    stack: raw.stack,
    errorType,
    file: raw.file,
    line: raw.line,
    firstLine,
    template: tpl,
    display,
    evidence: evidenceLines(raw.message || raw.stack, raw.stack) || message || firstLine,
    category,
    rule,
    frames: fr.frames,
    helperFrame: fr.helperFrame,
    clusterId: null,
  };
}
