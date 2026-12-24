#!/usr/bin/env bash
# Builds the onEHR formbuilder MCP server into ONE self-contained file,
# .opencode/mcp/formbuilder-mcp.mjs, that needs nothing but `node` on this Mac.
# The build runs in a throwaway Docker container, so the host's node_modules
# and package-lock.json stay untouched.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$ROOT/.opencode/mcp"
mkdir -p "$OUT"

echo "→ Baue MCP-Server im Container (dauert beim ersten Mal 1-3 Minuten) …"
docker run --rm \
  -v "$ROOT":/src:ro \
  -v "$OUT":/out \
  node:22-slim bash -ec '
    apt-get -qq update >/dev/null && apt-get -qq install -y rsync >/dev/null
    rsync -a --exclude node_modules --exclude .git --exclude data --exclude dist --exclude .opencode /src/ /w/
    cd /w
    npm ci --silent --no-audit --no-fund >/dev/null 2>&1
    npm run build --workspace=openehr-architect-mcp >/dev/null
    npm run build --workspace=formbuilder-mcp-server >/dev/null
    npm install -g esbuild@0.25 --silent --no-audit --no-fund >/dev/null 2>&1
    esbuild packages/mcp-server/dist/index.js \
      --bundle --platform=node --format=esm --target=node20 \
      --banner:js="import { createRequire as __cr } from \"module\"; const require = __cr(import.meta.url);" \
      --outfile=/out/formbuilder-mcp.mjs --log-level=warning
  '
echo "✓ $OUT/formbuilder-mcp.mjs"
