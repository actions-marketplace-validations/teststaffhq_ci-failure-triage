import { describe, expect, it } from "vitest";

import { analyze } from "../src/index";
import { LIMITS } from "../src/limits";
import { readZip } from "../src/zip";
import { ctrf, fixture } from "./helpers";

const enc = (s: string) => new TextEncoder().encode(s);

describe("malformed and unsupported input (each file gets its own message; the others still load)", () => {
  it("truncated JSON", async () => {
    const r = await analyze([{ name: "cut.json", data: '{"config": {"version": "1.65.0"}, "suites": [' }, fixture("ctrf/ctrf-v0.3.json")]);
    expect(r.issues.map((i) => [i.file, i.code])).toEqual([["cut.json", "malformed-json"]]);
    expect(r.issues[0]!.message).not.toContain("suites");
    expect(r.runs).toHaveLength(1);
  });

  it("truncated XML", async () => {
    const r = await analyze([{ name: "cut.xml", data: '<testsuites><testsuite name="a"><testcase name="x">' }]);
    expect(r.issues.map((i) => i.code)).toEqual(["malformed-xml"]);
  });

  it("a wrong root, and precise messages for known formats that are not supported yet", async () => {
    const r = await analyze([
      { name: "html.xml", data: "<html><body/></html>" },
      { name: "trx.xml", data: '<?xml version="1.0"?><TestRun id="1"></TestRun>' },
      { name: "jest.json", data: JSON.stringify({ numTotalTests: 1, testResults: [] }) },
      { name: "pytest.json", data: JSON.stringify({ created: 1, tests: [], summary: {} }) },
      { name: "cucumber.json", data: JSON.stringify([{ keyword: "Feature", elements: [] }]) },
      { name: "random.json", data: JSON.stringify({ hello: "world" }) },
      { name: "text.txt", data: "just some text" },
    ]);
    expect(r.issues.map((i) => i.code)).toEqual(Array(7).fill("unsupported"));
    expect(r.issues[1]!.message).toContain("TRX");
    expect(r.issues[2]!.message).toBe(
      "This looks like Jest's or Vitest's --json output, which is not supported yet. Supported: Playwright JSON, JUnit XML, Mochawesome JSON and CTRF JSON.",
    );
    expect(r.issues[3]!.message).toContain("pytest-json-report");
    expect(r.issues[4]!.message).toContain("Cucumber");
  });

  it("binary, gzip, empty, not UTF-8; UTF-16 with a BOM is read", async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from('<testsuite name="s"><testcase name="x"/></testsuite>').flatMap((c) => [c.charCodeAt(0), 0])]);
    const r = await analyze([
      { name: "bin.json", data: new Uint8Array([0x7b, 0, 1, 2, 3]) },
      { name: "a.json.gz", data: new Uint8Array([0x1f, 0x8b, 8, 0]) },
      { name: "empty.json", data: new Uint8Array() },
      { name: "latin1.xml", data: new Uint8Array([0x3c, 0x61, 0xe9, 0xff, 0x3e]) },
      { name: "utf16.xml", data: utf16 },
    ]);
    expect(r.issues.map((i) => i.code)).toEqual(["binary", "unsupported", "empty", "not-utf8"]);
    expect(r.issues[1]!.message).toContain("gzip");
    expect(r.runs[0]!.tests).toBe(1);
  });

  it("a string with a leading BOM (File.text()) is read", async () => {
    const r = await analyze([{ name: "bom.json", data: "﻿" + JSON.stringify({ results: { tool: { name: "x" }, tests: [] } }) }]);
    expect(r.issues).toEqual([]);
    expect(r.runs).toHaveLength(1);
  });

  it("oversized files are refused before reading", async () => {
    const big = new Uint8Array(LIMITS.maxFileBytes + 1).fill(0x20);
    const r = await analyze([{ name: "big.json", data: big }]);
    expect(r.issues.map((i) => i.code)).toEqual(["too-large"]);
  });

  it(`over ${LIMITS.maxTestsPerRun.toLocaleString("en-US")} tests in one report is refused`, async () => {
    const tests = Array.from({ length: LIMITS.maxTestsPerRun + 1 }, (_, i) => ({ name: `t${i}`, status: "passed" as const }));
    const r = await analyze([ctrf("huge.json", tests)]);
    expect(r.issues.map((i) => i.code)).toEqual(["too-many-tests"]);
  });

  it("long messages and stacks are capped", async () => {
    const r = await analyze([ctrf("r.json", [{ name: "x", status: "failed", message: "Error: " + "x".repeat(50_000), trace: "    at f (/a/b.js:1:1)\n".repeat(500) }])]);
    const a = r.tests[0]!.attempts[0]!;
    expect(a.message.length).toBeLessThanOrEqual(LIMITS.maxMessageChars);
    expect(a.stack.split("\n").length).toBeLessThanOrEqual(LIMITS.maxStackFrames);
  });
});

// ── Zip ───────────────────────────────────────────────────────────────────────────────────────────────────────────

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate-raw");
  const w = cs.writable.getWriter();
  void w.write(data as Uint8Array<ArrayBuffer>).then(() => w.close());
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

interface ZipItem {
  name: string;
  data: Uint8Array;
  method?: 0 | 8 | 12;
  flags?: number;
  /** Override the size written in the directory. */
  declaredSize?: number;
}

async function makeZip(items: ZipItem[], opts: { zip64?: boolean } = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const it of items) {
    const method = it.method ?? 8;
    const body = method === 8 ? await deflateRaw(it.data) : it.data;
    const name = enc(it.name);
    const size = it.declaredSize ?? it.data.byteLength;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(6, it.flags ?? 0, true);
    local.setUint16(8, method, true);
    local.setUint32(18, body.byteLength, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.byteLength, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(8, (it.flags ?? 0) | 0x800, true);
    cen.setUint16(10, method, true);
    cen.setUint32(20, body.byteLength, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, name.byteLength, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.byteLength + body.byteLength;
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, items.length, true);
  eocd.setUint16(10, opts.zip64 ? 0xffff : items.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

describe("zip (native DecompressionStream, no library)", () => {
  it("opens .json and .xml entries, stored or deflated; ignores the rest", async () => {
    const report = fixture("ctrf/ctrf-v0.3.json").data as Uint8Array;
    const junit = fixture("junit/jest-junit.xml").data as Uint8Array;
    const zip = await makeZip([
      { name: "reports/ctrf.json", data: report },
      { name: "reports/junit.xml", data: junit, method: 0 },
      { name: "README.md", data: enc("hello") },
      { name: "__MACOSX/reports/._ctrf.json", data: enc("x") },
    ]);
    const r = await analyze([{ name: "artifacts.zip", data: zip }]);
    expect(r.issues).toEqual([]);
    expect(r.runs.map((x) => x.label).sort()).toEqual(["artifacts.zip/reports/ctrf.json", "artifacts.zip/reports/junit.xml"]);
  });

  it("refuses an entry whose declared size is over the cap, before inflating", async () => {
    const zip = await makeZip([{ name: "big.json", data: enc("{}"), declaredSize: LIMITS.maxFileBytes + 1 }]);
    const r = await analyze([{ name: "a.zip", data: zip }]);
    expect(r.issues.map((i) => i.code)).toEqual(["zip-too-large"]);
  });

  it("stops a bomb whose directory lies: inflating stops at the declared size", async () => {
    const huge = new Uint8Array(20 * 1024 * 1024).fill(0x20); // 20 MB of spaces deflates to ~20 KB (ratio ~1000:1)
    const zip = await makeZip([{ name: "bomb.json", data: huge, declaredSize: 1024 }]);
    expect(zip.byteLength).toBeLessThan(100_000);
    const { entries, issues } = await readZip("a.zip", zip, { remaining: LIMITS.maxTotalBytes });
    expect(entries).toEqual([]);
    expect(issues.map((i) => i.code)).toEqual(["zip-too-large"]);
  });

  it("encrypted, ZIP64, nested archives, other methods, corrupt, empty", async () => {
    const one = async (items: ZipItem[], opts?: { zip64?: boolean }) =>
      (await analyze([{ name: "a.zip", data: await makeZip(items, opts) }])).issues.map((i) => i.code);
    expect(await one([{ name: "a.json", data: enc("{}"), flags: 1 }])).toEqual(["zip-encrypted"]);
    expect(await one([{ name: "a.json", data: enc("{}") }], { zip64: true })).toEqual(["zip64"]);
    expect(await one([{ name: "inner.zip", data: enc("PK") }])).toEqual(["zip-nested"]);
    expect(await one([{ name: "a.json", data: enc("{}"), method: 12 }])).toEqual(["zip-method"]);
    expect(await one([{ name: "notes.txt", data: enc("x") }])).toEqual(["zip-no-reports"]);
    const cut = (await makeZip([{ name: "a.json", data: enc("{}") }])).slice(0, 40);
    expect((await analyze([{ name: "cut.zip", data: cut }])).issues.map((i) => i.code)).toEqual(["zip-corrupt"]);
  });
});
