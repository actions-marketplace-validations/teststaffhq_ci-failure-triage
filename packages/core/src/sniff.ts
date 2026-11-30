import type { LooksLike } from "./messages";
import type { Format } from "./model";
import { parseCtrf } from "./parse/ctrf";
import { JUNIT_SKIP_TEXT, parseJunit } from "./parse/junit";
import { parseMochawesome } from "./parse/mochawesome";
import { parsePlaywright } from "./parse/playwright";
import { ParseError, type ParsedReport } from "./parse/types";
import { asRecord } from "./util";
import { parseXml, XmlError } from "./xml";

/**
 * Format detection by content, never by extension (guide 11 §6.2): the first non-space character `<` means XML,
 * `{` (or `[`) means JSON, and the shape decides. An unknown shape gets a precise message, never a guess.
 */

export class UnsupportedError extends ParseError {
  constructor(readonly looksLike?: LooksLike) {
    super("unsupported");
  }
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return sig.every((b, i) => bytes[i] === b);
}

/** Decodes a report's bytes: UTF-8 (BOM optional) or UTF-16 with a BOM. Binary and other encodings are refused. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length === 0) throw new ParseError("empty");
  if (startsWith(bytes, [0x1f, 0x8b])) throw new UnsupportedError("gzip");
  if (bytes.length > 262 && startsWith(bytes.subarray(257), [0x75, 0x73, 0x74, 0x61, 0x72])) throw new UnsupportedError("tar");
  if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const head = bytes.subarray(0, Math.min(bytes.length, 8192));
  if (head.includes(0)) throw new ParseError("binary");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new ParseError("not-utf8");
  }
}

function firstNonSpace(text: string): string {
  for (let i = 0; i < text.length && i < 4096; i++) {
    const c = text[i]!;
    if (c !== " " && c !== "\n" && c !== "\r" && c !== "\t" && c !== "﻿") return c;
  }
  return "";
}

export function detectJsonFormat(json: unknown): Format {
  if (Array.isArray(json)) {
    const first = asRecord(json[0]);
    if (first && ("elements" in first || "keyword" in first)) throw new UnsupportedError("cucumber");
    throw new UnsupportedError();
  }
  const o = asRecord(json);
  if (!o) throw new UnsupportedError();
  const stats = asRecord(o["stats"]);
  const results = asRecord(o["results"]);
  if (asRecord(o["config"]) && Array.isArray(o["suites"]) && stats && "expected" in stats) return "playwright-json";
  if (stats && "passes" in stats && Array.isArray(o["results"])) return "mochawesome-json";
  if (results && asRecord(results["tool"]) && Array.isArray(results["tests"])) return "ctrf-json";
  if ("numTotalTests" in o && Array.isArray(o["testResults"])) throw new UnsupportedError("jest-json");
  if (Array.isArray(o["tests"]) && asRecord(o["summary"]) && ("collectors" in o || "root" in o || "created" in o)) {
    throw new UnsupportedError("pytest-json");
  }
  if ("historyId" in o && "uuid" in o) throw new UnsupportedError("allure");
  throw new UnsupportedError();
}

const XML_UNSUPPORTED: Record<string, LooksLike> = {
  TestRun: "trx",
  "test-run": "nunit",
  "test-results": "nunit",
  assemblies: "xunit",
  assembly: "xunit",
};

/** Parses a decoded report of any supported format. Throws ParseError (with the engine's own code). */
export function readReport(text: string): ParsedReport {
  const c = firstNonSpace(text);
  if (c === "") throw new ParseError("empty");
  if (c === "<") {
    let root;
    try {
      root = parseXml(text, { skipText: JUNIT_SKIP_TEXT });
    } catch (e) {
      if (e instanceof XmlError && e.reason === "too-large") throw new ParseError("too-many-tests");
      throw new ParseError("malformed-xml");
    }
    if (root.name === "testsuites" || root.name === "testsuite") return parseJunit(root);
    throw new UnsupportedError(XML_UNSUPPORTED[root.name]);
  }
  if (c === "{" || c === "[") {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // Never pass the parser's message on: it can quote the input.
      throw new ParseError("malformed-json");
    }
    const format = detectJsonFormat(json);
    const o = json as Record<string, unknown>;
    if (format === "playwright-json") return parsePlaywright(o);
    if (format === "mochawesome-json") return parseMochawesome(o);
    return parseCtrf(o);
  }
  throw new UnsupportedError();
}
