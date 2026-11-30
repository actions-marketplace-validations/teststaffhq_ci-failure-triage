import { describe, expect, it } from "vitest";

import { analyze } from "../src/index";
import { THRESHOLDS } from "../src/limits";
import { ctrf, T0 } from "./helpers";

const fail = (name: string, message: string, extra: { trace?: string; file?: string } = {}) => ({ name, status: "failed" as const, message, ...extra });

describe("tier A", () => {
  it("groups the same masked message across tests", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "Error: order 1234 not found in cart 9b1f0c2e4d6a"),
        fail("b", "Error: order 98 not found in cart 77aa00ff11bb"),
        fail("c", "Error: something else entirely happened here"),
      ]),
    ]);
    expect(r.clusters.map((c) => c.tests)).toEqual([2, 1]);
    expect(r.clusters[0]!.template).toBe("error: order <n> not found in cart <hex>");
    expect(r.clusters[0]!.reason.kinds).toEqual(["exact"]);
  });

  it("the error type is part of the key, and tier B does not merge across error types", async () => {
    const r = await analyze([ctrf("r.json", [fail("a", "TypeError: boom went the cart today"), fail("b", "RangeError: boom went the cart today")])]);
    expect(r.clusters).toHaveLength(2);
  });
});

describe("tier B", () => {
  it("merges same-length templates with ≥ 80% equal positions; differences show as <*>", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "Error: could not load the user profile page from cache"),
        fail("b", "Error: could not load the user settings page from cache"),
      ]),
    ]);
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0]!.template).toBe("error: could not load the user <*> page from cache");
    expect(r.clusters[0]!.reason.kinds).toEqual(["positional"]);
    expect(r.clusters[0]!.reason.text).toContain("90%");
  });

  it("merges by token-set Jaccard ≥ 0.8 when lengths differ", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "Error: the payment service did not answer the checkout request in time today"),
        fail("b", "Error: the payment service did not answer the checkout request in time"),
      ]),
    ]);
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0]!.reason.kinds).toEqual(["jaccard"]);
  });

  it("does not merge different categories", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "Error: waiting for the payment page timed out after a while"),
        fail("b", "Error: waiting for the payment page was not found after a while"),
      ]),
    ]);
    expect(r.clusters).toHaveLength(2);
  });

  it("merges different messages raised in the same helper frame with the same error type", async () => {
    const trace = (line: number) => `TypeError: x\n    at parseUser (/w/src/user.ts:2:22)\n    at /w/tests/t${line}.spec.ts:${line}:5`;
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "TypeError: Cannot read properties of undefined (reading 'name')", { trace: trace(1) }),
        fail("b", "TypeError: user.profile.email.toLowerCase is not a function", { trace: trace(2) }),
      ]),
    ]);
    expect(r.clusters).toHaveLength(1);
    expect(r.clusters[0]!.reason.kinds).toEqual(["helper"]);
    expect(r.clusters[0]!.reason.text).toContain("parseUser@user.ts");
  });

  it(`is skipped above ${THRESHOLDS.tierBMaxGroups} tier-A groups, and the result says so`, async () => {
    const words = (i: number) => i.toString(36).replace(/\d/g, (d) => "qrstuvwxyz"[Number(d)]!);
    const tests = Array.from({ length: THRESHOLDS.tierBMaxGroups + 1 }, (_, i) => fail(`t${i}`, `Error: unique ${words(i)} message ${words(i * 7 + 1)} here`));
    const r = await analyze([ctrf("r.json", tests)]);
    expect(r.tierBSkipped).toBe(true);
    expect(r.clusters.length).toBe(THRESHOLDS.tierBMaxGroups + 1);
  });
});

describe("generic guard", () => {
  it("a short message never merges and is split by file", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "TypeError: fetch failed", { file: "tests/a.spec.ts" }),
        fail("b", "TypeError: fetch failed", { file: "tests/a.spec.ts" }),
        fail("c", "TypeError: fetch failed", { file: "tests/b.spec.ts" }),
      ]),
    ]);
    expect(r.clusters.map((c) => [c.generic, c.tests, c.files])).toEqual([
      [true, 2, 1],
      [true, 1, 1],
    ]);
    expect(r.clusters[0]!.reason.text).toContain("grouped by file: tests/a.spec.ts");
  });
});

describe("per cluster", () => {
  it("counts, share, strip, first and last run, new in the latest run, examples", async () => {
    const r = await analyze([
      ctrf("1.json", [fail("a", "Error: the cart total is wrong today"), { name: "b", status: "passed" }], { start: T0 }),
      ctrf("2.json", [fail("a", "Error: the cart total is wrong today"), fail("b", "Error: the checkout button vanished again")], { start: T0 + 1000 }),
    ]);
    const [old, fresh] = [r.clusters.find((c) => c.title.includes("cart"))!, r.clusters.find((c) => c.title.includes("checkout"))!];
    expect(old.perRun.map((p) => p.attempts)).toEqual([1, 1]);
    expect(old.runs).toBe(2);
    expect(old.share).toBeCloseTo(2 / 3);
    expect(old.newInLatest).toBe(false);
    expect(fresh.newInLatest).toBe(true);
    expect(r.newInLatest).toEqual([fresh.id]);
    expect(fresh.firstRunId).toBe(r.runs[1]!.id);
    expect(old.examples).toHaveLength(1);
    expect(r.summary.new_failures).toBe(1);
  });

  it("ranks by tests affected, then runs, then failed attempts", async () => {
    const r = await analyze([
      ctrf("r.json", [
        fail("a", "Error: alpha message number one here"),
        fail("b", "Error: beta message number two there"),
        fail("c", "Error: beta message number two there"),
      ]),
    ]);
    expect(r.clusters.map((c) => [c.rank, c.tests])).toEqual([
      [1, 2],
      [2, 1],
    ]);
  });
});
