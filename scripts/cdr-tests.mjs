#!/usr/bin/env node
/**
 * Runs every test that needs a real clinical data repository, a terminology server and
 * PostgreSQL - the same way on a developer machine and in .github/workflows/cdr.yml.
 *
 *   npm run test:cdr                       EHRbase 2.38.0
 *   npm run test:cdr -- --ehrbase 2.30.0   another version
 *   npm run test:cdr -- --only rm-types    suites whose file name contains the text
 *   npm run test:cdr -- --keep             leave the containers running afterwards
 *   npm run test:cdr -- --publish          write docs/testing/results.md from the reports so far
 *
 * The containers belong to a compose project of their own, listen on the loopback interface only
 * and are removed with their data at the end. No existing database or EHRbase is touched.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORTS = join(ROOT, 'reports', 'cdr');
const RESULTS = join(ROOT, 'docs', 'testing', 'results.md');
const EHRBASE = 'http://127.0.0.1:18082/ehrbase/rest/openehr/v1';
const FHIR = 'http://127.0.0.1:18083/fhir';
const POSTGRES = 'postgresql://postgres@127.0.0.1:15482';

/**
 * Suites of one lane share templates and run one after the other: EHRbase answers 500 when the
 * same template reaches it twice at the same moment. The lanes run side by side.
 */
const LANES = [
  [
    ['Saving new and changed documents', 'apps/api/tests/integration/ehrbase-clinical-save.test.js'],
    ['Forms made of several sections', 'apps/api/tests/integration/composition-save-plan.test.js'],
    ['Forms with scripts and codes', 'apps/api/tests/integration/test-forms.test.js'],
    ['Document of a filled-in form', 'tests/integration/form-instance.test.js'],
  ],
  [
    ['Clinical example "Stationäre Aufnahme"', 'tests/integration/admission-package.test.js'],
    ['Basic packages', 'tests/integration/basis-packages.test.js'],
    ['History packages', 'apps/api/tests/integration/basis-bundles.test.js'],
  ],
  [
    ['openEHR data types', 'tests/integration/rm-types.test.js'],
    ['Drinking and sleep diaries', 'apps/api/tests/integration/diary-bundles.test.js'],
    ['Mobility package', 'apps/api/tests/integration/mobilitaet-bundle.test.js'],
    ['Import into the terminology server', 'packages/formbuilder-plugin-hapi-terminology/tests/import.integration.test.js'],
    ['Two people editing at once', 'apps/api/tests/integration/form-concurrency.test.js'],
    ['Identity of a form', 'apps/api/tests/integration/form-identity.test.js'],
  ],
];

const args = process.argv.slice(2);
const option = (name) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const version = option('--ehrbase') || '2.38.0';
const only = option('--only');
const project = 'onehr-cdr-' + version.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
const environment = { ...process.env, EHRBASE_TEST_VERSION: version };

const compose = (...command) => ['compose', '-p', project, '-f', 'docker-compose.ehrbase-test.yml', '-f', 'tests/fixtures/hub-stack.yml', '--profile', 'terminology', ...command];
function must(command, parameters, extra = {}) {
  const result = spawnSync(command, parameters, { cwd: ROOT, encoding: 'utf8', env: { ...environment, ...extra } });
  if (result.status !== 0) throw new Error(`${command} ${parameters.join(' ')}\n${result.stderr || result.stdout || result.error}`);
  return result.stdout.trim();
}
async function ready(name, url, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    if (await fetch(url, { signal: AbortSignal.timeout(5000) }).then((response) => response.ok, () => false)) return;
    await new Promise((next) => setTimeout(next, 1000));
  }
  throw new Error(`${name} did not answer within ${seconds} s (${url})`);
}

function runSuite([title, file], index) {
  const name = file.split('/').pop().replace(/(\.integration)?\.test\.js$/, '');
  const database = 'suite_' + index;
  must('docker', compose('exec', '-T', 'hub-db', 'createdb', '-U', 'postgres', '-T', 'hub_test', database));
  const lines = join(REPORTS, `${version}-${name}.ndjson`);
  const log = join(REPORTS, `${version}-${name}.log`);
  const output = openSync(log, 'w');
  const started = Date.now();
  // One database connection: code that asks for a second one inside a transaction waits for itself. With
  // more of them this only shows on small servers, when several people save at the same moment.
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--require', './apps/api/tests/support/german.js', '--test', '--test-concurrency=1', '--test-reporter=./tests/integration/reporter.js', `--test-reporter-destination=${lines}`, '--test-reporter=spec', '--test-reporter-destination=stdout', file], {
      cwd: ROOT, stdio: ['ignore', output, output],
      env: {
        ...environment, EHRBASE_TEST_URL: EHRBASE, TERMINOLOGY_TEST_URL: FHIR, HAPI_TEST_URL: FHIR, FORMS_TEST_DATABASE_URL: `${POSTGRES}/${database}?connection_limit=1`,
        HUB_BASICS: '1', HUB_DIARIES: '1', HUB_TEST: '1', FORM_CONCURRENCY_TEST: '1', BASIS_PACKAGES: '1', ADMISSION_PACKAGE: '1', RM_TYPES: '1',
      },
    });
    child.on('close', (code) => {
      closeSync(output);
      const tests = existsSync(lines) ? readFileSync(lines, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
      rmSync(lines, { force: true });
      // A file that crashed, or whose tests were all skipped, has proved nothing.
      const ok = code === 0 && tests.some((entry) => entry.status === 'passed');
      console.log(`${ok ? 'ok    ' : 'FAILED'} ${title} (${tests.filter((entry) => entry.status === 'passed').length} passed, ${Math.round((Date.now() - started) / 1000)} s)`);
      if (!ok) console.log(readFileSync(log, 'utf8').split('\n').slice(-120).join('\n'));
      done({ title, file, ok, seconds: Math.round((Date.now() - started) / 1000), tests });
    });
  });
}

const count = (suite, status) => suite.tests.filter((entry) => entry.status === status).length;
/** The part of a report both the job summary and docs/testing/results.md show. */
function table({ suites }) {
  const rows = suites.map((suite) => `| ${suite.ok ? '✅' : '❌'} | [${suite.title}](../../${suite.file}) | ${count(suite, 'passed')} | ${count(suite, 'failed')} | ${count(suite, 'skipped')} | ${suite.seconds} s |`);
  return ['| | Suite | Passed | Failed | Skipped | Time |', '| --- | --- | ---: | ---: | ---: | ---: |', ...rows].join('\n');
}
const names = (suite) => suite.tests.map((entry) => `${'  '.repeat(entry.depth)}- ${entry.status === 'passed' ? '' : entry.status === 'failed' ? '**failed:** ' : 'skipped: '}${entry.name.replace(/[<|]/g, '\\$&')}`).join('\n');

function publish() {
  const reports = readdirSync(REPORTS).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(REPORTS, name), 'utf8')))
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  if (!reports.length) throw new Error('No report yet. Run npm run test:cdr first.');
  writeFileSync(RESULTS, `# Test results against real systems

Written by \`npm run test:cdr -- --publish\` from the last run on a developer machine. Do not edit by hand.

Every run starts empty containers with EHRbase, PostgreSQL and HAPI FHIR, stores documents through onEHR and reads them back
from EHRbase. The workflow [CDR integration](https://github.com/JonaQnz/OnEHR/actions/workflows/cdr.yml) runs the same suites for
every push to \`main\` and \`develop\` and every pull request, and shows the result on the page of each run.

What the suites need and how to run them: [EHRbase integration tests](ehrbase-integration.md).

${reports.map((report) => `## ${report.cdr} ${report.version}

${report.date} · commit \`${report.commit}\`${report.changed ? ' plus changes not committed at the time' : ''} · Node.js ${report.node}

${table(report)}
`).join('\n')}
## What the suites check

The names come from the tests, here from the run against ${reports[0].cdr} ${reports[0].version}.

${reports[0].suites.map((suite) => `### ${suite.title}\n\n${names(suite)}\n`).join('\n')}`);
  console.log('Written: docs/testing/results.md');
}

async function main() {
  if (args.includes('--publish')) return publish();
  mkdirSync(REPORTS, { recursive: true });
  const remove = () => spawnSync('docker', compose('down', '-v', '--remove-orphans'), { cwd: ROOT, env: environment, stdio: 'ignore' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { remove(); process.exit(130); });
  const lanes = LANES.map((lane) => lane.filter(([, file]) => !only || file.includes(only))).filter((lane) => lane.length);
  if (!lanes.length) throw new Error(`No suite matches "${only}".`);
  try {
    remove();
    console.log(`Starting EHRbase ${version}, HAPI FHIR and PostgreSQL …`);
    must('docker', compose('up', '-d', '--quiet-pull'));
    await ready('EHRbase', `${EHRBASE}/definition/template/adl1.4`, 180);
    must(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', 'apps/api/prisma/schema.prisma'], { DATABASE_URL: `${POSTGRES}/hub_test` });
    await ready('HAPI FHIR', `${FHIR}/metadata`, 240);
    // The first request creates the user in a new EHRbase; several first requests at once end in 409.
    await fetch(`${EHRBASE}/ehr`, { method: 'POST' });
    let index = 0;
    const suites = (await Promise.all(lanes.map(async (lane) => {
      const results = [];
      for (const suite of lane) results.push(await runSuite(suite, ++index));
      return results;
    }))).flat();
    const git = (...parameters) => spawnSync('git', parameters, { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() || '';
    const report = { cdr: 'EHRbase', version, date: new Date().toISOString().slice(0, 10), commit: git('rev-parse', '--short', 'HEAD'), changed: git('status', '--porcelain') !== '', node: process.versions.node, suites };
    if (!only) writeFileSync(join(REPORTS, `ehrbase-${version}.json`), JSON.stringify(report, null, 2) + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) {
      const source = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/blob/${process.env.GITHUB_SHA}/`;
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## EHRbase ${version}\n\n${table(report).replaceAll('](../../', '](' + source)}\n\n<details><summary>Every check</summary>\n\n${suites.map((suite) => `**${suite.title}**\n\n${names(suite)}`).join('\n\n')}\n\n</details>\n`);
    }
    if (suites.some((suite) => !suite.ok)) process.exitCode = 1;
  } finally {
    if (args.includes('--keep')) console.log(`Containers left running. Remove them with: docker compose -p ${project} down -v`);
    else remove();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
