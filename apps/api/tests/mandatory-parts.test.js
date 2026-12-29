const assert = require('node:assert/strict');
const test = require('node:test');
const { collectRuntimeFields, collectRuntimeGroups, createInitialRuntimeValues, validateRuntimeValues } = require('core');
const { parseWebTemplate } = require('../dist/parsers/webTemplateParser');
const { generateCanonicalForm } = require('../dist/services/formGenerator');
const { templates } = require('../../../packages/openehr-engine/tests/support/templateForm');

const all = templates();
const template = (name) => all.find(([id]) => id === name)[1];
const formOf = (webTemplate) => generateCanonicalForm({ ...parseWebTemplate(webTemplate), name: 'Form' });
const gapsOf = (form, values) => validateRuntimeValues(form, values).issues.filter(({ code }) => code === 'required' || code === 'repeat-min');
const messages = (form, values) => gapsOf(form, values).map(({ path, message }) => `${path}: ${message}`);

/** The initial values with one more answer, in the first row of every group around it. */
function answering(form, field) {
  const values = createInitialRuntimeValues(form);
  const groups = new Map(collectRuntimeGroups(form).map((group) => [group.id, group]));
  const rowOf = (id) => {
    if (!id) return values;
    const around = rowOf(groups.get(id).parentGroupId);
    around[id] = around[id]?.length ? around[id] : [{}];
    return around[id][0];
  };
  rowOf(field.repeatableGroupId)[field.id] = field.repeatable ? ['x'] : 'x';
  return values;
}

/** The places a document lacks that has an answer at `path` and nothing else:
 * every node that exists needs its mandatory children, and those need theirs. */
function lackingIn(node, path) {
  if (node.rmType === 'ELEMENT') return []; // One of its types is there, or the element itself is what is lacking.
  return (node.children ?? []).flatMap((child) => {
    if (path === child.aqlPath) return [];
    if (path?.startsWith(`${child.aqlPath}/`)) return lackingIn(child, path);
    // A shortened template may not say how often a structure occurs.
    if (child.children?.length) return child.min === 0 ? [] : lackingIn(child);
    return child.min >= 1 ? [child.aqlPath] : [];
  });
}

test('a form asks for exactly what the template demands beside the answers it has', () => {
  let demanding = 0;
  for (const [name, webTemplate] of all) {
    const form = formOf(webTemplate);
    const fields = collectRuntimeFields(form);
    const places = new Set(fields.map(({ aqlPath }) => aqlPath));
    const placeOf = new Map(fields.map(({ id, aqlPath }) => [id, aqlPath]));
    const asked = (values) => gapsOf(form, values).map(({ path }) => placeOf.get(path.split('.').pop())).sort();
    const demanded = (path) => lackingIn(webTemplate.tree, path).filter((place) => places.has(place)).sort();

    assert.deepEqual(asked(createInitialRuntimeValues(form)), demanded(), `${name}, nothing answered`);
    for (const field of fields) {
      const expected = demanded(field.aqlPath);
      demanding += expected.length;
      assert.deepEqual(asked(answering(form, field)), expected, `${name}, only ${field.aqlPath}`);
    }
  }
  assert.ok(demanding > 100, `only ${demanding} demands compared`);
});

test('one blood pressure value is enough to complete a form with much more in it', () => {
  const form = formOf(template('test_messreihe.v1'));
  const values = { ...createInitialRuntimeValues(form), messung: [{ systolisch: { magnitude: 120, unit: 'mm[Hg]' } }] };
  assert.deepEqual(validateRuntimeValues(form, values), { valid: true, issues: [] });
});

test('a part someone has started names the fields it still needs', () => {
  const form = formOf(template('test_messreihe.v1'));
  const start = createInitialRuntimeValues(form);
  // The mean over 24 hours, an analyte in a finding, and an order of nothing.
  assert.deepEqual(messages(form, { ...start, systolisch_2: { magnitude: 118, unit: 'mm[Hg]' } }), [
    'math_function: math_function ist ein Pflichtfeld.', 'width: width ist ein Pflichtfeld.']);
  assert.deepEqual(messages(form, { ...start, befund: [{ analyt: [{ kommentar: 'hämolytisch' }] }] }), [
    'befund[0].untersuchung: Untersuchung ist ein Pflichtfeld.', 'befund[0].analyt[0].bezeichnung: Bezeichnung ist ein Pflichtfeld.']);
  assert.deepEqual(messages(form, { ...start, auftragsnummer: '4711' }), ['verordnung[0].arzneimittel: Arzneimittel ist ein Pflichtfeld.']);
});

test('a field that every document needs stays mandatory, also in the palette', () => {
  const node = (id, rmType, min, children) => ({ id, name: id, rmType, min, max: 1, children });
  const tree = node('report', 'COMPOSITION', 1, [
    node('summary', 'EVALUATION', 1, [node('conclusion', 'DV_TEXT', 1), node('comment', 'DV_TEXT', 0)]),
    node('advice', 'EVALUATION', 0, [node('measure', 'DV_TEXT', 1), node('reason', 'DV_TEXT', 0)]),
  ]);
  const place = (item, path) => ({ ...item, aqlPath: path, children: item.children?.map((child) => place(child, `${path}/${child.id}`)) });
  const { fields, layout } = parseWebTemplate({ templateId: 'report.v1', tree: place(tree, '') });
  const demand = ({ required, requiredWithin }) => [required, requiredWithin];
  const expected = { conclusion: [true, undefined], comment: [false, undefined], measure: [false, '/advice'], reason: [false, undefined] };
  assert.deepEqual(Object.fromEntries(fields.map((field) => [field.technicalName, demand(field)])), expected);
  const leaves = (item) => (item.children ? item.children.flatMap(leaves) : [item]);
  assert.deepEqual(Object.fromEntries(leaves(layout).map((leaf) => [leaf.id, demand(leaf)])), expected);
});
