# Triage fixtures (synthetic)

No real paths, names or hosts. Absolute paths were replaced with `C:\work\…` / `/work/…`; host names use
`example.com`, `example.internal` and private IPs.

| Folder | Source |
|---|---|
| `playwright/` | Real output of `@playwright/test` 1.65.0 (JSON and JUnit reporters) from a synthetic suite: `retries: 1`, a shard pair, a flaky test, an assertion, a locator timeout, a `TypeError` from a helper, skips; `report-broken.json` / `junit-broken.xml` (a file that fails at import), `report-mixed.json` (a bad file aborts the whole run), `report-ci*.json` (CI=1, with and without `FORCE_COLOR=0`: ANSI codes remain). Generated on 2026-11-30. |
| `mochawesome/` | Real output of Mochawesome 8.1.1 (mocha 12.0.3): two runs and their `mochawesome-merge`. |
| `junit/` | Hand-written: Surefire reruns (`flaky*`, `rerun*`; schema 3.0.2), jest-junit's default shape, pytest (`junit_family=xunit2`), and a runner that writes one testcase per attempt. |
| `ctrf/` | Hand-written from the CTRF schema v0.3.0: one with `reportFormat`, `specVersion` and `retryAttempts`; one legacy file without them (string `suite`, `flaky: true` without attempts). |

The golden outputs are in `packages/core/test/__golden__/`, one per scenario in `packages/core/test/helpers.ts`.
