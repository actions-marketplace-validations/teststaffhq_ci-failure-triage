import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { analyze } from "../src/index";
import { LIMITS, THRESHOLDS } from "../src/limits";
import { ctrf, DAY, FIXTURES, T0 } from "./helpers";

const pass = [{ name: "a", status: "passed" as const }];

describe("run order", () => {
  it("uses the report's timestamp first", async () => {
    const r = await analyze([ctrf("late.json", pass, { start: T0 + DAY }), ctrf("early.json", pass, { start: T0 })]);
    expect(r.runs.map((x) => [x.label, x.orderSource])).toEqual([
      ["early.json", "report"],
      ["late.json", "report"],
    ]);
  });

  it("falls back to the file's lastModified, then to the drop order", async () => {
    const a = { ...ctrf("a.json", [{ name: "a", status: "passed" }]), lastModified: T0 + DAY };
    const b = { ...ctrf("b.json", [{ name: "b", status: "passed" }]), lastModified: T0 };
    const c = ctrf("c.json", [{ name: "c", status: "passed" }]);
    const d = ctrf("d.json", [{ name: "d", status: "passed" }]);
    const r = await analyze([d, a, c, b]);
    expect(r.runs.map((x) => [x.label, x.orderSource])).toEqual([
      ["b.json", "file"],
      ["a.json", "file"],
      ["d.json", "drop"],
      ["c.json", "drop"],
    ]);
  });

  it("the visitor's order wins", async () => {
    const r = await analyze([ctrf("1.json", pass, { start: T0 }), ctrf("2.json", pass, { start: T0 + DAY })]);
    const flipped = await analyze([ctrf("1.json", pass, { start: T0 }), ctrf("2.json", pass, { start: T0 + DAY })], {
      runOrder: [r.runs[1]!.id, r.runs[0]!.id],
    });
    expect(flipped.runs.map((x) => x.label)).toEqual(["2.json", "1.json"]);
    expect(flipped.runs[0]!.orderSource).toBe("visitor");
  });

  it(`keeps the latest ${LIMITS.maxRuns} runs and says which were left out`, async () => {
    const files = Array.from({ length: LIMITS.maxRuns + 2 }, (_, i) => ctrf(`${i}.json`, pass, { start: T0 + i * DAY }));
    const r = await analyze(files);
    expect(r.runs).toHaveLength(LIMITS.maxRuns);
    expect(r.runs[0]!.label).toBe("2.json");
    expect(r.issues.map((i) => [i.file, i.code])).toEqual([
      ["0.json", "too-many-runs"],
      ["1.json", "too-many-runs"],
    ]);
  });
});

describe("shard merge (Playwright JSON)", () => {
  type Report = { stats: { startTime: string }; config: { shard: { current: number; total: number } } };
  const shard = (n: 1 | 2) => JSON.parse(readFileSync(`${FIXTURES}playwright/report-shard${n}.json`, "utf8")) as Report;
  const file = (name: string, body: object) => ({ name, data: JSON.stringify(body) });

  it("merges shards whose totals match and that started close together", async () => {
    const r = await analyze([file("s2.json", shard(2)), file("s1.json", shard(1))]);
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]!.label).toBe("s1.json + s2.json");
    expect(r.runs[0]!.tests).toBe(8);
  });

  it("keeps shards apart when they started too far apart", async () => {
    const late = shard(2);
    late.stats.startTime = new Date(Date.parse(late.stats.startTime) + THRESHOLDS.shardWindowMs + 60_000).toISOString();
    const r = await analyze([file("s1.json", shard(1)), file("s2.json", late)]);
    expect(r.runs).toHaveLength(2);
    expect(r.runs[0]!.notices.map((n) => n.code)).toContain("shards-missing");
    expect(r.runs[0]!.notices.find((n) => n.code === "shards-missing")!.message).toContain("shard 1 of 2");
  });

  it("keeps shards apart when their totals differ", async () => {
    const other = shard(2);
    other.config.shard = { current: 2, total: 3 };
    const r = await analyze([file("s1.json", shard(1)), file("s2.json", other)]);
    expect(r.runs).toHaveLength(2);
  });

  it("the same file twice is read once", async () => {
    const r = await analyze([file("s1.json", shard(1)), file("copy.json", shard(1))]);
    expect(r.runs).toHaveLength(1);
    expect(r.issues.map((i) => i.code)).toEqual(["duplicate-file"]);
  });
});

describe("duplicates within a run", () => {
  it("one testcase per attempt: failed then passed is flaky; failed twice is failed with two attempts", async () => {
    const r = await analyze([
      {
        name: "dup.xml",
        data: `<testsuite name="s" timestamp="2026-11-01T00:00:00Z">
          <testcase classname="C" name="x"><failure message="boom happened right here today">boom</failure></testcase>
          <testcase classname="C" name="x"/>
          <testcase classname="C" name="y"><failure message="nope it failed again today">a</failure></testcase>
          <testcase classname="C" name="y"><failure message="nope it failed again today">b</failure></testcase>
        </testsuite>`,
      },
    ]);
    const by = Object.fromEntries(r.tests.map((t) => [t.name, t]));
    expect(by["C › x"]!.status).toBe("flaky");
    expect(by["C › x"]!.retries).toBe(1);
    expect(by["C › y"]!.status).toBe("failed");
    expect(by["C › y"]!.attempts.map((a) => a.index)).toEqual([0, 1]);
    expect(r.runs[0]!.notices.map((n) => n.code)).toContain("duplicate-tests");
  });
});
