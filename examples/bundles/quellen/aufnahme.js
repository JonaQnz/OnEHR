/**
 * Builds the clinical example "Stationäre Aufnahme" from the packages next to it.
 * It adds no templates, queries or widgets of its own: every part keeps its id, so
 * installing the example beside the single packages reuses what is already there.
 *
 *   node examples/bundles/quellen/aufnahme.js      needs a built API (npm run build -w api)
 */
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const slug = 'aufnahme';
const version = '1.0.0';
const stamp = '2026-12-29T00:00:00.000Z';
const sources = ['allergien', 'medikation', 'sozialanamnese', 'vitalzeichen', 'schmerz', 'pflegeassessment'];
const about = {
  title: 'Stationäre Aufnahme', category: 'Aufnahme',
  description: 'Klinisches Beispiel vom Überblick bis zum Pflege-Assessment: Allergien, Medikation, Sozialanamnese, Vitalzeichen mit NEWS2, Schmerz, Barthel-Index und Sturzrisiko in einem Formular.',
  example: 'Den Beispielfall aus der Anleitung eintragen und absenden. Alle Dokumente werden gemeinsam in einer Contribution gespeichert.',
};
/** "+" adds an entry on demand, "?" may stay empty. */
const pages = [
  { id: 'ueberblick', title: 'Überblick', columns: 2, blocks: ['widget:NEWS2-Verlauf', 'widget:Sauerstoffsättigung (%)', 'widget:Allergien und Unverträglichkeiten · Verlauf', 'widget:Medikationsanamnese · Verlauf', 'widget:Schmerz · Einträge', 'widget:Vitalzeichen · Messungen'] },
  { id: 'anamnese', title: 'Anamnese', blocks: ['form:Reaktionsanamnese+', 'form:Medikationseintrag+', 'form:Wohnen und Versorgung?', 'form:Tabak und Alkohol?'] },
  { id: 'befund', title: 'Befund', blocks: ['form:Vitalzeichen mit NEWS2?', 'form:Schmerzen im Detail?'] },
  { id: 'pflege', title: 'Pflege', blocks: ['widget:Barthel-Index · Verlauf', 'form:Barthel-Index?', 'form:Sturzrisiko?'] },
];

function stableId(role) {
  const hash = createHash('sha256').update(`org.onehr.${slug}.${role}`).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}
const bundleOf = (name) => JSON.parse(readFileSync(join(root, name, name + '.json'), 'utf8'));
const idOf = (name) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function build() {
  const { exportFormBundle } = require(resolve(root, '../../apps/api/dist/services/formBundleService'));
  const contents = sources.map((name) => bundleOf(name).content);
  const all = (kind) => contents.flatMap((content) => content[kind]);
  const only = (list, what, name) => {
    const found = list.filter((entry) => entry.name === name);
    if (found.length !== 1) throw new Error(`${what} "${name}": ${found.length} found`);
    return found[0];
  };

  const queries = all('storedQueries').map((query) => ({ ...query, ehrbaseVersion: query.version, enabled: true }));
  const widgets = all('widgets').map((widget) => ({ ...widget, enabled: true, aqlFunctionId: queries.find((query) => query.key === widget.storedQuery).id }));
  const parts = all('forms').filter((form) => !form.isComposition);

  function block(spec) {
    const [, kind, name, mark] = spec.match(/^(form|widget):(.+?)([+?]?)$/);
    if (kind === 'form') {
      const form = only(parts, 'form', name);
      return { id: 'form-' + idOf(name), type: 'form', formId: form.id, title: name, mode: 'create', load: 'never', ...(mark === '+' ? { manualAdd: true } : { optional: true }) };
    }
    const widget = only(widgets, 'widget', name);
    const { display, valueColumn, labelColumn, timeColumn, limit, referenceRange } = widget.configuration;
    return { id: 'widget-' + idOf(name), type: 'data', widgetId: widget.id, title: name, display: display === 'table' ? 'list' : display === 'line' ? 'trend' : display,
      ...(display === 'line' && { chartType: 'line' }), valueColumn, ...(labelColumn && { labelColumn }), ...(timeColumn && { timeColumn }), limit, ...(referenceRange && { referenceRange }) };
  }
  const id = stableId('host');
  const host = { id, parent_id: id, name: about.title, version, status: 'published', canonical_json: {
    id, name: about.title, version, schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: { description: about.description },
    extensions: { 'watehr.composition': { schemaVersion: '1.0', pages: pages.map(({ blocks: specs, ...page }) => {
      const blocks = specs.map(block);
      return { ...page, blocks, layout: blocks.map((entry) => ({ id: 'layout-' + entry.id, element: 'block', blockId: entry.id })) };
    }) } },
    layout: { type: 'form', children: [] }, sourceTemplates: [],
  } };
  const forms = [host, ...parts.map((form) => ({ id: form.id, parent_id: form.lineageId, name: form.name, version: form.version, status: form.status, canonical_json: form.definition }))];
  const find = (list) => async (wanted) => list.find((entry) => entry.id === wanted) || null;
  const template = (name) => all('templates').find((entry) => entry.templateId === name);

  return exportFormBundle(host.id, {
    sourceInstance: () => 'onEHR', newId: () => stableId('bundle'), now: () => new Date(stamp),
    findForm: find(forms), findWidgetForm: find(forms), findWidget: find(widgets), findAqlFunction: find(queries),
    listStoredQueries: async () => queries.map((query) => ({ name: query.qualifiedName, q: query.query, version: query.version })),
    listCodeFunctionsInPackages: async () => [],
    getWebTemplate: async (name) => template(name).webTemplate, getTemplateOpt: async (name) => template(name).opt,
    getTerminologyProvider: () => ({ manage: {
      listTerminologies: async () => all('terminologies'),
      listConcepts: async (wanted) => all('terminologies').find((entry) => entry.terminologyId === (wanted.terminologyId || wanted)).concepts,
    } }),
    getScriptConnector: () => undefined,
  });
}

const serialize = (bundle) => JSON.stringify(bundle, null, 2) + '\n';
function card(bundle, raw) {
  const { manifest } = bundle;
  return { source: 'Mitgeliefert', packageId: 'org.onehr.' + slug, name: manifest.name, description: manifest.description, category: about.category,
    language: 'DE', license: 'MIT; internationale openEHR-Archetypen CC BY-SA', author: 'onEHR', version: manifest.version, lineage: manifest.source.lineageId,
    rootHash: manifest.items.find((item) => item.key === manifest.root).checksum, sha256: createHash('sha256').update(raw).digest('hex'), file: '', example: about.example };
}

module.exports = { slug, sources, build, card, serialize };
if (require.main === module) (async () => {
  mkdirSync(join(root, slug), { recursive: true });
  const bundle = await build();
  const raw = serialize(bundle);
  writeFileSync(join(root, slug, slug + '.json'), raw);
  writeFileSync(join(root, slug, 'card.json'), JSON.stringify(card(bundle, raw), null, 2) + '\n');
  console.log(slug, `${bundle.manifest.items.length} Bestandteile`, bundle.warnings);
})().catch((error) => { console.error(error); process.exitCode = 1; });
