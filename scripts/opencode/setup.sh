#!/usr/bin/env bash
# One-time setup: OpenCode + onEHR MCP server for small, cheap models.
# Usage:  ./scripts/opencode/setup.sh        (safe to run again)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[33m!\033[0m %s\n' "$*"; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }

step "1/5 Voraussetzungen"
command -v node   >/dev/null || { warn "node fehlt (brew install node)"; exit 1; }
command -v docker >/dev/null || { warn "docker fehlt (Docker Desktop starten/installieren)"; exit 1; }
ok "node $(node -v), docker vorhanden"

step "2/5 OpenCode"
if command -v opencode >/dev/null; then
  ok "opencode $(opencode --version) ist installiert"
else
  if command -v brew >/dev/null; then brew install sst/tap/opencode; else npm install -g opencode-ai; fi
  ok "opencode $(opencode --version) installiert"
fi

step "3/5 onEHR MCP-Server bauen (.opencode/mcp/formbuilder-mcp.mjs)"
"$ROOT/scripts/opencode/build-mcp.sh"

step "4/5 Zugangsdaten für den Agenten (.env, wird nicht committet)"
touch .env
if grep -q '^FORMBUILDER_MCP_USERNAME=' .env && grep -q '^FORMBUILDER_MCP_PASSWORD=' .env; then
  ok "FORMBUILDER_MCP_USERNAME/PASSWORD stehen schon in .env"
else
  echo "Lege in onEHR unter Administration → Benutzer einen eigenen Benutzer an (z. B. 'opencode-agent',"
  echo "Rolle ADMIN - nur ADMIN darf Formulare bauen). Dann hier eintragen:"
  read -r -p "  Benutzername: " MCP_USER
  read -r -s -p "  Passwort: " MCP_PASS; echo
  { echo; echo "# OpenCode / onEHR MCP agent user"; echo "FORMBUILDER_MCP_USERNAME=$MCP_USER"; echo "FORMBUILDER_MCP_PASSWORD=$MCP_PASS"; } >> .env
  unset MCP_PASS
  ok "in .env gespeichert"
fi

step "5/5 Verbindung prüfen"
if curl -fsS -o /dev/null http://localhost:3001/api/health 2>/dev/null; then ok "onEHR-API auf :3001 erreichbar"; else warn "onEHR-API auf :3001 antwortet nicht - Docker-Stack starten"; fi
opencode mcp list 2>&1 | tail -4 || true

cat <<'TXT'

Fertig. Loslegen:
  opencode                                  # TUI, Agent "form-author" ist voreingestellt
  opencode run "Baue ein Formular 'Aufnahme' mit der Section Diagnose und einem Hinweistext"

Kostenloses Testmodell ist voreingestellt (opencode/deepseek-v4.1-flash-free).
Günstige OpenRouter-Modelle nutzen:
  opencode auth login                       # OpenRouter wählen, eigenen Key eingeben
  opencode -m openrouter/deepseek/deepseek-v4.1-flash
  opencode -m openrouter/qwen/qwen3.8-flash
Anleitung: docs/opencode.md
TXT
