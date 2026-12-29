#!/usr/bin/env node
// Tiny stdio MCP server for tests/deploy/mcp-proof.test.js. It intentionally
// writes a non-JSON line to stdout first, so the client has to skip it.
process.stdout.write('fake-mcp-server: starting (non-JSON log line)\n');

const tools = [
  { name: 'echo', description: 'Echo arguments as JSON text', inputSchema: { type: 'object' } },
  { name: 'fail', description: 'Always fail', inputSchema: { type: 'object' } },
];

let buffer = '';
process.stdin.setEncoding('utf8');

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message) {
  if (!message || typeof message !== 'object') return;
  if (message.id === undefined || message.id === null) return; // notification
  const { id, method, params } = message;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp-server', version: '1' },
      },
    });
    return;
  }

  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    if (name === 'echo') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify((params && params.arguments) || {}) }],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: `Unknown tool: ${String(name)}` },
    });
    return;
  }

  send({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` },
  });
}

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    handle(message);
  }
});

process.stdin.on('end', () => process.exit(0));
