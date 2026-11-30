/**
 * Names the engine must never contain: network, storage, DOM and messaging APIs, dynamic code loading and Node-only
 * APIs (the engine runs in a classic Web Worker). `no-network.test.ts` checks the source with it and `dist.test.ts`
 * the built files that npm ships, so the claim holds for what users install.
 */
export const BANNED: (string | RegExp)[] = [
  "fetch(",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "sendBeacon",
  "importScripts",
  "import(",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "WebTransport",
  "RTCPeerConnection",
  // Also no DOM, no messaging, no Node-only APIs.
  "document.",
  "window.",
  "navigator.",
  "postMessage",
  "BroadcastChannel",
  "Worker(",
  "require(",
  "process.",
  /(?<![A-Za-z])Buffer\b/, // not ArrayBuffer
  'from "node:',
  "from 'node:",
];

export const found = (text: string, word: string | RegExp) => (typeof word === "string" ? text.includes(word) : word.test(text));
