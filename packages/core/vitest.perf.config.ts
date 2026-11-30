import { defineConfig } from "vitest/config";

/** The timing test alone: `pnpm test:perf` (its own CI step, never inside a parallel test run). */
export default defineConfig({
  test: {
    include: ["test/perf.test.ts"],
  },
});
