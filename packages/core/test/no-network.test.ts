import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BANNED, found } from "./banned";

/**
 * The engine has no network, DOM or storage API, so no code path can send a report. This test fails if
 * the engine's source names any of them. It also keeps out Node-only APIs (the engine runs in a classic Web Worker).
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.ts$/.test(name) ? [p] : [];
  });
}

describe("no sending code", () => {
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
});
