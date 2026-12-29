/**
 * Creates the packages and the patients of the demo. Same steps as
 * examples/bundles/quellen:
 *
 *   node examples/demo/quellen opt
 *   node examples/demo/quellen webtemplates http://127.0.0.1:58182/ehrbase/rest/openehr/v1
 *   node examples/demo/quellen
 */
const { readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { main, stableId } = require('../../bundles/quellen');
const { openScript } = require('../../../tests/deploy/basis-script-runner');
const { pakete } = require('./modelle');
const patienten = require('./patienten');

const root = resolve(__dirname, '../../..');
/** Every package the demo installs, in this order. The last two show what the others contain. */
const PACKAGES = {
  vitalzeichen: 'examples/bundles/vitalzeichen/vitalzeichen.json',
  schmerz: 'examples/bundles/schmerz/schmerz.json',
  pflegeassessment: 'examples/bundles/pflegeassessment/pflegeassessment.json',
  sozialanamnese: 'examples/bundles/sozialanamnese/sozialanamnese.json',
  mobilitaet: 'examples/bundles/mobilitaet/mobilitaet.json',
  demo_labor: 'examples/demo/pakete/labor/demo_labor.json',
  demo_aufnahme: 'examples/demo/pakete/aufnahme/demo_aufnahme.json',
  demo_cockpit: 'examples/demo/pakete/cockpit/demo_cockpit.json',
};

const isEmpty = (value) => value === null || value === undefined || value === ''
  || (typeof value === 'object' && !Array.isArray(value) && [value.magnitude, value.numerator].every((part) => part === null || part === undefined));

/** Fills in one section like the browser does and keeps what was entered or calculated. */
function fill(section, values) {
  if (!section.definition.formScript?.compiled) return values;
  const script = openScript(section.definition);
  script.enter(values);
  const problems = script.problems();
  if (problems.length) throw new Error(`${section.name}: ${problems.join(' ')}`);
  return Object.fromEntries(Object.entries(script.values).filter(([, value]) => !isEmpty(value)));
}

function buildPatients() {
  const bundles = Object.fromEntries(Object.entries(PACKAGES).map(([slug, file]) => [slug, JSON.parse(readFileSync(join(root, file), 'utf8'))]));
  const patients = patienten.map(({ documents, ...person }) => ({ ...person, documents: documents.map(({ form, parts }, index) => {
    const { content } = bundles[form];
    const host = content.forms.find((entry) => entry.isComposition);
    const blocks = host.definition.extensions['watehr.composition'].pages.flatMap((page) => page.blocks);
    return { key: `${person.patientId}/${index + 1}`, form, parts: parts.map(({ section, values }) => {
      const [slug, key] = section.split('.');
      const id = stableId(slug, 'section.' + key);
      const block = blocks.find((entry) => entry.type === 'form' && entry.formId === id);
      if (!block) throw new Error(`${person.patientId}: ${form} has no section ${section}`);
      return { block: block.id, values: fill(content.forms.find((entry) => entry.id === id), values) };
    }) };
  }) }));
  return JSON.stringify({ packages: PACKAGES, patients }, null, 1) + '\n';
}

module.exports = { pakete, PACKAGES, buildPatients };
if (require.main === module) {
  const args = process.argv.slice(2);
  main(args, pakete)
    .then(() => { if (!args.length) writeFileSync(resolve(__dirname, '../patienten.json'), buildPatients()); })
    .catch((error) => { console.error(error); process.exitCode = 1; });
}
