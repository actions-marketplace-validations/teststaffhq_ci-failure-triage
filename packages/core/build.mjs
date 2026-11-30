// Builds dist/ for npm: one readable (unminified) ESM bundle per entry with esbuild, and the type declarations with
// `tsc --emitDeclarationOnly`. The source keeps extensionless imports, so the declarations get `.js` added to their
// relative imports here (Node's ESM resolution, `moduleResolution: node16`/`nodenext`, needs them). Also copies the
// root LICENSE and NOTICE into the package. Runs on `pnpm build` and on `npm pack`/`npm publish` (prepack).
import { execFileSync } from "node:child_process";
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = join(here, "dist");
const require = createRequire(import.meta.url);

const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

rmSync(dist, { recursive: true, force: true });

await build({
  absWorkingDir: here,
  entryPoints: { index: "src/index.ts", limits: "src/limits.ts" },
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "neutral",
  // Node 22 and the browsers the TestStaff tool page supports (Next.js 16's defaults).
  target: ["node22", "chrome111", "edge111", "firefox111", "safari16.4"],
  minify: false,
  legalComments: "inline",
  banner: { js: `// ${pkg.name} ${pkg.version} · ${pkg.license} · https://github.com/teststaffhq/ci-failure-triage` },
  logLevel: "warning",
});

execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.build.json"], {
  cwd: here,
  stdio: "inherit",
});

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

for (const file of files(dist).filter((f) => f.endsWith(".d.ts"))) {
  const text = readFileSync(file, "utf8");
  const fixed = text.replace(/(from\s+|import\()(["'])(\.\.?\/[^"']+?)\2/g, (_, lead, q, spec) =>
    spec.endsWith(".js") ? `${lead}${q}${spec}${q}` : `${lead}${q}${spec}.js${q}`,
  );
  if (fixed !== text) writeFileSync(file, fixed);
}

for (const name of ["LICENSE", "NOTICE"]) copyFileSync(join(here, "..", "..", name), join(here, name));
