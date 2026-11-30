import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The 10,000-test timing test runs alone in its own CI step (`pnpm test:perf`, after `pnpm test`): wall-clock
    // time is only meaningful on a quiet machine, never inside a parallel test run. `dist.test.ts` needs a build
    // first (`pnpm test:dist`).
    exclude: [...configDefaults.exclude, "test/perf.test.ts", "test/dist.test.ts"],
  },
});
