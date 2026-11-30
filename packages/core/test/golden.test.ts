import { describe, expect, it } from "vitest";

import { analyze, reorder } from "../src/index";
import { fixture, SCENARIOS, view } from "./helpers";

/**
 * Golden output per fixture scenario (guide 11 §6.9). A change in grouping, labels or counts shows up as a diff of
 * `test/__golden__/<scenario>.json`; review it, then update with `vitest run -u`.
 */
describe("golden outputs", () => {
  for (const [name, files] of Object.entries(SCENARIOS)) {
    it(name, async () => {
      const result = await analyze(files.map((f) => fixture(f)));
      await expect(JSON.stringify(view(result), null, 2) + "\n").toMatchFileSnapshot(`./__golden__/${name}.json`);
    });
  }
});

describe("determinism", () => {
  it("the same input gives the same ids and output", async () => {
    const files = SCENARIOS["playwright-three-runs"]!;
    const a = await analyze(files.map((f) => fixture(f)));
    const b = await analyze(files.map((f) => fixture(f)));
    expect(view(b)).toEqual(view(a));
    expect(b.clusters.map((c) => c.id)).toEqual(a.clusters.map((c) => c.id));
  });

  it("file order does not matter when the reports carry timestamps", async () => {
    for (const files of Object.values(SCENARIOS)) {
      if (files.length < 2) continue;
      const forward = await analyze(files.map((f) => fixture(f)));
      const backward = await analyze([...files].reverse().map((f) => fixture(f)));
      expect(view(backward)).toEqual(view(forward));
    }
  });

  it("cluster ids do not depend on the run order", async () => {
    const files = SCENARIOS["playwright-three-runs"]!;
    const a = await analyze(files.map((f) => fixture(f)));
    const b = reorder(a, [...a.runs].reverse().map((r) => r.id));
    expect(b.runs.map((r) => r.id)).toEqual([...a.runs].reverse().map((r) => r.id));
    expect(b.runs.every((r) => r.orderSource === "visitor")).toBe(true);
    expect([...b.clusters.map((c) => c.id)].sort()).toEqual([...a.clusters.map((c) => c.id)].sort());
  });

  it("CRLF line endings give the same ids as LF", async () => {
    const lf = fixture("junit/jest-junit.xml");
    const text = new TextDecoder().decode(lf.data as Uint8Array);
    const crlf = { ...lf, data: new TextEncoder().encode(text.replace(/\n/g, "\r\n")) };
    const a = await analyze([lf]);
    const b = await analyze([crlf]);
    expect(b.runs[0]!.id).toBe(a.runs[0]!.id);
    expect(b.clusters.map((c) => c.id)).toEqual(a.clusters.map((c) => c.id));
  });
});

describe("format facts from the real reporters", () => {
  it("Playwright JSON: ANSI codes are stripped (FORCE_COLOR=0 or not, the same group)", async () => {
    const r = await analyze(SCENARIOS["playwright-ci-color-and-nocolor"]!.map((f) => fixture(f)));
    expect(r.clusters).toHaveLength(1);
    for (const t of r.tests) for (const a of t.attempts) expect((a.message + a.stack).includes(String.fromCharCode(27))).toBe(false);
  });

  it("Playwright JSON: a file that fails to load aborts the run, shown as did not start", async () => {
    const r = await analyze([fixture("playwright/report-mixed.json")]);
    expect(r.runs[0]!.didNotStart).toBe(true);
    expect(r.runs[0]!.runErrors[0]!.firstLine).toBe("Error: boom at import time");
    // Relative to the report's rootDir (C:/work/pw here), the absolute part dropped.
    expect(r.runs[0]!.runErrors[0]!.file).toBe("broken/c.spec.ts");
  });

  it("Playwright JSON: shards merge into one run; JSON and JUnit name the same test alike", async () => {
    const json = await analyze(SCENARIOS["playwright-shards"]!.map((f) => fixture(f)));
    expect(json.runs).toHaveLength(1);
    expect(json.runs[0]!.shards).toEqual({ present: [1, 2], total: 2 });
    const junit = await analyze(SCENARIOS["playwright-junit-shards"]!.map((f) => fixture(f)));
    const failing = (r: typeof json) => new Set(r.tests.filter((t) => t.status === "failed").map((t) => t.key));
    expect(failing(junit)).toEqual(failing(json));
  });

  it("Playwright JUnit: <error> is a failure, Retry #n splits attempts, the flake is invisible", async () => {
    const r = await analyze([fixture("playwright/junit-shard1.xml"), fixture("playwright/junit-shard2.xml")]);
    const helper = r.tests.find((t) => t.name.endsWith("TypeError from helper"))!;
    expect(helper.status).toBe("failed");
    expect(helper.attempts.map((a) => a.kind)).toEqual(["error", "error"]);
    const toBe = r.tests.find((t) => t.name.endsWith("fails with toBe mismatch"))!;
    expect(toBe.retries).toBe(1);
    const flaky = r.tests.find((t) => t.name.includes("flaky: fails first attempt"))!;
    expect(flaky.status).toBe("passed");
    expect(r.runs[0]!.notices.map((n) => n.code)).toContain("playwright-junit-flakes-hidden");
  });

  it("Mochawesome: final attempt only, tests counted (not stats), duplicates of a merge read once per test", async () => {
    const r = await analyze([fixture("mochawesome/merged.json")]);
    expect(r.summary.tests).toBe(6);
    expect(r.runs[0]!.notices.map((n) => n.code)).toEqual(["mochawesome-final-attempt-only", "duplicate-tests"]);
  });
});
