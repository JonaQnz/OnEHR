const assert = require('node:assert/strict');
const test = require('node:test');
const { applyFormChanges, buildCanonicalComposition, fromOpenEhrFlatComposition } = require('../dist');
const { editsOf, flatten, formFor, shown, templates, valuesFor } = require('./support/templateForm');

// Every possible edit of every template. The document must say afterwards what
// the answers say, including what the form does not show.
const clone = (value) => JSON.parse(JSON.stringify(value));
const ATTRIBUTE = /\/(time|start_time|setting|timing|narrative|expiry_time|width|math_function)$/;

/** Every `every`th field of a form, from the `first` on. */
function partOf(form, every, first) {
  let count = 0;
  const pick = (nodes) => nodes.flatMap((node) => {
    if (!node.children) return count++ % every === first ? [node] : [];
    const children = pick(node.children);
    return children.length ? [{ ...node, children }] : [];
  });
  return { ...form, layout: { type: 'form', children: pick(form.layout.children) } };
}
const without = (form, pattern) => {
  const keep = (nodes) => nodes.flatMap((node) => (node.children ? [{ ...node, children: keep(node.children) }] : pattern.test(node.binding.path) ? [] : [node]));
  return { ...form, layout: { type: 'form', children: keep(form.layout.children) } };
};

for (const [name, template] of templates()) {
  const { tree } = template;
  const setup = (whole, part) => {
    const values = valuesFor(whole, 2);
    const original = buildCanonicalComposition(whole, values, tree, { time: '2026-01-01T00:00:00Z' });
    const flat = flatten(original, tree);
    // An answer left blank means the time of the document.
    const expected = (answers) => flatten(buildCanonicalComposition(whole, answers, tree, { time: original.context.start_time.value }), tree);
    const run = ({ edit }) => {
      const answers = clone(values);
      const own = clone(fromOpenEhrFlatComposition(part, flat, tree));
      edit(answers);
      edit(own);
      return { next: () => flatten(applyFormChanges(part, original, flat, own, tree), tree), expected: expected(answers) };
    };
    return { run, edits: editsOf(part, shown(part.layout.children, values), valuesFor(whole, 2, 1009)) };
  };

  test(`${name}: every edit of the complete form reaches the document`, () => {
    const form = formFor(template);
    const { run, edits } = setup(form, form);
    for (const change of edits) {
      const { next, expected } = run(change);
      if (/clear start_time/.test(change.what)) assert.throws(next, { problem: 'unsupported' }, change.what);
      else assert.deepEqual(next(), expected, change.what);
    }
  });

  test(`${name}: what a form does not show stays, or the edit is refused`, () => {
    // Forms do not offer the technical attributes.
    const whole = without(formFor(template), ATTRIBUTE);
    for (const [every, first] of [[2, 0], [2, 1]]) {
      const { run, edits } = setup(whole, partOf(whole, every, first));
      let refused = 0;
      for (const change of edits) {
        const { next, expected } = run(change);
        try {
          assert.deepEqual(next(), expected, change.what);
        } catch (error) {
          if (error.problem !== 'hidden') throw error;
          refused += 1;
        }
      }
      assert.ok(edits.length === 0 || refused < edits.length / 2, `${refused} of ${edits.length} edits refused`);
    }
  });
}
