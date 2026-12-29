/**
 * Creates the basic packages. Needs a built API (npm run build -w api).
 *
 *   node examples/bundles/quellen opt        writes the OPTs
 *   node examples/bundles/quellen webtemplates http://127.0.0.1:58182/ehrbase/rest/openehr/v1
 *                                            uploads them to a TEST EHRbase and stores its WebTemplates
 *   node examples/bundles/quellen            writes the packages and their Hub cards
 */
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { buildOpt } = require('./templates');
const { pakete } = require('./modelle');

const root = resolve(__dirname, '..');
const dist = resolve(root, '../../apps/api/dist');
const version = '1.0.0';
const stamp = '2026-12-25T00:00:00.000Z';
const dirOf = (paket) => paket.dir || join(root, paket.slug);
/** `templateDir`: a package may use the template of another one instead of its own. */
const fileOf = (paket, ending) => join(paket.templateDir || dirOf(paket), `${paket.template}.${ending}`);

/** Stable ids: importing a newer package updates the same forms. */
function stableId(slug, role) {
  const hash = createHash('sha256').update(`org.onehr.${slug}.${role}`).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

const itemsOf = (entry) => [...entry.items, ...(entry.state || []), ...(entry.protocol || [])]
  .flatMap((item) => (item.cluster ? item.items.map((child) => ({ ...child, cluster: item.cluster })) : [item]));

/** AQL path of every node a field can refer to. */
function pathsOf(paket) {
  const paths = { start: '/context/start_time' };
  for (const entry of paket.entries) {
    const base = `/content[${entry.archetype}]`;
    const event = entry.event && `${base}/data[${entry.history}]/events[${entry.event}]`;
    if (event) paths['time:' + entry.key] = event + '/time';
    const place = (items, prefix) => (items || []).forEach((item) => {
      if (item.cluster) place(item.items, `${prefix}/items[${item.cluster}]`);
      else paths[item.id] = `${prefix}/items[${item.at}]/value`;
      if (item.repeatable) paths['group:' + item.id] = `${prefix}/items[${item.cluster}]`;
    });
    place(entry.items, event ? `${event}/data[${entry.tree}]` : `${base}/data[${entry.tree}]`);
    place(entry.state, `${event}/state[${entry.stateTree}]`);
    place(entry.protocol, `${base}/protocol[${entry.protocolTree}]`);
  }
  return paths;
}

const TYPES = { text: 'input-text', memo: 'input-textarea', date: 'input-date-time', boolean: 'input-boolean', count: 'input-number', percent: 'input-proportion', quantity: 'input-quantity', coded: 'input-select', ordinal: 'input-ordinal' };
const RM = { text: 'DV_TEXT', memo: 'DV_TEXT', date: 'DV_DATE_TIME', boolean: 'DV_BOOLEAN', count: 'DV_COUNT', percent: 'DV_PROPORTION', quantity: 'DV_QUANTITY', coded: 'DV_CODED_TEXT', ordinal: 'DV_ORDINAL' };

/** Everything a package brings along: its forms, widgets and queries. */
function assemble(paket) {
  const { compileFormScript } = require(join(dist, 'scripting/formScriptCompiler'));
  const { parseWebTemplate } = require(join(dist, 'parsers/webTemplateParser'));
  const { slug } = paket;
  const wt = paket.template && JSON.parse(readFileSync(fileOf(paket, 'webtemplate.json'), 'utf8'));

  // What the WebTemplate says about a leaf: its FLAT path, units, limits, options.
  const flat = new Map(), leaves = new Map();
  const visit = (node, prefix) => {
    const path = prefix ? `${prefix}/${node.id}` : node.id;
    if (node.aqlPath && !flat.has(node.aqlPath)) flat.set(node.aqlPath, path);
    (node.children || []).forEach((child) => visit(child, path));
  };
  if (wt) {
    visit(wt.tree, '');
    const collect = (node) => { if (node.binding?.path && !node.children) leaves.set(node.binding.path, node); node.children?.forEach(collect); };
    collect(parseWebTemplate(wt).layout);
  }
  const paths = pathsOf(paket);
  const used = (paket.uses || []).map((other) => ({ paket: other, ...assemble(other) }));
  const items = new Map(paket.entries.flatMap(itemsOf).map((item) => [item.id, item]));
  const groups = new Map(paket.entries.flatMap((entry) => entry.items.filter((item) => item.cluster && item.repeatable).map((item) => [item.id, item])));

  function field(id, required) {
    const extra = { ...(paket.fields?.[id] || {}) };
    const ref = extra.ref || id;
    delete extra.ref;
    const item = items.get(id) || { type: 'date', label: extra.label };
    const path = paths[ref];
    if (!path || !flat.has(path)) throw new Error(`${slug}: ${id} is missing in the WebTemplate (${path})`);
    const leaf = leaves.get(path) || {};
    const rmType = RM[item.type];
    if (item.type === 'quantity' && !leaf.unitOptions?.length) throw new Error(`${slug}: ${id} has no unit`);
    return {
      type: TYPES[item.type], id, name: id, label: item.label, required: Boolean(required || item.required && items.has(id) && item.type === 'date'),
      binding: { path, flatPath: flat.get(path), rmType, templateAlias: slug },
      ...(item.type === 'memo' && { uiElement: 'TextArea' }),
      ...(item.ask && { type: 'input-select', uiElement: 'RadioButtons', options: [{ value: 'true', text: 'Ja' }, { value: 'false', text: 'Nein' }] }),
      ...(item.type === 'coded' && { options: leaf.options }),
      // The points help to choose. What is stored stays the wording of the template.
      ...(item.type === 'ordinal' && { options: leaf.options.map((option) => ({ ...option, rmValue: option.rmValue ?? option.text, text: `${option.text} (${option.ordinal})` })) }),
      ...(item.type === 'quantity' && { unitOptions: leaf.unitOptions, defaultValue: { magnitude: null, unit: leaf.unitOptions[0].unit } }),
      ...(item.type === 'percent' && { proportionType: leaf.proportionType }),
      ...(item.type === 'count' && leaf.numberRange && { numberRange: leaf.numberRange }),
      ...extra,
    };
  }
  const row = (ids, required) => ({ type: 'row', children: ids.map((id) => ({ type: 'column', spanLarge: 12 / ids.length, spanMedium: 12 / ids.length, spanSmall: 12, children: [field(id, required.includes(id))] })) });
  /** Rows the user adds, shown as a table. */
  const group = (id, required) => {
    const { label, items: columns } = groups.get(id);
    const path = paths['group:' + id];
    return { type: 'container', id, name: id, label, repeatable: true, repeatMin: 0, repeatMax: -1, displayMode: 'table',
      binding: { path, flatPath: flat.get(path), rmType: 'CLUSTER', templateAlias: slug }, children: columns.map((item) => field(item.id, required.includes(item.id))) };
  };
  const hidden = (entry) => ({ type: 'input-date-time', id: 'zeit_' + entry, name: 'zeit_' + entry, label: 'Messzeit ' + paket.entries.find((e) => e.key === entry).label, alwaysHidden: true,
    binding: { path: paths['time:' + entry], flatPath: flat.get(paths['time:' + entry]), rmType: 'DV_DATE_TIME', templateAlias: slug } });

  const form = (id, name, children, extensions = {}) => ({ id, parent_id: id, name, version, status: 'published',
    canonical_json: { id, name, version, schemaVersion: '1.0', revision: 0, bindings: {}, locales: {}, settings: { description: paket.description }, extensions,
      layout: { type: 'form', children }, sourceTemplates: children.length ? [{ id: paket.template, alias: slug, version, type: 'openEhrWebTemplate' }] : [] } });

  const sections = paket.sections.map((section) => {
    const required = section.required || [];
    const ids = [...section.rows, ...Object.values(section.details || {}).flat()].flat();
    const times = Object.entries(paket.times || {}).filter(([, sources]) => sources.some((id) => ids.includes(id))).map(([entry]) => entry);
    const result = form(stableId(slug, 'section.' + section.key), section.name, [
      ...section.rows.map((ids) => (groups.has(ids[0]) ? group(ids[0], required) : row(ids, required))),
      ...Object.entries(section.details || {}).map(([label, rows], index) => ({ type: 'container', id: 'details_' + index, label, collapsible: true, initiallyCollapsed: true, children: rows.map((ids) => row(ids, required)) })),
      ...(times.length ? [{ type: 'row', children: [{ type: 'column', spanLarge: 12, spanMedium: 12, spanSmall: 12, children: times.map(hidden) }] }] : []),
    ]);
    const source = (section.script || paket.script)?.(ids, paket.times);
    if (source) {
      const { document } = compileFormScript(result.canonical_json, source);
      if (document.diagnostics.length) throw new Error(`${slug}/${section.key}: ${JSON.stringify(document.diagnostics)}`);
      // A rebuild of the same version must not change its checksum.
      result.canonical_json.formScript = { ...document, compiledAt: stamp };
    }
    return [section.key, result];
  });
  /** `key` is a section of this package, `package.key` one of a package it uses. */
  const owner = (key) => (key.includes('.') ? used.find((entry) => entry.paket.slug === key.split('.')[0]) : { paket, widgets });
  const sectionId = (key) => (key.includes('.') ? stableId(key.split('.')[0], 'section.' + key.split('.')[1]) : stableId(slug, 'section.' + key));

  const queries = Object.entries(paket.queries).map(([name, query]) => ({ id: stableId(slug, 'aql.' + name), packageName: 'onehr_' + slug, name, description: `${paket.title}: ${name}`,
    query, ehrbaseVersion: version, parameters: { ehr_id: { type: 'string', required: true } }, autoload: false, enabled: true }));
  const widgets = paket.widgets.map((widget) => {
    const { key, name, query, opens, limit = 100, ...configuration } = widget;
    const timed = ['line', 'matrix'].includes(widget.display);
    return { id: stableId(slug, 'widget.' + key), name, enabled: true, aqlFunctionId: stableId(slug, 'aql.' + query),
      configuration: { ...configuration, ...(timed && { timeColumn: 'Zeitpunkt' }), limit, packageName: paket.title,
        ...(opens && { actions: { formId: sectionId(opens), referenceColumn: 'uid', open: true, edit: true } }) } };
  });

  function block(spec) {
    const [, kind, key, mark] = spec.match(/^(form|widget):((?:[a-z0-9_]+\.)?[a-z0-9]+)([+?]?)$/);
    const from = owner(key), name = key.split('.').pop();
    const id = `${kind}-${key.replace('.', '-')}`;
    if (kind === 'form') return { id, type: 'form', formId: sectionId(key), title: from.paket.sections.find((s) => s.key === name).name, mode: 'create', load: 'never',
      ...(mark === '+' ? { manualAdd: true } : { optional: true }) };
    const widget = from.widgets.find((w) => w.id === stableId(from.paket.slug, 'widget.' + name));
    const { display, valueColumn, labelColumn, timeColumn, limit, referenceRange } = widget.configuration;
    return { id, type: 'data', widgetId: widget.id, title: widget.name, display: display === 'table' ? 'list' : display === 'line' ? 'trend' : display,
      ...(display === 'line' && { chartType: 'line' }), valueColumn, ...(labelColumn && { labelColumn }), ...(timeColumn && { timeColumn }), limit, ...(referenceRange && { referenceRange }) };
  }
  const pages = paket.pages.map(({ id, title, description, columns = 1, blocks: specs }) => {
    const blocks = specs.map(block);
    return { id, title, ...(description && { description }), ...(columns > 1 && { columns }), blocks, layout: blocks.map((b) => ({ id: 'layout-' + b.id, element: 'block', blockId: b.id })) };
  });
  const host = form(stableId(slug, 'host'), paket.title, [], { 'watehr.composition': { schemaVersion: '1.0', pages } });
  return { host, forms: [...sections.map(([, section]) => section), host, ...used.flatMap((entry) => entry.forms)],
    widgets: [...widgets, ...used.flatMap((entry) => entry.widgets)], queries: [...queries, ...used.flatMap((entry) => entry.queries)],
    templates: { ...(wt && { [paket.template]: { wt, opt: readFileSync(fileOf(paket, 'opt.xml'), 'utf8') } }), ...Object.assign({}, ...used.map((entry) => entry.templates)) } };
}

async function build(paket) {
  const { exportFormBundle } = require(join(dist, 'services/formBundleService'));
  const { host, forms, widgets, queries, templates } = assemble(paket);
  const find = (list) => async (id) => list.find((entry) => entry.id === id) || null;

  return exportFormBundle(host.id, {
    sourceInstance: () => 'onEHR', newId: () => stableId(paket.slug, 'bundle'), now: () => new Date(stamp),
    findForm: find(forms), findWidgetForm: find(forms), findWidget: find(widgets), findAqlFunction: find(queries),
    listStoredQueries: async () => queries.map((q) => ({ name: `${q.packageName}::${q.name}`, q: q.query, version })),
    listCodeFunctionsInPackages: async () => [], getWebTemplate: async (id) => templates[id].wt, getTemplateOpt: async (id) => templates[id].opt,
    getTerminologyProvider: () => undefined, getScriptConnector: () => undefined,
  });
}

const serialize = (bundle) => JSON.stringify(bundle, null, 2) + '\n';
function card(paket, bundle, raw) {
  const { manifest } = bundle;
  return { source: 'Mitgeliefert', packageId: 'org.onehr.' + paket.slug, name: manifest.name, description: manifest.description, category: paket.category,
    language: 'DE', license: 'MIT; internationale openEHR-Archetypen CC BY-SA', author: 'onEHR', version: manifest.version, lineage: manifest.source.lineageId,
    rootHash: manifest.items.find((item) => item.key === manifest.root).checksum, sha256: createHash('sha256').update(raw).digest('hex'), file: '', example: paket.example };
}

/** Uploading changes the target, so only a local test system is accepted. */
async function fetchWebTemplates(base, list) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) throw new Error('Nur eine lokale Test-EHRbase ist erlaubt.');
  for (const paket of list.filter((entry) => entry.template && !entry.templateDir)) {
    const url = `${base.replace(/\/$/, '')}/definition/template/adl1.4`;
    const upload = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' }, body: readFileSync(fileOf(paket, 'opt.xml')) });
    // An older version of the same template would silently shape the package.
    if (upload.status === 409) throw new Error(`${paket.template} ist dort schon vorhanden. Bitte eine frische Test-EHRbase verwenden.`);
    if (!upload.ok) throw new Error(`${paket.template}: ${upload.status} ${await upload.text()}`);
    const response = await fetch(`${url}/${paket.template}`, { headers: { Accept: 'application/openehr.wt+json' } });
    if (!response.ok) throw new Error(`${paket.template}: ${response.status} ${await response.text()}`);
    writeFileSync(fileOf(paket, 'webtemplate.json'), JSON.stringify(await response.json(), null, 2) + '\n');
    console.log(paket.template, 'hochgeladen');
  }
}

/** Also used by the packages of the demo, see examples/demo/quellen. */
async function main([command, target], list = pakete) {
  const own = list.filter((entry) => entry.template && !entry.templateDir);
  for (const paket of list) mkdirSync(dirOf(paket), { recursive: true });
  if (command === 'opt') return own.forEach((paket) => writeFileSync(fileOf(paket, 'opt.xml'), buildOpt(paket)));
  if (command === 'webtemplates') return fetchWebTemplates(target || '', list);
  for (const paket of list.filter((entry) => !entry.partOnly)) {
    const bundle = await build(paket);
    const raw = serialize(bundle);
    writeFileSync(join(dirOf(paket), paket.slug + '.json'), raw);
    if (!paket.dir) writeFileSync(join(dirOf(paket), 'card.json'), JSON.stringify(card(paket, bundle, raw), null, 2) + '\n');
    console.log(paket.slug, `${bundle.manifest.items.length} Bestandteile`, bundle.warnings);
  }
}

module.exports = { pakete, build, buildOpt, card, serialize, main, fileOf, dirOf, stableId };
if (require.main === module) main(process.argv.slice(2)).catch((error) => { console.error(error); process.exitCode = 1; });
