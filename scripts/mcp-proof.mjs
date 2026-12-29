#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function runMcpSession(argv, calls, { timeoutMs = 120000 } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new TypeError('runMcpSession: argv must be a non-empty array');
  }
  const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let nextId = 1;
  let stdoutBuffer = '';
  let stderr = '';
  let aborted = false;
  let exited = false;
  let failure = null;
  let timer = null;

  const abort = (error) => {
    if (aborted) return;
    aborted = true;
    failure = error;
    if (timer) clearTimeout(timer);
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  };

  timer = setTimeout(() => {
    abort(new Error(`MCP session timed out after ${timeoutMs} ms`));
  }, timeoutMs);

  child.on('error', (error) => {
    abort(new Error(`Failed to start ${argv[0]}: ${error.message}`));
  });
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});
  child.stdin.on('error', () => {});

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  child.on('close', (code, signal) => {
    exited = true;
    if (aborted) return;
    if (pending.size > 0) {
      const detail = stderr.trim() ? `: ${stderr.trim().slice(-300)}` : '';
      const how = signal ? `signal ${signal}` : `code ${code}`;
      abort(new Error(`MCP server exited early (${how})${detail}`));
    }
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let index;
    while ((index = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, index).trim();
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // ignore non-JSON lines
      }
      if (!message || typeof message !== 'object') continue;
      if (message.id === undefined || message.id === null) continue; // notification
      const entry = pending.get(message.id);
      if (!entry) continue;
      pending.delete(message.id);
      if (message.error) {
        const error = message.error;
        const detail =
          error && typeof error === 'object'
            ? `${error.code ?? ''} ${error.message ?? JSON.stringify(error)}`.trim()
            : String(error);
        entry.reject(new Error(`JSON-RPC error: ${detail}`));
      } else {
        entry.resolve(message.result);
      }
    }
  });

  const write = (message) => {
    if (aborted) throw failure || new Error('MCP session aborted');
    if (exited) throw new Error('MCP server already exited');
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  const request = (method, params) =>
    new Promise((resolve, reject) => {
      if (aborted) {
        reject(failure || new Error('MCP session aborted'));
        return;
      }
      if (exited) {
        reject(new Error('MCP server already exited'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        const message = { jsonrpc: '2.0', id, method };
        if (params !== undefined) message.params = params;
        write(message);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });

  const notify = (method, params) => {
    const message = { jsonrpc: '2.0', method };
    if (params !== undefined) message.params = params;
    write(message);
  };

  try {
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'onehr-mcp-proof', version: '1' },
    });
    notify('notifications/initialized');
    const listed = await request('tools/list', {});
    const tools = Array.isArray(listed?.tools)
      ? listed.tools.map((tool) => tool?.name).filter((name) => typeof name === 'string')
      : [];
    const results = [];
    for (const call of calls || []) {
      results.push(
        await request('tools/call', {
          name: call.name,
          arguments: call.arguments ?? {},
        }),
      );
    }
    return { tools, results };
  } finally {
    aborted = true;
    if (timer) clearTimeout(timer);
    for (const entry of pending.values()) {
      entry.reject(new Error('MCP session closed'));
    }
    pending.clear();
    try {
      child.stdin.end();
    } catch {
      // already closed
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

export function seededTemplateIds(dir) {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.opt.xml'))
    .sort();
  return files.map((file) => {
    const xml = readFileSync(`${dir}/${file}`, 'utf8');
    const match = xml.match(/<template_id>\s*<value>([^<]+)<\/value>/);
    if (!match) {
      throw new Error(`seeded fixture without template_id: ${file}`);
    }
    return match[1].trim();
  });
}

export function missingTemplateIds(expected, listedText) {
  return expected.filter((id) => !String(listedText ?? '').includes(id));
}

export async function waitForSeededTemplates(listOnce, expected, { attempts = 24, delayMs = 5000 } = {}) {
  let text = '';
  let missing = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    text = await listOnce();
    missing = missingTemplateIds(expected, text);
    if (missing.length === 0) return text;
    if (attempt !== attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error(
    `architect: seeded templates missing after ${attempts} attempts: ${missing.join(', ')} (got ${preview(text) || 'empty result'})`,
  );
}

function resultText(result) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.content)) return '';
  return result.content
    .filter((item) => item && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n');
}

function preview(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  return value.length > 300 ? `${value.slice(0, 300)}...` : value;
}

function assertNoError(result, label) {
  if (!result || typeof result !== 'object') {
    throw new Error(`${label}: empty result`);
  }
  if (result.isError) {
    throw new Error(`${label}: tool returned isError: ${preview(resultText(result))}`);
  }
}

async function main() {
  const project = process.env.MCP_PROOF_COMPOSE_PROJECT;
  if (!project) {
    throw new Error('MCP_PROOF_COMPOSE_PROJECT is required');
  }
  const prefix = ['docker', 'compose', '-p', project, '-f', 'compose.yaml', 'exec', '-T'];
  const timeoutMs = 120000;

  const formbuilder = await runMcpSession(
    [
      ...prefix,
      '-e',
      'FORMBUILDER_API_URL=http://127.0.0.1:3001',
      'app',
      'node',
      'packages/mcp-server/dist/index.js',
    ],
    [{ name: 'list_forms', arguments: {} }],
    { timeoutMs },
  );
  if (!formbuilder.tools.includes('list_forms')) {
    throw new Error(
      `formbuilder: tools/list missing list_forms (got ${formbuilder.tools.join(', ') || 'none'})`,
    );
  }
  console.log(`mcp-proof: formbuilder tools/list ok (${formbuilder.tools.length} tools)`);
  assertNoError(formbuilder.results[0], 'formbuilder list_forms');
  console.log('mcp-proof: list_forms ok');

  const seedDir = fileURLToPath(new URL('../tests/fixtures/ui-test-templates/', import.meta.url));
  const seeded = seededTemplateIds(seedDir);
  if (seeded.length === 0) {
    throw new Error('architect: no seeded fixtures found');
  }
  const listOnce = async () => {
    const s = await runMcpSession(
      [...prefix, 'app', 'node', 'packages/openehr-architect-mcp/dist/index.js'],
      [{ name: 'list_ehrbase_templates', arguments: {} }],
      { timeoutMs },
    );
    assertNoError(s.results[0], 'architect list_ehrbase_templates (seeded)');
    return resultText(s.results[0]);
  };
  await waitForSeededTemplates(listOnce, seeded);
  for (const id of seeded) {
    console.log(`mcp-proof: seeded ${id} listed`);
  }

  const fixtureUrl = new URL(
    '../packages/openehr-engine/tests/fixtures/test_Diagnosis.v1.1.1.opt.xml',
    import.meta.url,
  );
  const optXml = readFileSync(fixtureUrl, 'utf8');
  const match = optXml.match(/<template_id>\s*<value>([^<]+)<\/value>/);
  if (!match) {
    throw new Error('architect: template_id not found in test_Diagnosis.v1.1.1.opt.xml');
  }
  const templateId = match[1].trim();

  const architect = await runMcpSession(
    [...prefix, 'app', 'node', 'packages/openehr-architect-mcp/dist/index.js'],
    [
      { name: 'list_ehrbase_templates', arguments: {} },
      { name: 'upload_ehrbase_template', arguments: { optXml } },
      { name: 'list_ehrbase_templates', arguments: {} },
    ],
    { timeoutMs },
  );
  assertNoError(architect.results[0], 'architect list_ehrbase_templates');
  console.log('mcp-proof: list_ehrbase_templates ok');
  assertNoError(architect.results[1], `architect upload_ehrbase_template ${templateId}`);
  console.log(`mcp-proof: upload ${templateId} ok`);
  assertNoError(architect.results[2], 'architect list_ehrbase_templates after upload');
  const listedText = resultText(architect.results[2]);
  if (!listedText.includes(templateId)) {
    throw new Error(
      `architect: uploaded template ${templateId} not listed (got ${preview(listedText) || 'empty result'})`,
    );
  }
  console.log('mcp-proof: template listed');
}

const invoked = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invoked) {
  main().catch((error) => {
    console.error(`mcp-proof: FAILED: ${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
