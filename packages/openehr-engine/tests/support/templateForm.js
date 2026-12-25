/** Forms and documents made from a WebTemplate alone, to test every field of it. */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../../../..');

/** Every WebTemplate in the repository, by its name. */
function templates() {
  const bundles = path.join(root, 'examples/bundles');
  const folders = [path.join(__dirname, '../fixtures'), path.join(root, 'examples/templates'),
    ...fs.readdirSync(bundles, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => path.join(bundles, name))];
  return folders.flatMap((folder) => fs.readdirSync(folder).filter((file) => file.endsWith('.webtemplate.json'))
    .map((file) => [path.basename(file, '.webtemplate.json'), JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))]));
}

// Filled in by onEHR itself, never by a form.
const OWN = /\/(category|language|territory|composer|encoding|subject|action_archetype_id)$/;
const isLeaf = (node) => !(node.children ?? []).length || node.rmType.startsWith('DV_INTERVAL');
// Of the intervals, forms know only the one of quantities.
const isOffered = (node) => !OWN.test(node.aqlPath ?? '') && (!node.rmType.startsWith('DV_INTERVAL') || node.rmType === 'DV_INTERVAL<DV_QUANTITY>');
const repeats = (node) => node.max !== undefined && node.max !== 1;
const codesOf = (node) => (/CODE|ORDINAL/.test(node.rmType) && node.inputs?.find(({ list }) => list?.length)) || { list: [] };

/**
 * A field for every leaf of a template and a repeatable group for every
 * structure that repeats. Of the types one element can have only one can be
 * filled in, `alternative` picks which.
 */
function formFor({ templateId, tree }, alternative = 0) {
  let count = 0;
  const layout = (node, prefix) => {
    if (!isOffered(node)) return [];
    const flatPath = `${prefix}/${node.id}`;
    const base = { id: `${node.id}#${count += 1}`, label: node.name };
    const binding = { path: node.aqlPath, flatPath, rmType: node.rmType };
    if (isLeaf(node)) {
      const { list, terminology } = codesOf(node);
      const options = list.map(({ value, label, ordinal }) => ({ value, text: label, terminology, ordinal }));
      return [{ ...base, type: 'input-text', binding, repeatable: repeats(node), ...(options.length ? { options } : {}) }];
    }
    const types = node.children.filter(isOffered);
    // A value of several types never repeats in a form.
    const union = node.rmType === 'ELEMENT';
    const children = (union ? [types[alternative] ?? types[0]] : types).flatMap((child) => layout(child, flatPath));
    if (!children.length) return [];
    return [{ ...base, type: 'container', children, ...(repeats(node) && !union ? { repeatable: true, repeatMax: -1, binding } : {}) }];
  };
  return {
    id: 'form', name: tree.name, version: '1.0.0', locales: {}, bindings: {},
    sourceTemplates: [{ alias: 'doc', id: templateId, version: '1.0.0', type: 'openEhrWebTemplate' }],
    layout: { type: 'form', children: tree.children.flatMap((child) => layout(child, tree.id)) },
  };
}

/** Every field filled in, with `rows` rows in every group, and no value twice.
 * `start` leads to other values: a prime, so that every option changes too. */
function valuesFor(form, rows, start = 0) {
  let count = start;
  const value = ({ binding: { path, rmType }, options }) => {
    const n = count += 1;
    if (options) return options[n % options.length].value;
    switch (rmType) {
      case 'DV_QUANTITY': return { magnitude: n, unit: 'u' };
      case 'DV_INTERVAL<DV_QUANTITY>': return { lower: { magnitude: n, unit: 'u' }, upper: { magnitude: n + 0.5, unit: 'u' } };
      case 'DV_PROPORTION': return { numerator: n, denominator: 100 };
      case 'DV_COUNT': return n;
      case 'DV_BOOLEAN': return n % 2 === 0;
      // An attribute of the RM takes only codes of openEHR itself.
      case 'DV_CODED_TEXT': case 'CODE_PHRASE': return { code: `c${n}`, value: `Code ${n}`, terminology: path.endsWith('/value') ? 'urn:test' : 'openehr' };
      case 'DV_DATE_TIME': return new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
      case 'DV_DURATION': return `PT${n}H`;
      default: return `Angabe ${n}`;
    }
  };
  const scope = (nodes) => Object.fromEntries(nodes.flatMap((node) => {
    if (node.children) return node.repeatable ? [[node.id, Array.from({ length: rows }, () => scope(node.children))]] : Object.entries(scope(node.children));
    return [[node.id, node.repeatable ? Array.from({ length: rows }, () => value(node)) : value(node)]];
  }));
  return scope(form.layout.children);
}

/** `/data[at0001]/events[at0006 and name/value='x']` as its steps. */
const steps = (path) => [...path.matchAll(/\/([a-z_]+)(?:\[([\w.-]+)(?: and name\/value='([^']*)')?\])?/g)].map(([, name, id, called]) => ({ name, id, called }));

/** What a data value says, by the suffix FLAT gives it. */
function parts(value) {
  switch (value._type) {
    case 'DV_QUANTITY': return { '|magnitude': value.magnitude, '|unit': value.units };
    case 'DV_INTERVAL': return Object.fromEntries(['lower', 'upper'].flatMap((bound) => Object.entries(parts(value[bound])).map(([key, part]) => [`/${bound}${key}`, part])));
    case 'DV_PROPORTION': return { '|numerator': value.numerator, '|denominator': value.denominator, '|type': value.type };
    case 'DV_COUNT': return { '': value.magnitude };
    case 'DV_ORDINAL': return parts(value.symbol);
    case 'DV_IDENTIFIER': return { '|id': value.id };
    case 'DV_PARSABLE': return { '': value.value, '|formalism': value.formalism };
    case 'DV_CODED_TEXT': return { '|code': value.defining_code.code_string, '|value': value.value, '|terminology': value.defining_code.terminology_id.value };
    default: return { '': value.value };
  }
}

/** A canonical document the way EHRbase returns it as FLAT: every value by its place. */
function flatten(composition, tree) {
  const flat = {};
  const visit = (node, owner, above, prefix) => {
    const own = node.aqlPath ?? above;
    const found = steps(own.slice(above.length)).reduce((objects, { name, id, called }) => objects
      .flatMap((object) => object[name] ?? [])
      .filter((object) => (!id || object.archetype_node_id === id) && (!called || object.name.value === called)), [owner]);
    // A template leaves out the element around a value that has just one type.
    const values = isLeaf(node) ? found.flatMap((item) => (item._type === 'ELEMENT' ? item.value : item)).filter(({ _type }) => _type === node.rmType.replace(/<.*/, '')) : found;
    values.forEach((item, index) => {
      const key = `${prefix}/${node.id}${repeats(node) ? `:${index}` : ''}`;
      if (isLeaf(node)) for (const [suffix, part] of Object.entries(parts(item))) flat[key + suffix] = part;
      else node.children.forEach((child) => visit(child, item, own, key));
    });
  };
  tree.children.forEach((child) => visit(child, composition, '', tree.id));
  return flat;
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const at = (values, way) => way.reduce((scope, key) => scope[key], values);

/** What a form shows of the values of a larger one. */
function shown(nodes, values) {
  return Object.fromEntries(nodes.flatMap((node) => {
    if (!node.children) return [[node.id, values[node.id]]];
    return node.repeatable ? [[node.id, values[node.id].map((row) => shown(node.children, row))]] : Object.entries(shown(node.children, values));
  }));
}

/**
 * Every single thing someone can do to the answers of a form: change or clear
 * a field, add or remove a row. Each comes with a function that does it, so the
 * same edit can be made to the values of a larger form. `others` has other
 * values for the same fields.
 */
function editsOf(form, values, others) {
  const edits = [];
  const walk = (nodes, way) => nodes.forEach((node) => {
    const place = [...way, node.id];
    const add = (what, edit) => edits.push({ what: `${what} ${place.join('.')}`, edit });
    if (node.children && !node.repeatable) return walk(node.children, way);
    if (node.repeatable) {
      const entry = node.children ? shown([node], at(others, way))[node.id][0] : at(others, place)[0];
      add('add to', (all) => at(all, place).push(clone(entry)));
      at(values, place).forEach((_, index) => {
        add(`remove ${index} from`, (all) => at(all, place).splice(index, 1));
        if (node.children) walk(node.children, [...place, index]);
        else add(`change ${index} of`, (all) => { at(all, place)[index] = clone(at(others, place)[index]); });
      });
      return undefined;
    }
    add('clear', (all) => { delete at(all, way)[node.id]; });
    add('change', (all) => { at(all, way)[node.id] = clone(at(others, place)); });
    return undefined;
  });
  walk(form.layout.children, []);
  return edits;
}

module.exports = { templates, formFor, valuesFor, shown, editsOf, flatten };
