import { LIMITS } from "./limits";

/**
 * A fast, deterministic, non-cryptographic 53-bit string hash (cyrb53), as 14 hex digits. Used for ids and keys
 * only; nothing depends on it being hard to invert.
 */
export function hash(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, "0");
}

/** The test key: a hash of suite, file and name (the portal's `ident` is the md5 of the same three). */
export function testKey(suite: string, file: string, name: string): string {
  return "t" + hash(`${suite}\u0000${file}\u0000${name}`);
}

/**
 * Removes ANSI escape sequences (CSI, OSC and two-byte escapes) and other control characters except newline and
 * tab, in one linear pass. Carriage returns go too, so CRLF becomes LF.
 */
export function stripAnsi(text: string): string {
  let out = "";
  let start = 0;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    const isControl = c < 0x20 && c !== 0x0a && c !== 0x09;
    if (!isControl && c !== 0x7f && c !== 0x9b) {
      i++;
      continue;
    }
    out += text.slice(start, i);
    if (c === 0x1b && i + 1 < n) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b /* [ */) {
        i += 2;
        while (i < n) {
          const p = text.charCodeAt(i);
          i++;
          if (p >= 0x40 && p <= 0x7e) break;
        }
      } else if (next === 0x5d /* ] */) {
        i += 2;
        while (i < n) {
          const p = text.charCodeAt(i);
          if (p === 0x07) {
            i++;
            break;
          }
          if (p === 0x1b && text.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }
          i++;
        }
      } else {
        i += 2;
      }
    } else if (c === 0x9b) {
      i++;
      while (i < n) {
        const p = text.charCodeAt(i);
        i++;
        if (p >= 0x40 && p <= 0x7e) break;
      }
    } else {
      i++;
    }
    start = i;
  }
  return start === 0 ? text : out + text.slice(start);
}

/** Cuts every line to LIMITS.maxLineChars. Runs before any regular expression sees the text. */
export function capLines(text: string, maxLine: number = LIMITS.maxLineChars): string {
  if (text.length <= maxLine) return text;
  const lines = text.split("\n");
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > maxLine) {
      lines[i] = line.slice(0, maxLine);
      changed = true;
    }
  }
  return changed ? lines.join("\n") : text;
}

/** ANSI stripped, lines capped, total capped at `maxChars` (cut at a line end when one is near). */
export function cleanText(text: unknown, maxChars: number): string {
  if (typeof text !== "string" || text.length === 0) return "";
  let s = text.length > maxChars * 4 ? text.slice(0, maxChars * 4) : text;
  s = capLines(stripAnsi(s));
  if (s.length > maxChars) {
    const cut = s.lastIndexOf("\n", maxChars);
    s = s.slice(0, cut > maxChars / 2 ? cut : maxChars);
  }
  return s;
}

/** Keeps the first `maxFrames` lines that look like stack frames, and every line before the first frame. */
export function capStack(text: string, maxChars: number = LIMITS.maxStackChars, maxFrames: number = LIMITS.maxStackFrames): string {
  const s = cleanText(text, maxChars);
  const lines = s.split("\n");
  let frames = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(at |File "|\S+\.go:\d|\S+\.rb:\d)/.test(lines[i]!)) {
      frames++;
      if (frames > maxFrames) return lines.slice(0, i).join("\n");
    }
  }
  return s;
}

/** Epoch ms from an ISO string (no zone = UTC, so the result does not depend on the machine), or seconds/ms. */
export function parseTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    if (value > 1e11) return Math.round(value);
    if (value > 1e8) return Math.round(value * 1000);
    return null;
  }
  if (typeof value !== "string") return null;
  let s = value.trim();
  if (s.length < 10 || s.length > 40) return null;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s = s.replace(" ", "T") + "Z";
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function toPosix(path: string): string {
  // Most report paths need no change (the hot path: every stack frame passes here).
  if (!path.includes("\\") && !path.startsWith("file:")) return path;
  let p = path.replace(/\\/g, "/");
  if (p.startsWith("file:///")) p = p.slice(/^file:\/\/\/[A-Za-z]:/.test(p) ? 8 : 7);
  else if (p.startsWith("file://")) p = p.slice(7);
  return p;
}

export function isAbsolutePath(path: string): boolean {
  const p = toPosix(path);
  return /^[A-Za-z]:\//.test(p) || p.startsWith("/") || p.startsWith("~/");
}

export function basename(path: string): string {
  const p = toPosix(path);
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

function dirOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(0, i + 1) : "";
}

/**
 * Makes report paths relative: the absolute part is dropped (it often holds a user name). With a known root (e.g.
 * Playwright's `rootDir`), paths under it lose that prefix; other absolute paths lose the directory the report's
 * absolute paths share, and a lone absolute path keeps only its file name.
 */
export function makeRelativizer(paths: Iterable<string>, root?: string | null): (path: string | null | undefined) => string {
  const rootPosix = root ? toPosix(root).replace(/\/*$/, "/") : null;
  const absDirs: string[] = [];
  for (const raw of paths) {
    if (!raw) continue;
    const p = toPosix(raw);
    if (!isAbsolutePath(p)) continue;
    if (rootPosix && p.toLowerCase().startsWith(rootPosix.toLowerCase())) continue;
    absDirs.push(dirOf(p));
  }
  let common: string | null = null;
  const distinct = new Set(absDirs);
  if (distinct.size > 0) {
    for (const d of distinct) {
      if (common === null) common = d;
      else {
        let i = 0;
        const max = Math.min(common.length, d.length);
        while (i < max && common.charCodeAt(i) === d.charCodeAt(i)) i++;
        common = common.slice(0, common.lastIndexOf("/", i - 1) + 1);
      }
    }
  }
  // A shared directory that is only a drive or "/" (or a single file's own directory) says nothing: use basenames.
  const usable = common && common.split("/").filter(Boolean).length >= 2 && absDirs.length > 1 ? common : null;
  return (raw) => {
    if (!raw) return "";
    const p = toPosix(raw);
    if (!isAbsolutePath(p)) return p.replace(/^\.\//, "");
    if (rootPosix && p.toLowerCase().startsWith(rootPosix.toLowerCase())) return p.slice(rootPosix.length);
    if (usable && p.startsWith(usable)) return p.slice(usable.length);
    return basename(p);
  };
}

export function asString(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

export function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A commit id from a value that may be a string or an object carrying one; only hex 7–64 counts. */
export function commitFrom(v: unknown): string | null {
  if (typeof v === "string") {
    const s = v.trim();
    return /^[0-9a-f]{7,64}$/i.test(s) ? s.toLowerCase() : null;
  }
  const r = asRecord(v);
  if (!r) return null;
  for (const k of ["hash", "sha", "id", "commit", "commitHash"]) {
    const c = commitFrom(r[k]);
    if (c) return c;
  }
  return null;
}

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
