import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';

// jsdom has no Worker. This runs the real script worker, bundled by the
// project's own Vite config, in a Node thread of its own - like the browser,
// where a script loses fetch, eval and the like for its whole thread.

const web = resolve(__dirname, '../..');
const outDir = mkdtempSync(join(tmpdir(), 'script-worker-'));
const bundled = new Map<string, string>();

// What a browser worker has and a Node thread does not.
const prelude = `
import { parentPort } from 'node:worker_threads';
globalThis.self = globalThis;
globalThis.postMessage = (message) => parentPort.postMessage(message);
globalThis.close = () => parentPort.close();
globalThis.Blob = class { constructor(parts) { this.source = parts.join(''); } };
URL.createObjectURL = (blob) => 'data:text/javascript;base64,' + Buffer.from(blob.source).toString('base64');
URL.revokeObjectURL = () => {};
parentPort.on('message', (data) => globalThis.onmessage?.({ data }));
`;

function bundle(url: URL): string {
  const name = basename(url.pathname, '.ts');
  const existing = bundled.get(name);
  if (existing) return existing;
  // A process of its own: esbuild refuses to run inside jsdom.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { build } from 'vite';
    await build({ logLevel: 'error', publicDir: false, build: {
      outDir: ${JSON.stringify(outDir)}, emptyOutDir: false, minify: false, target: 'esnext',
      lib: { entry: 'src/scripting/runtime/${name}.ts', formats: ['es'], fileName: () => '${name}.js' },
    } });
  `], { cwd: web, stdio: ['ignore', 'ignore', 'inherit'] });
  const file = join(outDir, `${name}.mjs`);
  writeFileSync(file, prelude + readFileSync(join(outDir, `${name}.js`), 'utf8'));
  bundled.set(name, file);
  return file;
}

export class ScriptWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private readonly thread: NodeWorker;

  constructor(url: URL) {
    this.thread = new NodeWorker(bundle(url));
    this.thread.on('message', (data) => this.onmessage?.({ data } as MessageEvent));
    this.thread.on('error', (error: Error) => this.onerror?.({ message: error.message } as ErrorEvent));
  }

  postMessage(message: unknown): void { this.thread.postMessage(message); }
  terminate(): void { void this.thread.terminate(); }
}
