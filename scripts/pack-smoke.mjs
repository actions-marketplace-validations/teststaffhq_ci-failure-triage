// Packs packages/core as npm would publish it, installs the tarball into an empty project (install scripts off) and
// checks what a user gets: no dependencies at all, and the README's example runs on a fixture from plain Node.
// Usage: node scripts/pack-smoke.mjs   (after `pnpm install`; CI runs it after the build)
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const core = join(root, "packages", "core");
const work = mkdtempSync(join(tmpdir(), "cft-smoke-"));
const npm = (args, cwd) =>
  execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32" });

try {
  npm(["pack", "--pack-destination", work], core);
  const tarball = readdirSync(work).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error("npm pack wrote no tarball");

  const app = join(work, "app");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", join(work, tarball)], app);

  // Everything installed: the package itself and nothing else.
  const tree = JSON.parse(npm(["ls", "--all", "--omit=dev", "--json"], app));
  const deps = Object.keys(tree.dependencies ?? {});
  const nested = Object.values(tree.dependencies ?? {}).flatMap((d) => Object.keys(d.dependencies ?? {}));
  if (deps.join() !== "@teststaff/ci-failure-triage-core" || nested.length > 0) {
    throw new Error(`expected only the package itself, got ${JSON.stringify(tree.dependencies)}`);
  }

  // The README's example, on a fixture.
  const report = join(root, "fixtures", "playwright", "report-shard1.json");
  writeFileSync(
    join(app, "example.mjs"),
    `import { readFile } from "node:fs/promises";
import { analyze, exportMarkdown, ENGINE_VERSION } from "@teststaff/ci-failure-triage-core";
import { LIMITS } from "@teststaff/ci-failure-triage-core/limits";

const data = await readFile(${JSON.stringify(report)});
const result = await analyze([{ name: "report-shard1.json", data }]);
if (!result.summary.tests || !exportMarkdown(result).includes("# CI failure triage") || !LIMITS.maxRuns) process.exit(1);
console.log(\`engine \${ENGINE_VERSION}: \${result.headline}\`);
`,
  );
  process.stdout.write(execFileSync(process.execPath, ["example.mjs"], { cwd: app, encoding: "utf8" }));
  console.log(`pack smoke test passed (${tarball}, no dependencies)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
