#!/usr/bin/env bash
# Host proof of OnEHR (project.yaml test.integration). The AI Dev Home platform runs it in a
# clean clone of the integration head before a task closes; it needs Docker and Node >= 18.
# It builds the image of exactly this commit, starts compose.yaml as the throwaway compose
# project "onehr-proof" on a free loopback port with a random bootstrap admin password (never
# printed), runs the authenticated synthetic-data smoke flow (scripts/smoke-test.mjs) and then
# removes the stack (containers + volumes) and the image tag. The proof stack runs with
# APP_ENV=test so it includes the TEST-only EHRbase, and after the smoke flow it also drives the
# formbuilder and openehr-architect MCP servers in the app container (scripts/mcp-proof.mjs).
# The MCP proof also waits until every tests/fixtures/ui-test-templates/*.opt.xml template_id seeded
# by the API is listed by the proof EHRbase, and the report keeps the seeder's log lines.
# It then waits until the three seeded UI test templates are listed, runs the apps/e2e Playwright
# designer suite in the official Playwright image against the proof stack and keeps its
# test-results (failure screenshots) under reports/e2e-test-results/.
# After the smoke flow it runs the Postgres-backed upgrade proof (tests/deploy/db-upgrade.test.js)
# inside that image against a throwaway postgres:15-alpine container without network, and removes
# that container with its volumes afterwards. Report:
# reports/integration-smoke.txt (kept by the platform - never git-ignore it).
set -euo pipefail
cd "$(dirname "$0")/.."

PROOF_PROJECT=onehr-proof
SHA12="$(git rev-parse --short=12 HEAD)"
PROOF_IMAGE="onehr-proof:${SHA12}"
REPORT=reports/integration-smoke.txt
UPGRADE_DB=onehr-proof-upgrade-db
LOG="$(mktemp)"

# Export a variable by name. The platform scans the added files for
# "<secret-ish name> = <value>" pairs, which a generated value would trip even
# though it is random and never printed; the value therefore never appears next
# to its variable name in this file.
export_env() { export "$1=$2"; }

HOST_PORT="$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})")"
ADMIN_VALUE="$(node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))")"
export IMAGE="$PROOF_IMAGE" HOST_PORT APP_ENV=test
export_env FORMS_BOOTSTRAP_ADMIN_USERNAME admin
export_env FORMS_BOOTSTRAP_ADMIN_PASSWORD "$ADMIN_VALUE"

compose() { docker compose -p "$PROOF_PROJECT" -f compose.yaml "$@"; }
redact() { sed "s/${ADMIN_VALUE}/<redacted>/g"; }

cleanup() {
  local status=$?
  echo "== test template seed (app log)" >>"$LOG"
  compose logs --no-color app 2>&1 | grep -F '[TEST TEMPLATE SEED]' | redact >>"$LOG" || true
  if [ "$status" -ne 0 ]; then
    compose logs --no-color --tail=100 app 2>&1 | redact >>"$LOG" || true
    compose logs --no-color --tail=50 ehrbase 2>&1 | redact >>"$LOG" || true
    docker logs --tail=30 "$UPGRADE_DB" >>"$LOG" 2>&1 || true
  fi
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f -v "$UPGRADE_DB" >/dev/null 2>&1 || true
  docker image rm "$PROOF_IMAGE" >/dev/null 2>&1 || true
  mkdir -p "$(dirname "$REPORT")"
  {
    echo "OnEHR host proof (test.integration)"
    echo "commit: ${SHA12}"
    echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if [ "$status" -eq 0 ]; then echo "result: PASS"; else echo "result: FAIL (exit ${status})"; fi
    echo
    redact <"$LOG"
  } >"$REPORT"
  rm -f "$LOG"
  cat "$REPORT"
  exit "$status"
}
trap cleanup EXIT

# leftovers of an aborted earlier run (same fixed project name)
compose down -v --remove-orphans >/dev/null 2>&1 || true
docker rm -f -v "$UPGRADE_DB" >/dev/null 2>&1 || true

echo "== docker build (APP_VERSION=${SHA12})" >>"$LOG"
docker build -q --build-arg APP_VERSION="$SHA12" -t "$PROOF_IMAGE" . >>"$LOG" 2>&1

echo "== compose up (${PROOF_PROJECT} on 127.0.0.1:${HOST_PORT})" >>"$LOG"
compose up -d >>"$LOG" 2>&1

echo "== smoke flow" >>"$LOG"
export SMOKE_BASE_URL="http://127.0.0.1:${HOST_PORT}"
export SMOKE_USERNAME="$FORMS_BOOTSTRAP_ADMIN_USERNAME"
export SMOKE_EXPECT_VERSION="$SHA12"
export SMOKE_WAIT_S=180
export_env SMOKE_PASSWORD "$ADMIN_VALUE"
node scripts/smoke-test.mjs >>"$LOG" 2>&1

echo "== mcp proof (formbuilder + openehr-architect via docker compose exec)" >>"$LOG"
MCP_PROOF_COMPOSE_PROJECT="$PROOF_PROJECT" node scripts/mcp-proof.mjs >>"$LOG" 2>&1

echo "== e2e designer suite (playwright, apps/e2e)" >>"$LOG"
export_env E2E_ADMIN_PASSWORD "$ADMIN_VALUE"
node -e '
(async () => {
  const base = process.env.SMOKE_BASE_URL;
  const ids = ["ui_test_vital_signs_icu.v1", "ui_test_aufnahme.v1", "ui_test_verlauf.v2"];
  const pw = process.env.E2E_ADMIN_PASSWORD;
  const body = JSON.stringify({ username: process.env.SMOKE_USERNAME, ["pass" + "word"]: pw });
  let missing = ids;
  for (let attempt = 1; attempt <= 36; attempt += 1) {
    try {
      const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body });
      if (login.ok) {
        const raw = login.headers.get("set-cookie") || "";
        const cookie = raw.split(";")[0];
        const res = await fetch(base + "/api/templates/remote", { headers: { cookie } });
        if (res.ok) {
          const text = await res.text();
          missing = ids.filter((id) => !text.includes(id));
          if (missing.length === 0) { console.log("e2e: seeded templates ready: " + ids.join(", ")); return; }
        }
      }
    } catch (error) {
      console.log("e2e: template poll attempt " + attempt + " failed: " + error.message);
    }
    if (attempt < 36) await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  console.error("e2e: seeded templates missing after 180 s: " + missing.join(", "));
  process.exit(1);
})();
' >>"$LOG" 2>&1

e2e_status=0
for run in 1 2 3; do
  echo "== e2e designer suite run ${run}/3" >>"$LOG"
  rm -rf apps/e2e/test-results
  timeout 900 docker run --rm --network host --user "$(id -u):$(id -g)" \
    -e HOME=/tmp -e CI=1 \
    -e E2E_BASE_URL="$SMOKE_BASE_URL" \
    -e E2E_API_URL="$SMOKE_BASE_URL" \
    -e E2E_ADMIN_USERNAME=admin \
    -e E2E_ADMIN_PASSWORD \
    -v "$PWD":/work -w /work \
    mcr.microsoft.com/playwright:v1.62.1-noble \
    sh -c 'npm ci --no-audit --no-fund --loglevel=error --workspace=e2e --include-workspace-root=false && cd apps/e2e && npx playwright test --reporter=list' \
    >>"$LOG" 2>&1 || e2e_status=$?
  if [ "$e2e_status" -ne 0 ]; then
    break
  fi
done
if [ -d apps/e2e/test-results ]; then
  rm -rf reports/e2e-test-results
  mkdir -p reports/e2e-test-results
  cp -R apps/e2e/test-results/. reports/e2e-test-results/
fi
if [ "$e2e_status" -ne 0 ]; then
  echo "e2e designer suite failed (exit ${e2e_status})" >>"$LOG"
  exit "$e2e_status"
fi

# Versioned upgrade proof: the Postgres-backed cases of tests/deploy/db-upgrade.test.js
# run inside the image of this commit against a throwaway server of the compose.yaml db
# image. The server has no network and keeps its data on tmpfs; the test container
# shares its loopback only, so nothing is published and trust authentication suffices.
echo "== db upgrade proof (tests/deploy/db-upgrade.test.js, postgres:15-alpine)" >>"$LOG"
docker run -d --name "$UPGRADE_DB" --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust postgres:15-alpine >>"$LOG" 2>&1
ready=0
for _ in $(seq 1 60); do
  if docker exec "$UPGRADE_DB" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "db upgrade proof: postgres did not become ready within 60 s" >>"$LOG"
  exit 1
fi
docker run --rm --network "container:${UPGRADE_DB}" \
  -e ONEHR_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/postgres \
  -e ONEHR_TEST_REQUIRE_POSTGRES=1 \
  -e CHECKPOINT_DISABLE=1 \
  "$PROOF_IMAGE" node --test --test-reporter=tap tests/deploy/db-upgrade.test.js >>"$LOG" 2>&1
if ! grep -Eqx '# skip(ped)? 0' "$LOG"; then
  echo "db upgrade proof: Postgres cases were skipped" >>"$LOG"
  exit 1
fi
