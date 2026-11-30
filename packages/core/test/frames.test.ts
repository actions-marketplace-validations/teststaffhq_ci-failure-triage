import { describe, expect, it } from "vitest";

import { isRunnerFrame, isTestFile, parseFrames, summarizeFrames } from "../src/frames";

describe("frame parsers (one per language)", () => {
  it("V8 (Node, Playwright, Jest, Mocha)", () => {
    const f = parseFrames(
      "TypeError: x\n    at parseUser (/work/app/tests/helper.ts:2:22)\n    at /work/app/tests/b.spec.ts:7:47\n    at async Promise.all (index 0)\n    at Context.<anonymous> (test\\a.spec.js:5:56)\n    at new Cart (file:///C:/work/app/src/cart.ts:3:9)",
    );
    expect(f.map((x) => [x.fn, x.file, x.line])).toEqual([
      ["parseUser", "/work/app/tests/helper.ts", 2],
      [null, "/work/app/tests/b.spec.ts", 7],
      ["Context.<anonymous>", "test/a.spec.js", 5],
      ["Cart", "C:/work/app/src/cart.ts", 3],
    ]);
  });

  it("keeps frames whose path has spaces", () => {
    const f = parseFrames("TypeError: x\n    at parseUser (C:\\Users\\John Doe\\app\\tests\\helper.ts:2:22)\n    at /Users/jo/My Project/a.spec.ts:7:47");
    expect(f.map((x) => x.file)).toEqual(["C:/Users/John Doe/app/tests/helper.ts", "/Users/jo/My Project/a.spec.ts"]);
  });

  it("skips Playwright's snippet header, which only has a line", () => {
    expect(parseFrames("TypeError: x\n\n   at helper.ts:2\n\n    at parseUser (C:\\work\\helper.ts:2:22)")).toHaveLength(1);
  });

  it("Java", () => {
    const f = parseFrames(
      "java.lang.AssertionError: boom\n\tat org.junit.Assert.fail(Assert.java:89)\n\tat com.example.shop.CartTest.adds(CartTest.java:42)\nCaused by: x\n\t... 23 more",
    );
    expect(f.map((x) => [x.fn, x.file, x.line])).toEqual([
      ["org.junit.Assert.fail", "Assert.java", 89],
      ["com.example.shop.CartTest.adds", "CartTest.java", 42],
    ]);
  });

  it("Python traceback and pytest short form (innermost first)", () => {
    const tb = parseFrames(
      'Traceback (most recent call last):\n  File "/work/app/tests/test_cart.py", line 12, in test_total\n    assert total() == 3\n  File "/work/app/src/cart.py", line 4, in total\n    return 1 / 0\nZeroDivisionError: division by zero',
    );
    expect(tb.map((x) => [x.fn, x.file, x.line])).toEqual([
      ["total", "/work/app/src/cart.py", 4],
      ["test_total", "/work/app/tests/test_cart.py", 12],
    ]);
    const short = parseFrames("tests/conftest.py:14:\n_ _ _\nsrc/shop/api.py:41: in connect\n    x\nE   Err\n\nsrc/shop/api.py:41: ConnectionError");
    expect(short.map((x) => [x.fn, x.file])).toEqual([
      ["connect", "src/shop/api.py"],
      [null, "tests/conftest.py"],
    ]);
  });

  it(".NET", () => {
    const f = parseFrames(
      "System.NullReferenceException : Object reference not set\n   at Shop.Cart.Add(Item item) in C:\\work\\app\\src\\Cart.cs:line 42\n   at Shop.Tests.CartTests.Adds() in /work/app/tests/CartTests.cs:line 17\n   at System.RuntimeMethodHandle.InvokeMethod(Object target)",
    );
    expect(f.map((x) => [x.fn, x.line])).toEqual([
      ["Shop.Cart.Add", 42],
      ["Shop.Tests.CartTests.Adds", 17],
    ]);
  });

  it("Go (panic trace and t.Errorf output)", () => {
    const f = parseFrames(
      "panic: runtime error: index out of range [3] with length 3\n\ngoroutine 7 [running]:\nshop/cart.(*Cart).Item(...)\n\t/work/app/cart/cart.go:42 +0x1d\nshop/cart.TestItem(0xc000102340)\n\t/work/app/cart/cart_test.go:17 +0x45\ntesting.tRunner(0xc000102340, 0x10f7a38)\n\t/usr/local/go/src/testing/testing.go:1689 +0xfb",
    );
    expect(f.map((x) => [x.fn, x.file, x.line])).toEqual([
      ["shop/cart.(*Cart).Item", "/work/app/cart/cart.go", 42],
      ["shop/cart.TestItem", "/work/app/cart/cart_test.go", 17],
      ["testing.tRunner", "/usr/local/go/src/testing/testing.go", 1689],
    ]);
    expect(parseFrames("    cart_test.go:42: expected 3, got 2")[0]).toMatchObject({ file: "cart_test.go", line: 42 });
  });

  it("Ruby", () => {
    const f = parseFrames(
      "expected 3\n# /work/app/spec/cart_spec.rb:12:in `block (2 levels) in <top (required)>'\n# /usr/lib/ruby/gems/3.3.0/gems/rspec-core-3.13.0/lib/rspec/core/example.rb:263:in `instance_exec'",
    );
    expect(f.map((x) => [x.file, x.line])).toEqual([
      ["/work/app/spec/cart_spec.rb", 12],
      ["/usr/lib/ruby/gems/3.3.0/gems/rspec-core-3.13.0/lib/rspec/core/example.rb", 263],
    ]);
  });
});

describe("runner frames and the helper frame", () => {
  it("drops runner and dependency frames", () => {
    expect(isRunnerFrame({ fn: null, file: "/work/app/node_modules/@playwright/test/lib/x.js", line: 1 })).toBe(true);
    expect(isRunnerFrame({ fn: "processTicksAndRejections", file: "node:internal/process/task_queues", line: 95 })).toBe(true);
    expect(isRunnerFrame({ fn: "org.junit.Assert.fail", file: "Assert.java", line: 89 })).toBe(true);
    expect(isRunnerFrame({ fn: "runtest", file: "/usr/lib/python3/site-packages/_pytest/runner.py", line: 1 })).toBe(true);
    expect(isRunnerFrame({ fn: "fetchJson", file: "/work/app/src/lib/http.ts", line: 22 })).toBe(false);
    // Assertion libraries are not the user's helpers (else every hamcrest failure would merge into one group).
    expect(isRunnerFrame({ fn: "org.hamcrest.MatcherAssert.assertThat", file: "MatcherAssert.java", line: 20 })).toBe(true);
    expect(isRunnerFrame({ fn: "FluentAssertions.Execution.XUnit2TestFramework.Throw", file: "x.cs", line: 1 })).toBe(true);
  });

  it("recognizes test files across languages", () => {
    for (const f of ["a.spec.ts", "cart.test.js", "cart_test.go", "test_cart.py", "cart_test.py", "CartTest.java", "CartTests.cs", "login.cy.ts", "cart_spec.rb"]) {
      expect(isTestFile(f), f).toBe(true);
    }
    for (const f of ["helper.ts", "http.ts", "Cart.java", "conftest.py"]) expect(isTestFile(f), f).toBe(false);
  });

  it("keeps the top 3 own frames as function@basename and finds the helper frame", () => {
    const s = summarizeFrames(
      "Error\n    at a (/w/node_modules/x/index.js:1:1)\n    at fetchJson (/w/src/lib/http.ts:22:11)\n    at load (/w/src/api.ts:9:3)\n    at Object.<anonymous> (/w/src/api.test.ts:31:5)\n    at more (/w/src/more.ts:1:1)",
    );
    expect(s.frames).toEqual(["fetchJson@http.ts", "load@api.ts", "Object.<anonymous>@api.test.ts"]);
    expect(s.helperFrame).toBe("fetchJson@http.ts");
    expect(summarizeFrames("Error\n    at Object.<anonymous> (/w/src/api.test.ts:31:5)").helperFrame).toBeNull();
  });
});
