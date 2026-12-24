import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { SCRIPT_LOCKDOWN } from './scriptLockdown';

// In a thread of its own: the lockdown cannot be undone.
it('leaves a script no way to the network or to building code from text', async () => {
  const probe = `${SCRIPT_LOCKDOWN}
const tries = {
  fetch: () => fetch('http://x'), eval: () => eval('1'), Function: () => new Function('return 1')(),
  viaFunction: () => (() => {}).constructor('return 1')(), viaAsync: () => (async () => {}).constructor('return 1')(),
  viaGenerator: () => (function* () {}).constructor('return 1')(), viaMethod: () => [].map.constructor('return 1')(), viaClass: () => (class {}).constructor('return 1')(),
};
const open = Object.keys(tries).filter((name) => { try { tries[name](); return true; } catch { return false; } });
const { parentPort } = await import('node:worker_threads');
parentPort.postMessage({ open, works: [1, 2].map((n) => n * 2).join() });`;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(probe)}`));
  const result = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
  await worker.terminate();
  expect(result).toEqual({ open: [], works: '2,4' });
});
