import { THRESHOLDS } from "./limits";
import type { FlakyLabel, FlakyTest, Run, ShapeHint, Status, TestResult } from "./model";
import { compareStrings } from "./util";

/**
 * Flaky and intermittent tests (guide 11 §6.6; the portal's definitions, guide 08 §4.5, adapted to reports that
 * often carry no commit).
 * - Flaky (retry): failed, then passed on a retry within one run.
 * - Flaky (same commit): failed in one run and passed in another run of the same commit (both carry one).
 * - Intermittent: passed and failed across the loaded runs with the commit unknown for at least one side.
 * A run that passed only on a retry counts as passed for the cross-run rules.
 */

const LABEL_ORDER: FlakyLabel[] = ["retry", "same-commit", "intermittent"];

export function shapeHint(seq: ("P" | "F")[]): ShapeHint | null {
  let flips = 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) flips++;
  if (flips >= 2) return "likely-flaky";
  if (flips === 1) return seq[0] === "P" ? "new-failure" : "fixed-or-flaky";
  return null;
}

export const HINT_TEXT: Record<ShapeHint, string> = {
  "likely-flaky": "likely flaky",
  "new-failure": "new failure, possibly a regression",
  "fixed-or-flaky": "fixed or flaky",
};

function runs(n: number): string {
  return `${n} ${n === 1 ? "run" : "runs"}`;
}

export function findFlaky(runList: Run[], tests: TestResult[]): FlakyTest[] {
  const byKey = new Map<string, Map<string, TestResult>>();
  for (const t of tests) {
    let m = byKey.get(t.key);
    if (!m) {
      m = new Map();
      byKey.set(t.key, m);
    }
    m.set(t.runId, t);
  }
  const out: FlakyTest[] = [];
  for (const [key, perRun] of byKey) {
    const strip = runList.map((r) => ({ runId: r.id, status: (perRun.get(r.id)?.status ?? "absent") as Status | "absent" }));
    const ran = runList.filter((r) => {
      const s = perRun.get(r.id)?.status;
      return s !== undefined && s !== "skipped";
    });
    const status = (r: Run) => perRun.get(r.id)!.status;
    const retryRuns = ran.filter((r) => status(r) === "flaky").length;
    const failed = ran.filter((r) => status(r) === "failed");
    const passed = ran.filter((r) => status(r) === "passed" || status(r) === "flaky");

    const sameCommitFailed = new Set<string>();
    let commit: string | null = null;
    let unknownPair = false;
    for (const f of failed) {
      for (const p of passed) {
        if (f.commit && p.commit && f.commit === p.commit) {
          sameCommitFailed.add(f.id);
          commit ??= f.commit;
        } else if (!f.commit || !p.commit) unknownPair = true;
      }
    }

    const labels: FlakyLabel[] = [];
    if (retryRuns > 0) labels.push("retry");
    if (sameCommitFailed.size > 0) labels.push("same-commit");
    if (!labels.length && unknownPair) labels.push("intermittent");
    if (!labels.length) continue;

    const primary = LABEL_ORDER.find((l) => labels.includes(l))!;
    const flakyRuns = retryRuns + sameCommitFailed.size;
    const isFlaky = primary !== "intermittent";
    const rate = ran.length ? (isFlaky ? flakyRuns : failed.length) / ran.length : 0;
    const hint = primary === "intermittent" ? shapeHint(ran.map((r) => (status(r) === "failed" ? "F" : "P"))) : null;
    const smallSample = ran.length < THRESHOLDS.smallSampleRuns;

    const parts: string[] = [];
    if (labels.includes("retry")) parts.push(`passed on retry in ${retryRuns} of ${runs(ran.length)}`);
    if (labels.includes("same-commit")) parts.push(`failed and passed on commit ${commit!.slice(0, 7)}`);
    if (primary === "intermittent") {
      parts.push(
        `failed in ${failed.length} of ${runs(ran.length)} and passed in the others; flaky if the code under test did not change between them`,
      );
    }
    let text = parts.join("; ");
    if (hint) text += ` (${HINT_TEXT[hint]})`;
    if (smallSample) text += " · small sample";

    const any = [...perRun.values()][0]!;
    const clusterIds = [...new Set([...perRun.values()].flatMap((t) => t.attempts.map((a) => a.clusterId).filter((c): c is string => c !== null)))].sort();
    out.push({
      key,
      name: any.name,
      file: any.file,
      suite: any.suite,
      labels,
      primary,
      hint,
      flakyRuns,
      failedRuns: failed.length,
      ranRuns: ran.length,
      rate,
      smallSample,
      commit,
      strip,
      clusterIds,
      text,
    });
  }
  return out.sort(
    (a, b) =>
      LABEL_ORDER.indexOf(a.primary) - LABEL_ORDER.indexOf(b.primary) ||
      (b.primary === "intermittent" ? b.failedRuns - a.failedRuns : b.flakyRuns - a.flakyRuns) ||
      b.rate - a.rate ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.key, b.key),
  );
}
