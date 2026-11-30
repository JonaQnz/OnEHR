'use strict';

// Release-split assessment documentation tests.
//
// The assessment decides which monorepo packages could become their own
// repositories/releases. Its facts are code-level, so these tests re-check the
// blocker facts it relies on: a moved package, a removed source alias or a new
// workspace dependency invalidates the decision and must force a re-assessment.
//
// They only read text files with `fs`, so they work in a pipeline checkout
// without .git (no git, no network, no build).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const ADR_PATH = 'docs/architecture/release-split-assessment.md';
const REASSESS = `changed - re-assess ${ADR_PATH}`;

const CANDIDATES = [
  'packages/react-form-builder2',
  'packages/formbuilder-plugin-clinical-scores',
  'packages/example-n8n-plugin',
  'packages/formbuilder-plugin-hapi-terminology',
  'packages/openehr-architect-mcp',
];

const CRITERIA = [
  'Nutzerkreis',
  'Verantwortlichkeit',
  'Release-Takt',
  'Aufwand',
  'Eigenständiger Build',
  'Stabiler Einstieg',
  'Relative Quellpfade',
];

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function sectionOf(adr, candidate) {
  const heading = `## ${candidate}`;
  const start = adr.indexOf(heading);
  if (start < 0) {
    return null;
  }
  const next = adr.indexOf('\n## ', start + heading.length);
  return next < 0 ? adr.slice(start) : adr.slice(start, next);
}

test('release-split ADR covers every candidate with all criteria and a decision', () => {
  const adr = read(ADR_PATH);

  assert.ok(
    adr.includes('# Release-Split-Bewertung'),
    `${ADR_PATH} must have the title # Release-Split-Bewertung - re-assess`,
  );

  for (const candidate of CANDIDATES) {
    const section = sectionOf(adr, candidate);
    assert.ok(
      section !== null,
      `${ADR_PATH} must have a section ## ${candidate} - ${REASSESS}`,
    );

    for (const criterion of CRITERIA) {
      assert.ok(
        section.includes(`**${criterion}:**`),
        `section ${candidate} must state **${criterion}:** - ${REASSESS}`,
      );
    }

    assert.ok(
      section.includes('**Entscheidung:**'),
      `section ${candidate} must state **Entscheidung:** - ${REASSESS}`,
    );
    assert.ok(
      section.includes('**Neubewertung wenn:**'),
      `section ${candidate} must state **Neubewertung wenn:** - ${REASSESS}`,
    );
  }
});

test('every assessed package still exists in the monorepo', () => {
  for (const candidate of CANDIDATES) {
    const manifest = path.join(ROOT, candidate, 'package.json');
    assert.ok(
      fs.existsSync(manifest),
      `${candidate}/package.json missing - ${REASSESS}`,
    );
  }
});

test('web still consumes clinical scores and react-form-builder2 from source', () => {
  const viteConfig = read('apps/web/vite.config.ts');
  assert.ok(
    viteConfig.includes('../../packages/formbuilder-plugin-clinical-scores/src'),
    `apps/web/vite.config.ts no longer aliases clinical-scores src - ${REASSESS}`,
  );

  // The relative source import lives in designerLocale.ts (FormBuilder.tsx
  // imports the bare package name).
  const designerLocale = read('apps/web/src/designer/designerLocale.ts');
  assert.ok(
    designerLocale.includes('packages/react-form-builder2/src/'),
    `apps/web/src/designer/designerLocale.ts no longer imports react-form-builder2 source - ${REASSESS}`,
  );
});

test('openehr-architect-mcp stays free of workspace dependencies', () => {
  const manifest = JSON.parse(
    read('packages/openehr-architect-mcp/package.json'),
  );
  const dependencies = Object.keys(manifest.dependencies || {});

  for (const workspaceDependency of ['core', 'plugin-api', 'openehr-engine']) {
    assert.ok(
      !dependencies.includes(workspaceDependency),
      `openehr-architect-mcp gained workspace dependency ${workspaceDependency} - ${REASSESS}`,
    );
  }
});

test('current-state.md links the release-split assessment', () => {
  const currentState = read('docs/architecture/current-state.md');
  assert.ok(
    currentState.includes('release-split-assessment.md'),
    `docs/architecture/current-state.md must link ${ADR_PATH} - ${REASSESS}`,
  );
});
