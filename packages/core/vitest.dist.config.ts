import { defineConfig } from "vitest/config";

/** The built package against the source: `pnpm build && pnpm test:dist`. */
export default defineConfig({
  test: {
    include: ["test/dist.test.ts"],
  },
});
