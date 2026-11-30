import { describe, expect, it } from "vitest";

import { LIMITS } from "../src/limits";
import {
  categorize,
  CATEGORY_RULES,
  displayTemplate,
  errorTypeOf,
  evidenceLines,
  isGeneric,
  leadingLines,
  MASKS,
  meaningfulTokens,
  normalizeAttempt,
  template,
} from "../src/normalize";
import { stripAnsi } from "../src/util";

const tpl = (s: string) => template([s]);

describe("masks (one case each)", () => {
  const cases: [string, string, string][] = [
    ["uuid", "order 3f2b9c1e-8a4d-4e6f-9b2a-1c3d5e7f9a0b missing", "order <uuid> missing"],
    ["hex", "object at 0x7f3a2c1b9d90 and commit 9b1f0c2e4d6a", "object at <hex> and commit <hex>"],
    ["ts", "at 2026-11-30T10:47:16.388Z and 10:47:16", "at <ts> and <ts>"],
    ["n", "took 500ms, 12.5s, 300px, 85% of 3 tries", "took <n>, <n>, <n>, <n> of <n> tries"],
    ["url", "GET https://api.example.com/v1/users?id=7 failed", "get <url> failed"],
    ["host", "getaddrinfo ENOTFOUND staging.internal.example.com", "getaddrinfo enotfound <host>"],
    ["path posix", "ENOENT: open '/home/jane/work/app/fixtures/data.json'", "enoent: open 'data.json'"],
    ["path windows", "at C:\\Users\\jane\\app\\tests\\a.spec.ts:6:62 boom", "at a.spec.ts<l:c> boom"],
    ["path home", "cannot read ~/projects/app/.env", "cannot read .env"],
    ["route stays", "GET /api/users/42 returned 500", "get /api/users/<n> returned <n>"],
    ["email", "no account for jane.doe+test@example.co.uk", "no account for <email>"],
    ["ip", "connect ECONNREFUSED 10.0.4.17:8443 and [::1]:3000", "connect econnrefused <ip> and <ip>"],
    ["port", "connect ECONNREFUSED localhost:3000", "connect econnrefused localhost:<port>"],
    ["l:c", "at helper.ts:2:22", "at helper.ts<l:c>"],
    ["str long", 'Expected "a very long quoted string that is clearly over forty characters" here', "expected <str> here"],
    ["str digits", "Received: 'order-12345'", "received: <str>"],
    ["str short stays", "locator('#missing') not visible", "locator('#missing') not visible"],
    ["apostrophe", "can't find the 'name' field", "can't find the 'name' field"],
  ];
  for (const [label, input, expected] of cases) {
    it(label, () => expect(tpl(input)).toBe(expected));
  }

  it("collapses whitespace, lowercases and caps the template", () => {
    expect(tpl("  Error:\t\tTOO   many  ")).toBe("error: too many");
    expect(tpl("word ".repeat(200)).length).toBe(LIMITS.maxTemplateChars);
  });

  it("every mask is listed with a label (for the method section)", () => {
    expect(MASKS.map((m) => m.id)).toEqual(["url", "email", "uuid", "ts", "path", "ip", "host", "hex", "lc", "str", "n"]);
    for (const m of MASKS) expect(m.label.length).toBeGreaterThan(3);
  });

  it("each mask runs on a 2,000-character adversarial line in linear time", () => {
    const attacks = [
      "a".repeat(LIMITS.maxLineChars),
      "1".repeat(LIMITS.maxLineChars),
      "a.".repeat(LIMITS.maxLineChars / 2),
      "/a".repeat(LIMITS.maxLineChars / 2),
      "'a".repeat(LIMITS.maxLineChars / 2),
      '"'.repeat(LIMITS.maxLineChars),
      "a@".repeat(LIMITS.maxLineChars / 2),
      "0-".repeat(LIMITS.maxLineChars / 2),
      "1.1.".repeat(LIMITS.maxLineChars / 4),
      ":1".repeat(LIMITS.maxLineChars / 2),
      "C:\\".repeat(LIMITS.maxLineChars / 3),
      "ab-".repeat(LIMITS.maxLineChars / 3),
    ];
    for (const m of MASKS) {
      for (const attack of attacks) {
        const start = performance.now();
        for (let i = 0; i < 5; i++) m.apply(attack);
        const ms = (performance.now() - start) / 5;
        expect(ms, `${m.id} on ${attack.slice(0, 8)}…`).toBeLessThan(50);
      }
    }
  });
});

describe("clean", () => {
  it("strips ANSI CSI, OSC and lone escapes", () => {
    expect(stripAnsi("\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m)")).toBe("expect(received)");
    expect(stripAnsi("a\u001b]8;;https://x\u0007link\u001b]8;;\u0007b")).toBe("alinkb");
    expect(stripAnsi("a\r\nb\u0000c")).toBe("a\nbc");
  });

  it("keeps the leading meaningful lines (Playwright: up to the code frame or call log)", () => {
    const msg =
      "Error: expect(locator).toBeVisible() failed\n\nLocator: locator('#missing')\nExpected: visible\nTimeout: 500ms\nError: element(s) not found\n\nCall log:\n  - waiting";
    expect(leadingLines(msg)).toEqual([
      "Error: expect(locator).toBeVisible() failed",
      "Locator: locator('#missing')",
      "Expected: visible",
      "Timeout: 500ms",
      "Error: element(s) not found",
    ]);
    expect(leadingLines("TypeError: x\n    at foo (a.js:1:2)")).toEqual(["TypeError: x"]);
    expect(leadingLines("Error: y\n\n  4 | test()\n> 5 | boom")).toEqual(["Error: y"]);
  });
});

describe("error type", () => {
  const cases: [string, string, string | null, string | null][] = [
    ["TypeError: Cannot read properties", "", null, "TypeError"],
    ["AssertionError [ERR_ASSERTION]: Expected values", "", null, "AssertionError"],
    ["Error: expect(received).toBe(expected)", "", null, "Error"],
    ["org.opentest4j.AssertionFailedError: expected: <3> but was: <2>", "", null, "org.opentest4j.AssertionFailedError"],
    ["System.NullReferenceException : Object reference not set", "", null, "System.NullReferenceException"],
    ["RSpec::Expectations::ExpectationNotMetError: expected 3", "", null, "RSpec::Expectations::ExpectationNotMetError"],
    ["assert 2 == 3", "def test():\nE   assert 2 == 3\n\ntests/test_cart.py:12: AssertionError", null, "AssertionError"],
    ["expected: <90.00> but was: <100.00>", "org.opentest4j.AssertionFailedError: expected", "x", "org.opentest4j.AssertionFailedError"],
    ["Failed", "", "java.lang.IllegalStateException", "java.lang.IllegalStateException"],
    ["it broke", "", "has spaces", null],
  ];
  for (const [message, stack, type, expected] of cases) {
    it(`${message.slice(0, 30)} → ${expected}`, () => expect(errorTypeOf(message, stack, type)).toBe(expected));
  }
});

describe("category rules (one case each, in order)", () => {
  const cases: [string, string | null, "failed" | "timedOut", string, string][] = [
    ["Error: boom", null, "failed", '"before each" hook for "pays"', "hook"],
    ["failed on setup: ConnectionError", null, "failed", "test_x", "hook"],
    ["Error: Screenshot comparison failed: 120 pixels (ratio 0.01) are different", null, "failed", "t", "snapshot"],
    ["Error: element(s) not found", null, "failed", "t", "element"],
    ["NoSuchElementException: no such element: Unable to locate element", "org.openqa.selenium.NoSuchElementException", "failed", "t", "element"],
    ["Error: 401 Unauthorized", null, "failed", "t", "auth"],
    ["Error: connect ECONNREFUSED <ip>", null, "failed", "t", "network"],
    ["Error: page.goto: net::ERR_NAME_NOT_RESOLVED", null, "failed", "t", "network"],
    ["Error: browserType.launch: Executable doesn't exist", null, "failed", "t", "crash"],
    ["FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory", null, "failed", "t", "crash"],
    ["Test timeout of 30000ms exceeded.", null, "failed", "t", "timeout"],
    ["anything", null, "timedOut", "t", "timeout"],
    ["Error: expect(locator).toHaveText(expected) failed\nTimeout: 5000ms", null, "failed", "t", "assertion"],
    ["expected: <3> but was: <2>", "org.opentest4j.AssertionFailedError", "failed", "t", "assertion"],
    // Owner, 2026-11-30: code errors are their own category ("Code error"), across languages.
    ["TypeError: Cannot read properties of undefined", "TypeError", "failed", "t", "code"],
    ["java.lang.NullPointerException", "java.lang.NullPointerException", "failed", "t", "code"],
    ["AttributeError: 'NoneType' object has no attribute 'id'", "AttributeError", "failed", "t", "code"],
    ["Error: renderRow is not a function", null, "failed", "t", "code"],
    ["Something unexpected happened", null, "failed", "t", "other"],
    ["SyntaxError: Unexpected token < in JSON at position 0", "SyntaxError", "failed", "t", "other"],
    ["Error: Environment variable API_URL is not defined", null, "failed", "t", "other"],
    // Review fixes: a test merely named after setup is not a hook; JUnit annotations are; EACCES is not auth.
    ["expected: <3> but was: <2>", null, "failed", "user completes signup in setup wizard", "assertion"],
    ["Exception in @BeforeEach method", null, "failed", "t", "hook"],
    ["Error: EACCES: permission denied, mkdir '/tmp/shots'", null, "failed", "t", "crash"],
    ["Error: permission denied for this account", null, "failed", "t", "auth"],
  ];
  for (const [message, type, kind, name, rule] of cases) {
    it(`${rule}: ${message.slice(0, 40)}`, () => expect(categorize(message, type, kind, name).rule).toBe(rule));
  }
  it("every rule has an id, a category and a label", () => {
    for (const r of CATEGORY_RULES) expect(r.id && r.category && r.label).toBeTruthy();
    expect(new Set(CATEGORY_RULES.map((r) => r.id)).size).toBe(CATEGORY_RULES.length);
  });
});

describe("generic guard", () => {
  it("counts words that are not masks or punctuation", () => {
    expect(meaningfulTokens("connection refused: <host>/<ip>")).toEqual(["connection", "refused:"]);
    expect(isGeneric("typeerror: fetch failed")).toBe(true);
    expect(isGeneric("expected: <<n>> but was: <<n>>")).toBe(true);
    expect(isGeneric("error: expect(received).tobe(expected) // object.is equality")).toBe(false);
  });
});

describe("display pattern and evidence (engine follow-ups, 2026-11-30)", () => {
  it("the display keeps the original case; lowercased it is the template", () => {
    const lines = ["Error: locator.click: Timeout 15000ms exceeded."];
    expect(displayTemplate(lines)).toBe("Error: locator.click: Timeout <n> exceeded.");
    expect(displayTemplate(lines).toLowerCase()).toBe(template(lines));
  });

  it("evidence keeps the call log and the first own frame, not the runner's", () => {
    const message =
      "Error: locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Export' })\n";
    const stack = `${message}\n    at /work/app/node_modules/@playwright/test/lib/x.js:1:1\n    at openBillingExport (/work/app/e2e/pages/billing-page.ts:42:18)\n    at /work/app/e2e/billing/export.spec.ts:17:5`;
    expect(evidenceLines(message, stack).split("\n")).toEqual([
      "Error: locator.click: Timeout 15000ms exceeded.",
      "Call log:",
      "  - waiting for getByRole('button', { name: 'Export' })",
      "    at openBillingExport (/work/app/e2e/pages/billing-page.ts:42:18)",
    ]);
  });

  it("evidence skips what follows the stack, and finds own frames in non-V8 stacks", () => {
    const java = "java.lang.IllegalStateException: boom\n\tat org.junit.Assert.fail(Assert.java:89)\n\tat com.acme.CartTest.adds(CartTest.java:42)";
    expect(evidenceLines(java, java).split("\n")).toEqual(["java.lang.IllegalStateException: boom", "\tat com.acme.CartTest.adds(CartTest.java:42)"]);
    const caused = "Error: outer\n    at /work/app/node_modules/lib/x.js:1:1\nCaused by: inner\n... 23 more";
    expect(evidenceLines(caused, "")).toBe("Error: outer");
  });

  it("evidence stops at the cap and adds no frame when the message already has an own one", () => {
    const many = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    expect(evidenceLines(many, "").split("\n")).toHaveLength(LIMITS.maxEvidenceLines);
    const withFrame = "TypeError: x is undefined\n    at parseUser (/work/app/tests/helper.ts:2:22)";
    expect(evidenceLines(withFrame, withFrame).split("\n")).toEqual(["TypeError: x is undefined", "    at parseUser (/work/app/tests/helper.ts:2:22)"]);
  });
});

describe("normalizeAttempt", () => {
  it("fills template, category, frames and helper frame", () => {
    const a = normalizeAttempt(
      {
        index: 0,
        kind: "failed",
        message: "TypeError: Cannot read properties of undefined (reading 'name')",
        stack:
          "TypeError: Cannot read properties of undefined (reading 'name')\n    at parseUser (/work/app/tests/helper.ts:2:22)\n    at /work/app/tests/b.spec.ts:7:47\n    at /work/app/node_modules/@playwright/test/lib/x.js:1:1",
        file: "helper.ts",
        line: 2,
      },
      "[chromium] TypeError from helper",
    );
    expect(a.template).toBe("typeerror: cannot read properties of undefined (reading 'name')");
    expect(a.display).toBe("TypeError: Cannot read properties of undefined (reading 'name')");
    expect(a.category).toBe("code-error");
    expect(a.errorType).toBe("TypeError");
    expect(a.frames).toEqual(["parseUser@helper.ts", "<anonymous>@b.spec.ts"]);
    expect(a.helperFrame).toBe("parseUser@helper.ts");
  });

  it("an empty message gets the engine's own words", () => {
    const a = normalizeAttempt({ index: 0, kind: "failed", message: "", stack: "", file: null, line: null }, "t");
    expect(a.firstLine).toBe("No error message in the report");
    expect(a.template).toBe("no error message");
  });
});
