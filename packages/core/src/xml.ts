import { LIMITS } from "./limits";

/**
 * A minimal XML reader (Workers have no DOMParser). It handles elements, attributes in both quote styles, CDATA,
 * comments, processing instructions, the five predefined entities and numeric character references, and nothing
 * else: a DOCTYPE (with any internal subset) is skipped unread, so no DTD, external or custom entity is ever
 * expanded (`&lol;` stays as the text "&lol;"). One linear pass with `indexOf`; no regular expression sees the input.
 */

export interface XmlElement {
  name: string;
  attrs: Map<string, string>;
  children: XmlElement[];
  /** Text and CDATA content, entities decoded, capped at LIMITS.maxXmlTextChars. */
  text: string;
}

export class XmlError extends Error {
  constructor(readonly reason: "malformed" | "too-large" | "too-deep" | "no-root") {
    super(`xml: ${reason}`);
  }
}

const MAX_DEPTH = 256;

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (_m, body: string) => {
    if (body.charCodeAt(0) === 35 /* # */) {
      const cp = body.charCodeAt(1) === 120 /* x */ ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "�";
      return String.fromCodePoint(cp);
    }
    return NAMED[body] ?? _m;
  });
}

function isSpace(c: number): boolean {
  return c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
}

export interface ParseXmlOptions {
  /** Elements whose text is not kept (e.g. system-out). */
  skipText?: ReadonlySet<string>;
}

export function parseXml(src: string, options: ParseXmlOptions = {}): XmlElement {
  const skip = options.skipText;
  const n = src.length;
  const stack: XmlElement[] = [];
  const skipping: boolean[] = [];
  let root: XmlElement | null = null;
  let elements = 0;
  let pos = 0;

  const appendText = (raw: string, decode: boolean) => {
    const top = stack[stack.length - 1];
    if (!top || skipping[skipping.length - 1]) return;
    const room = LIMITS.maxXmlTextChars - top.text.length;
    if (room <= 0) return;
    const t = decode ? decodeEntities(raw) : raw;
    top.text += t.length > room ? t.slice(0, room) : t;
  };

  while (pos < n) {
    const lt = src.indexOf("<", pos);
    if (lt < 0) {
      if (stack.length) appendText(src.slice(pos), true);
      break;
    }
    if (lt > pos && stack.length) appendText(src.slice(pos, lt), true);
    const c1 = src.charCodeAt(lt + 1);
    if (c1 === 0x21 /* ! */) {
      if (src.startsWith("<!--", lt)) {
        const end = src.indexOf("-->", lt + 4);
        if (end < 0) throw new XmlError("malformed");
        pos = end + 3;
      } else if (src.startsWith("<![CDATA[", lt)) {
        const end = src.indexOf("]]>", lt + 9);
        if (end < 0) throw new XmlError("malformed");
        appendText(src.slice(lt + 9, end), false);
        pos = end + 3;
      } else {
        // <!DOCTYPE …> with an optional [internal subset]: skipped, never interpreted.
        let i = lt + 2;
        let depth = 0;
        let quote = 0;
        for (; i < n; i++) {
          const c = src.charCodeAt(i);
          if (quote) {
            if (c === quote) quote = 0;
          } else if (c === 0x22 || c === 0x27) quote = c;
          else if (c === 0x5b) depth++;
          else if (c === 0x5d) depth--;
          else if (c === 0x3e && depth <= 0) break;
        }
        if (i >= n) throw new XmlError("malformed");
        pos = i + 1;
      }
      continue;
    }
    if (c1 === 0x3f /* ? */) {
      const end = src.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("malformed");
      pos = end + 2;
      continue;
    }
    if (c1 === 0x2f /* / */) {
      const end = src.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("malformed");
      const name = src.slice(lt + 2, end).trim();
      const top = stack.pop();
      skipping.pop();
      if (!top || top.name !== name) throw new XmlError("malformed");
      pos = end + 1;
      continue;
    }
    // Start tag.
    let i = lt + 1;
    while (i < n && !isSpace(src.charCodeAt(i)) && src.charCodeAt(i) !== 0x3e && src.charCodeAt(i) !== 0x2f) i++;
    const name = src.slice(lt + 1, i);
    if (!name) throw new XmlError("malformed");
    const el: XmlElement = { name, attrs: new Map(), children: [], text: "" };
    let selfClose = false;
    for (;;) {
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      if (i >= n) throw new XmlError("malformed");
      const c = src.charCodeAt(i);
      if (c === 0x3e) {
        i++;
        break;
      }
      if (c === 0x2f) {
        if (src.charCodeAt(i + 1) !== 0x3e) throw new XmlError("malformed");
        selfClose = true;
        i += 2;
        break;
      }
      const nameStart = i;
      while (i < n) {
        const a = src.charCodeAt(i);
        if (isSpace(a) || a === 0x3d || a === 0x3e || a === 0x2f) break;
        i++;
      }
      const attrName = src.slice(nameStart, i);
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      if (src.charCodeAt(i) !== 0x3d /* = */) {
        if (!attrName) throw new XmlError("malformed");
        el.attrs.set(attrName, "");
        continue;
      }
      i++;
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      const q = src.charCodeAt(i);
      if (q !== 0x22 && q !== 0x27) throw new XmlError("malformed");
      const end = src.indexOf(q === 0x22 ? '"' : "'", i + 1);
      if (end < 0) throw new XmlError("malformed");
      if (!el.attrs.has(attrName)) el.attrs.set(attrName, decodeEntities(src.slice(i + 1, end)));
      i = end + 1;
    }
    elements++;
    if (elements > LIMITS.maxXmlElements) throw new XmlError("too-large");
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(el);
    else if (!root) root = el;
    // A second top-level element is ignored (lenient), its subtree too.
    if (!selfClose) {
      if (stack.length >= MAX_DEPTH) throw new XmlError("too-deep");
      stack.push(el);
      skipping.push(Boolean(skip?.has(name)) || (skipping[skipping.length - 1] ?? false));
    }
    pos = i;
  }
  if (stack.length) throw new XmlError("malformed");
  if (!root) throw new XmlError("no-root");
  return root;
}

export function child(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((c) => c.name === name);
}

export function childrenNamed(el: XmlElement, name: string): XmlElement[] {
  return el.children.filter((c) => c.name === name);
}
