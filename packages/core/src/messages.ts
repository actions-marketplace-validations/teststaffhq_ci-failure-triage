import { LIMITS } from "./limits";
import type { IssueCode, NoticeCode } from "./model";

/**
 * Every message the engine shows is written here, in the engine's own words: none quotes the input (a V8
 * `JSON.parse` message can), so the page can show them and the worker can post them as they are.
 */

const MB = 1024 * 1024;

export const UNSUPPORTED_LOOKS_LIKE = {
  "jest-json": "Jest's or Vitest's --json output",
  "pytest-json": "pytest-json-report output",
  allure: "an Allure result file",
  cucumber: "Cucumber JSON",
  trx: "a TRX (Visual Studio test) file",
  nunit: "NUnit XML",
  xunit: "xUnit.net XML",
  gzip: "a gzip file",
  tar: "a tar archive",
} as const;
export type LooksLike = keyof typeof UNSUPPORTED_LOOKS_LIKE;

export function issueMessage(code: IssueCode, looksLike?: LooksLike): string {
  switch (code) {
    case "too-large":
      return `This file is over ${LIMITS.maxFileBytes / MB} MB, the limit for one report.`;
    case "total-too-large":
      return `Together the files are over ${LIMITS.maxTotalBytes / MB} MB, so this one was not read.`;
    case "empty":
      return "This file is empty.";
    case "binary":
      return "This is not a text report (it holds binary data).";
    case "not-utf8":
      return "This file is not UTF-8 or UTF-16 text.";
    case "malformed-json":
      return "This JSON file is incomplete or broken, so it could not be read.";
    case "malformed-xml":
      return "This XML file is incomplete or broken, so it could not be read.";
    case "unsupported":
      return looksLike
        ? `This looks like ${UNSUPPORTED_LOOKS_LIKE[looksLike]}, which is not supported yet. Supported: Playwright JSON, JUnit XML, Mochawesome JSON and CTRF JSON.`
        : "This file is not a test report the tool can read. Supported: Playwright JSON, JUnit XML, Mochawesome JSON and CTRF JSON.";
    case "too-many-tests":
      return `This report has over ${LIMITS.maxTestsPerRun.toLocaleString("en-US")} tests, the limit for one report.`;
    case "too-many-runs":
      return `Over ${LIMITS.maxRuns} runs were loaded; the ${LIMITS.maxRuns} latest are shown and this one is not.`;
    case "duplicate-file":
      return "This file is the same as another file you loaded, so it was counted once.";
    case "zip-unsupported":
      return "This browser cannot unpack zip files. Unzip it and open the reports inside.";
    case "zip-encrypted":
      return "This zip is password-protected. Unzip it and open the reports inside.";
    case "zip64":
      return "This zip uses the ZIP64 format, which is not supported yet. Unzip it and open the reports inside.";
    case "zip-nested":
      return "This zip holds another archive, which is not opened. Unzip it and open the reports inside.";
    case "zip-method":
      return "This zip uses a compression method other than deflate. Unzip it and open the reports inside.";
    case "zip-corrupt":
      return "This zip is incomplete or broken, so it could not be read.";
    case "zip-too-large":
      return `This zip unpacks to more than the limits (${LIMITS.maxFileBytes / MB} MB per file, ${LIMITS.maxTotalBytes / MB} MB in total), so it was not unpacked.`;
    case "zip-no-reports":
      return "This zip holds no .json or .xml files.";
    case "zip-too-many-entries":
      return `This zip holds over ${LIMITS.maxZipEntries.toLocaleString("en-US")} files; only the first ones were read.`;
  }
}

export function noticeMessage(code: NoticeCode, detail?: string): string {
  switch (code) {
    case "mochawesome-final-attempt-only":
      return "Mochawesome does not record retries, so retry flakes are not visible in this report.";
    case "playwright-junit-flakes-hidden":
      return "Playwright's JUnit report does not show tests that passed on a retry. For Playwright, use the JSON reporter.";
    case "did-not-start":
      return "This run did not start: a test file failed to load, so no test ran. The error is shown as a run finding.";
    case "empty-report":
      return "This report holds no tests. With Playwright, a test file that fails to load leaves the JUnit report empty: the JSON reporter records the error.";
    case "shards-missing":
      return `Only some shards of this run were loaded (${detail ?? ""}).`;
    case "duplicate-tests":
      return `Some tests appear more than once in this run; their entries were read as attempts of one test${detail ? ` (${detail})` : ""}.`;
  }
}
