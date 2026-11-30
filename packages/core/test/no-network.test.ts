import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Spec §6.5 L1: the engine has no network, DOM or storage API, so no code path can send a report. This test fails if
 * the engine's source names any of them. It also keeps out Node-only APIs (the engine runs in a classic Web Worker).
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

const BANNED = [
  "fetch(",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "sendBeacon",
  "importScripts",
  "import(",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "WebTransport",
  "RTCPeerConnection",
  // Also no DOM, no messaging, no Node-only APIs.
  "document.",
  "window.",
  "navigator.",
  "postMessage",
  "BroadcastChannel",
  "Worker(",
  "require(",
  "process.",
  /(?<![A-Za-z])Buffer\b/, // not ArrayBuffer
  'from "node:',
  "from 'node:",
];

const found = (text: string, word: string | RegExp) => (typeof word === "string" ? text.includes(word) : word.test(text));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "fixtures" ? [] : sources(p);
    return /\.ts$/.test(name) ? [p] : [];
  });
}

describe("no sending code (spec §6.5 L1)", () => {
  const files = sources(SRC);

  it("finds the engine's source files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const word of BANNED) {
    it(`no source names ${word}`, () => {
      const hits = files.filter((f) => found(readFileSync(f, "utf8"), word)).map((f) => f.slice(SRC.length));
      expect(hits).toEqual([]);
    });
  }

  it("has zero runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, unknown>;
    expect(pkg["dependencies"]).toBeUndefined();
  });
});
