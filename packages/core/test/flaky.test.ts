import { describe, expect, it } from "vitest";

import { shapeHint } from "../src/flaky";
import { analyze } from "../src/index";
import { ctrf, DAY, T0, type SynthTest } from "./helpers";

type S = "P" | "F" | "R" | "S" | "-"; // passed, failed, passed on retry, skipped, absent

/** One run per letter for the test "x"; a second test "y" always passes so absent runs still exist. */
async function runSeq(seq: S[], commits?: (string | undefined)[]) {
  const files = seq.map((s, i) => {
    const tests: SynthTest[] = [{ name: "y", status: "passed" }];
    if (s === "P") tests.push({ name: "x", status: "passed" });
    if (s === "F") tests.push({ name: "x", status: "failed", message: "Error: the cart total is wrong today" });
    if (s === "R") tests.push({ name: "x", status: "passed", flaky: true, message: "Error: the cart total is wrong today" });
    if (s === "S") tests.push({ name: "x", status: "skipped" });
    return ctrf(`${i}.json`, tests, { start: T0 + i * DAY, commit: commits?.[i] });
  });
  const r = await analyze(files);
  return r.flaky.find((f) => f.name === "x") ?? null;
}

const A = "aaaaaaa1111111";
const B = "bbbbbbb2222222";

describe("labels (truth table)", () => {
  it("passed on a retry in one run → Flaky (retry)", async () => {
    const f = await runSeq(["R"]);
    expect(f?.labels).toEqual(["retry"]);
    expect(f?.text).toBe("passed on retry in 1 of 1 run · small sample");
  });

  it("failed in one run and passed in another of the same commit → Flaky (same commit)", async () => {
    const f = await runSeq(["F", "P"], [A, A]);
    expect(f?.labels).toEqual(["same-commit"]);
    expect(f?.commit).toBe(A);
    expect(f?.text).toContain("failed and passed on commit aaaaaaa");
    expect(f?.flakyRuns).toBe(1);
  });

  it("different known commits → no label (a change, not a flake)", async () => {
    expect(await runSeq(["P", "F"], [A, B])).toBeNull();
  });

  it("passed and failed with the commit unknown → Intermittent", async () => {
    const f = await runSeq(["P", "F", "P"]);
    expect(f?.labels).toEqual(["intermittent"]);
    expect(f?.hint).toBe("likely-flaky");
  });

  it("one side unknown → Intermittent", async () => {
    expect((await runSeq(["P", "F"], [A, undefined]))?.labels).toEqual(["intermittent"]);
  });

  it("always failing or always passing → no label", async () => {
    expect(await runSeq(["F", "F", "F"])).toBeNull();
    expect(await runSeq(["P", "P"])).toBeNull();
  });

  it("retry and same commit together; retry is the primary label", async () => {
    const f = await runSeq(["R", "F", "P"], [A, A, A]);
    expect(f?.labels).toEqual(["retry", "same-commit"]);
    expect(f?.primary).toBe("retry");
    expect(f?.flakyRuns).toBe(2);
  });

  it("a test already flaky by retry is not also intermittent", async () => {
    expect((await runSeq(["R", "F", "P"]))?.labels).toEqual(["retry"]);
  });
});

describe("shape hints", () => {
  it("two or more flips → likely flaky; P→F → new failure; F→P → fixed or flaky", () => {
    expect(shapeHint(["P", "F", "P"])).toBe("likely-flaky");
    expect(shapeHint(["F", "P", "F", "F"])).toBe("likely-flaky");
    expect(shapeHint(["P", "P", "F"])).toBe("new-failure");
    expect(shapeHint(["F", "F", "P"])).toBe("fixed-or-flaky");
    expect(shapeHint(["P", "P"])).toBeNull();
  });

  it("is computed on the runs in order", async () => {
    expect((await runSeq(["P", "P", "F"]))?.hint).toBe("new-failure");
    expect((await runSeq(["F", "P"]))?.hint).toBe("fixed-or-flaky");
  });
});

describe("rates", () => {
  it("flaky runs ÷ runs in which the test ran; skipped and absent runs do not count", async () => {
    const f = await runSeq(["R", "P", "S", "-", "R", "P", "P"]);
    expect(f?.ranRuns).toBe(5);
    expect(f?.flakyRuns).toBe(2);
    expect(f?.rate).toBeCloseTo(0.4);
    expect(f?.smallSample).toBe(false);
    expect(f?.text).toBe("passed on retry in 2 of 5 runs");
    expect(f?.strip.map((s) => s.status)).toEqual(["flaky", "passed", "skipped", "absent", "flaky", "passed", "passed"]);
  });

  it("intermittent rate is failed runs ÷ runs; under 5 runs is a small sample", async () => {
    const f = await runSeq(["P", "F", "F", "P"]);
    expect(f?.rate).toBeCloseTo(0.5);
    expect(f?.smallSample).toBe(true);
    expect(f?.text).toContain("small sample");
  });

  it("the summary counts flaky and intermittent tests apart", async () => {
    const r = await analyze([
      ctrf("1.json", [{ name: "x", status: "passed", flaky: true, message: "Error: boom happened in here" }, { name: "y", status: "passed" }], { start: T0 }),
      ctrf("2.json", [{ name: "x", status: "passed" }, { name: "y", status: "failed", message: "Error: nope it failed in here" }], { start: T0 + DAY }),
    ]);
    expect(r.summary.flaky_tests).toBe(1);
    expect(r.summary.intermittent_tests).toBe(1);
    expect(r.flakyHeadline).toBe("1 cause explains 100% of your flaky failures");
  });
});
