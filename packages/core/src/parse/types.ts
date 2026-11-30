import type { Format, IssueCode, NoticeCode, Shard, Status } from "../model";
import type { RawAttempt } from "../normalize";

export interface ParsedTest {
  suite: string;
  file: string;
  name: string;
  status: Status;
  retries: number;
  durationMs: number | null;
  attempts: RawAttempt[];
}

export interface ParsedReport {
  format: Format;
  startedAt: number | null;
  durationMs: number | null;
  commit: string | null;
  shard: Shard | null;
  tests: ParsedTest[];
  runErrors: RawAttempt[];
  notices: NoticeCode[];
}

/** A report that cannot be read. The message is the engine's own, never the parser's (it could quote input). */
export class ParseError extends Error {
  constructor(readonly code: IssueCode) {
    super(code);
  }
}
