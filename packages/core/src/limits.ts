/**
 * Caps and thresholds of the CI Failure Triage engine (guide 11 §6.5, §6.7). The tool page's method section (T4)
 * imports these, so the numbers on the page are the numbers the engine uses.
 */

const MB = 1024 * 1024;

export const LIMITS = {
  /** Per file, and per zip entry (uncompressed). */
  maxFileBytes: 50 * MB,
  /** All files together, zip entries counted uncompressed. */
  maxTotalBytes: 200 * MB,
  /** Runs kept after shard merge; the latest ones are kept. */
  maxRuns: 20,
  /** Tests in one report; a report over it is not read (partial data would mislead). */
  maxTestsPerRun: 50_000,
  /** Characters kept of one error message (4 KB of ASCII). */
  maxMessageChars: 4 * 1024,
  /** Characters kept of one stack (8 KB of ASCII), and at most this many frame lines. */
  maxStackChars: 8 * 1024,
  maxStackFrames: 30,
  /** Every line is cut to this length before any regular expression sees it. */
  maxLineChars: 2_000,
  /** Characters kept of a message template. */
  maxTemplateChars: 300,
  /** Leading meaningful lines of a message that form its template. */
  maxTemplateLines: 6,
  /** Lines of a message kept as an example's evidence (with its call log), before the first own stack frame. */
  maxEvidenceLines: 12,
  /** Text kept of one XML element (the body of a `<failure>` with every retry in it). */
  maxXmlTextChars: 128 * 1024,
  /** Elements in one XML report (bounds memory for a file of tiny elements). */
  maxXmlElements: 2_000_000,
  /** Zip: entries read from one archive. */
  maxZipEntries: 1_000,
  /** The tool page ends the worker after this long (T2). */
  workerDeadlineMs: 60_000,
} as const;

export const THRESHOLDS = {
  /** Tier B: share of word positions that must be equal (templates of the same length). */
  positionalSimilarity: 0.8,
  /** Tier B: token-set Jaccard similarity. */
  jaccard: 0.8,
  /** A template with fewer non-mask words than this is generic: never merged, split by file. */
  genericMinTokens: 4,
  /** Own stack frames kept per failure. */
  ownFrames: 3,
  /** Above this many tier-A groups, tier B is skipped. */
  tierBMaxGroups: 2_000,
  /** Raw examples kept per group. */
  maxExamples: 3,
  /** Under this many runs a rate is a "small sample". */
  smallSampleRuns: 5,
  /** Playwright shards of one run start within this window of the first shard. */
  shardWindowMs: 60 * 60 * 1000,
  /** Quoted text longer than this is masked as `<str>`. */
  longQuotedChars: 40,
  /** The headline counts this many top groups. */
  headlineTopGroups: 3,
} as const;

export type Limits = typeof LIMITS;
export type Thresholds = typeof THRESHOLDS;
