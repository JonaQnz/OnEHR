const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCanonicalComposition, toOpenEhrFlatComposition } = require('openehr-engine');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');
const { templates } = require('../../../packages/openehr-engine/tests/support/templateForm');

const all = templates();
const repeats = (node) => node.max === -1 || node.max > 1;
/** The nodes from the root of a template to the end of a flat path. */
const nodesOn = (tree, flatPath) => flatPath.split('/').slice(1).reduce((nodes, id) => [...nodes, nodes.at(-1).children.find((node) => node.id === id)], [tree]);
/** The palette of the form builder: the fields of a template by their folder. */
function foldersOf(webTemplate) {
  const folders = new Map();
  for (const field of parseWebTemplate(webTemplate).fields) {
    const path = field.parentPath ?? '';
    folders.set(path, [...(folders.get(path) ?? []), field]);
  }
  return [...folders].filter(([path]) => path);
}
/** What the form builder makes of a dropped folder. The group has no binding. */
const dropped = (webTemplate, [first, ...others]) => ({
  id: 'form', name: 'Form', version: '1.0.0', locales: {}, bindings: {}, sourceTemplates: [{ alias: 't', id: webTemplate.templateId, version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children: [{
    type: 'container', id: 'group', label: first.parentName, repeatable: !!first.parentRepeatable, repeatMin: first.parentRepeatMin, repeatMax: first.parentRepeatMax,
    children: [first, ...others].map(({ fieldName, label, openehrPath, flatPath, rmType }) => ({ type: 'input-text', id: fieldName, name: fieldName, label, binding: { path: openehrPath, flatPath, rmType } })),
  }] },
});

test('a folder repeats exactly when the node it stands for does', () => {
  let folders = 0; let repeatable = 0;
  for (const [name, webTemplate] of all) {
    for (const [path, fields] of foldersOf(webTemplate)) {
      const node = nodesOn(webTemplate.tree, path).at(-1);
      folders += 1;
      if (repeats(node)) repeatable += 1;
      const expected = repeats(node) ? [true, node.min ?? 0, node.max] : [undefined, undefined, undefined];
      for (const field of fields) {
        assert.deepEqual([field.parentRepeatable, field.parentRepeatMin, field.parentRepeatMax], expected, `${name}: ${path}`);
        assert.equal(field.parentTechnicalName, node.id);
        // What repeats between the folder and the field has a folder of its own.
        const between = nodesOn(webTemplate.tree, field.flatPath).slice(path.split('/').length, -1);
        assert.deepEqual(between.filter(repeats).map(({ id }) => id), [], `${name}: ${field.flatPath}`);
      }
    }
  }
  assert.ok(folders > 50 && repeatable > 5, `${folders} folders, ${repeatable} repeatable`);
});

test('repeatable measurements and orders have a folder beside the one of their entry', () => {
  const folders = foldersOf(all.find(([name]) => name === 'test_messreihe.v1')[1]);
  assert.deepEqual(Object.fromEntries(folders.map(([, [{ parentName, parentRepeatable, parentRepeatMin, parentRepeatMax }]]) => [parentName, parentRepeatable ? `${parentRepeatMin}..${parentRepeatMax}` : 'once'])), {
    'Blutdruck · Messung': '0..-1', Blutdruck: 'once',
    'Puls · Messung': '0..-1',
    'Laborbefund · Befund': '0..-1', Analyt: '0..-1', Ergebnis: 'once',
    'Medikationsverordnung · Verordnung': '1..-1', Dosierung: '0..-1', Medikationsverordnung: 'once',
  });
});

test('two rows of a dropped folder become two of its node, sent alone and together', () => {
  const webTemplate = all.find(([name]) => name === 'test_messreihe.v1')[1];
  const folders = Object.fromEntries(foldersOf(webTemplate).map(([, fields]) => [fields[0].parentName, fields]));
  const idOf = (folder, technicalName) => folders[folder].find((field) => field.technicalName === technicalName).fieldName;

  const pressure = 'Blutdruck · Messung';
  const systolic = idOf(pressure, 'systolisch');
  const mmHg = (magnitude) => ({ magnitude, unit: 'mm[Hg]' });
  const form = dropped(webTemplate, folders[pressure]);
  const values = { group: [{ [systolic]: mmHg(120) }, { [systolic]: mmHg(135) }] };
  const { content } = buildCanonicalComposition(form, values, webTemplate.tree);
  assert.deepEqual(content.map(({ name, data }) => [name.value, data.events.map((event) => event.data.items[0].value.magnitude)]), [['Blutdruck', [120, 135]]]);
  const flat = toOpenEhrFlatComposition(form, values, {}, webTemplate.tree);
  const at = (row) => flat[`messreihe_und_verordnung/blutdruck/messung:${row}/systolisch|magnitude`];
  assert.deepEqual([at(0), at(1)], [120, 135]);

  const order = 'Medikationsverordnung · Verordnung';
  const drug = idOf(order, 'arzneimittel');
  const orders = buildCanonicalComposition(dropped(webTemplate, folders[order]), { group: [{ [drug]: 'Ramipril' }, { [drug]: 'Bisoprolol' }] }, webTemplate.tree);
  assert.deepEqual(orders.content.map(({ activities }) => activities.length), [2]);
});

test('every repeatable folder of every template repeats its own node when it is sent alone', () => {
  for (const [name, webTemplate] of all) {
    for (const [path, fields] of foldersOf(webTemplate)) {
      if (!fields[0].parentRepeatable) continue;
      // Texts only: this is about the place, not about the value.
      const form = dropped(webTemplate, fields.map((field) => ({ ...field, rmType: 'DV_TEXT' })));
      const row = (answer) => Object.fromEntries(fields.map(({ fieldName }) => [fieldName, answer]));
      const keys = Object.keys(toOpenEhrFlatComposition(form, { group: [row('a'), row('b')] }, {}, webTemplate.tree)).filter((key) => !key.startsWith('ctx/'));
      // The groups around it occur once in this form.
      const place = keys.map((key) => key.replace(/:0(?=\/)/g, '').replace(/:1(?=\/)/g, ':second'));
      assert.deepEqual(place.filter((key) => key.includes(':second') && !key.startsWith(`${path}:second/`)), [], `${name}: ${path}`);
      assert.equal(place.filter((key) => key.startsWith(`${path}:second/`)).length, keys.length / 2, `${name}: ${path}`);
    }
  }
});
