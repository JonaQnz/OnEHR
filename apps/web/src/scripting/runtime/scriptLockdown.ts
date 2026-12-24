/**
 * Runs in the worker before a form or composition script. The script talks to
 * onEHR only through its SDK; the network, storage and ways to build code from
 * text are taken away. Every function reaches `Function` through its
 * `constructor`, so removing the global alone would not be enough.
 */
export const SCRIPT_LOCKDOWN = `
for (const key of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "importScripts", "eval", "Function", "localStorage", "sessionStorage", "indexedDB", "caches"]) {
  try { Object.defineProperty(globalThis, key, { value: undefined, configurable: false, writable: false }); } catch {}
}
for (const sample of [function () {}, async function () {}, function* () {}, async function* () {}]) {
  try { Object.defineProperty(Object.getPrototypeOf(sample), "constructor", { value: undefined, configurable: false, writable: false }); } catch {}
}
`;
