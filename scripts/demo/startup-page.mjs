#!/usr/bin/env node
// Runs a command and shows a waiting page on the app port meanwhile, so the
// browser that opens with a codespace never lands on an error page:
//
//   node scripts/demo/startup-page.mjs node scripts/db-upgrade.mjs apply …
//
// Exits with the status of the command. Everything below /api answers 503, so
// health checks see an app that is not ready yet. Used by docker-compose.demo.yml only.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const PAGE = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>OnEHR Demo</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f4f7f8;color:#17313a}
main{max-width:30rem;padding:2rem;text-align:center}i{display:block;width:2.5rem;height:2.5rem;margin:0 auto 1.5rem;border:4px solid #c9dade;border-top-color:#17778a;border-radius:50%;animation:r 1s linear infinite}
@keyframes r{to{transform:rotate(1turn)}}@media(prefers-reduced-motion:reduce){i{animation:none}}p{color:#4d656d}</style>
<main role="status"><i></i><h1>Die Demo startet …</h1><p>OnEHR richtet seine Datenbank ein. Die Seite lädt von selbst neu.</p>
<p lang="en">The demo is starting. This page reloads by itself.</p></main>
<script>setInterval(()=>fetch('/api/health/ready',{cache:'no-store'}).then(r=>{if(r.ok)location.reload()}).catch(()=>{}),1500)</script></html>`;

const [command, ...args] = process.argv.slice(2);
if (!command) { console.error('usage: startup-page.mjs <command> [arguments]'); process.exit(1); }

const server = createServer((request, response) => {
  const api = (request.url || '').startsWith('/api');
  response.writeHead(api ? 503 : 200, { 'Content-Type': api ? 'application/json' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
  response.end(api ? '{"status":"starting"}' : PAGE);
});
server.on('error', (error) => console.error('[DEMO] No waiting page:', error.message));
server.listen(Number(process.env.PORT) || 3001);

const child = spawn(command, args, { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
const finish = (code) => { server.close(() => process.exit(code)); server.closeAllConnections(); };
child.on('error', (error) => { console.error('[DEMO]', error.message); finish(1); });
child.on('exit', (code) => finish(code ?? 1));
