import { LIMITS } from "./limits";
import type { IssueCode } from "./model";

/**
 * A dependency-free zip reader (owner, 2026-11-30): the central directory is read by hand and entries are inflated
 * with the platform's `DecompressionStream("deflate-raw")`; stored entries are taken as they are. Only `.json` and
 * `.xml` entries are opened. The caps apply to the uncompressed sizes in the directory before inflating, and again
 * while inflating (a directory can lie). No ZIP64, encryption or nested archives in v1: each gets its own issue.
 */

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface ZipIssue {
  name: string;
  code: IssueCode;
}

export interface ZipBudget {
  /** Bytes still allowed in total (shared with the other files). */
  remaining: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const NESTED = /\.(zip|gz|tgz|tar|7z|rar|bz2|xz|jar)$/i;
const REPORT = /\.(json|xml)$/i;

function u16(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}

class ZipFail extends Error {
  constructor(readonly code: IssueCode) {
    super(code);
  }
}

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  void writer
    .write(data as Uint8Array<ArrayBuffer>)
    .then(() => writer.close())
    .catch(() => undefined);
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new ZipFail("zip-too-large");
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ZipFail) throw e;
    throw new ZipFail("zip-corrupt");
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Firefox < 113 and Safari < 16.4 have DecompressionStream but throw on "deflate-raw". */
function deflateRawSupported(): boolean {
  if (typeof DecompressionStream === "undefined") return false;
  try {
    new DecompressionStream("deflate-raw");
    return true;
  } catch {
    return false;
  }
}

function findEocd(b: Uint8Array): number {
  const min = Math.max(0, b.length - 22 - 0xffff);
  for (let i = b.length - 22; i >= min; i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && u32(b, i) === SIG_EOCD) return i;
  }
  return -1;
}

export async function readZip(archiveName: string, b: Uint8Array, budget: ZipBudget): Promise<{ entries: ZipEntry[]; issues: ZipIssue[] }> {
  const entries: ZipEntry[] = [];
  const issues: ZipIssue[] = [];
  const once = new Set<IssueCode>();
  const archiveIssue = (code: IssueCode) => {
    if (!once.has(code)) issues.push({ name: archiveName, code });
    once.add(code);
  };

  if (!deflateRawSupported()) {
    archiveIssue("zip-unsupported");
    return { entries, issues };
  }
  const eocd = findEocd(b);
  if (eocd < 0) {
    archiveIssue("zip-corrupt");
    return { entries, issues };
  }
  const total = u16(b, eocd + 10);
  const cdSize = u32(b, eocd + 12);
  const cdOffset = u32(b, eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || (eocd >= 20 && u32(b, eocd - 20) === SIG_ZIP64_LOCATOR)) {
    archiveIssue("zip64");
    return { entries, issues };
  }
  if (cdOffset + cdSize > eocd) {
    archiveIssue("zip-corrupt");
    return { entries, issues };
  }

  let p = cdOffset;
  let opened = 0;
  let reports = 0;
  for (let n = 0; n < total; n++) {
    if (p + 46 > b.length || u32(b, p) !== SIG_CEN) {
      archiveIssue("zip-corrupt");
      break;
    }
    const flags = u16(b, p + 8);
    const method = u16(b, p + 10);
    const compSize = u32(b, p + 20);
    const size = u32(b, p + 24);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const localOffset = u32(b, p + 42);
    const nameBytes = b.subarray(p + 46, p + 46 + nameLen);
    const name = new TextDecoder((flags & 0x800) !== 0 ? "utf-8" : "latin1").decode(nameBytes);
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || name.startsWith("__MACOSX/") || name.split("/").pop()!.startsWith("._")) continue;
    if (NESTED.test(name)) {
      archiveIssue("zip-nested");
      continue;
    }
    if (!REPORT.test(name)) continue;
    reports++;
    const fullName = `${archiveName}/${name}`;
    if (opened >= LIMITS.maxZipEntries) {
      archiveIssue("zip-too-many-entries");
      break;
    }
    opened++;
    if ((flags & 0x1) !== 0) {
      archiveIssue("zip-encrypted");
      continue;
    }
    if (method !== 0 && method !== 8) {
      issues.push({ name: fullName, code: "zip-method" });
      continue;
    }
    if (compSize === 0xffffffff || size === 0xffffffff) {
      archiveIssue("zip64");
      continue;
    }
    // Caps on the declared size, before inflating anything.
    if (size > LIMITS.maxFileBytes) {
      issues.push({ name: fullName, code: "zip-too-large" });
      continue;
    }
    if (size > budget.remaining) {
      issues.push({ name: fullName, code: "total-too-large" });
      continue;
    }
    if (localOffset + 30 > b.length || u32(b, localOffset) !== SIG_LOC) {
      issues.push({ name: fullName, code: "zip-corrupt" });
      continue;
    }
    const start = localOffset + 30 + u16(b, localOffset + 26) + u16(b, localOffset + 28);
    if (start + compSize > b.length) {
      issues.push({ name: fullName, code: "zip-corrupt" });
      continue;
    }
    const data = b.subarray(start, start + compSize);
    try {
      // Inflate at most the declared size (and never past the caps): a directory that lies is caught here.
      const bytes = method === 0 ? data : await inflateRaw(data, Math.min(size, LIMITS.maxFileBytes, budget.remaining));
      if (bytes.byteLength !== size) throw new ZipFail("zip-corrupt");
      budget.remaining -= bytes.byteLength;
      entries.push({ name: fullName, bytes });
    } catch (e) {
      issues.push({ name: fullName, code: e instanceof ZipFail ? e.code : "zip-corrupt" });
    }
  }
  if (reports === 0 && !issues.length) archiveIssue("zip-no-reports");
  return { entries, issues };
}
