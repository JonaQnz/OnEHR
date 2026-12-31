/**
 * Builds the OPTs of the basic packages from the field models in modelle.js.
 * Only what the forms use is constrained, so an archetype appears here with a
 * subset of its nodes. Ids and paths are those of the archetype.
 */
const { createHash } = require('node:crypto');

const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function interval(tag, lower, upper) {
  const open = upper === undefined || upper === null;
  return `<${tag}><lower_included>true</lower_included><upper_included>${!open}</upper_included>`
    + `<lower_unbounded>false</lower_unbounded><upper_unbounded>${open}</upper_unbounded>`
    + `<lower>${lower}</lower>${open ? '' : `<upper>${upper}</upper>`}</${tag}>`;
}
const occurrences = (lower, upper = 1) => interval('occurrences', lower, upper);

const single = (name, child, lower = 1) => `<attributes xsi:type="C_SINGLE_ATTRIBUTE"><rm_attribute_name>${name}</rm_attribute_name>`
  + `${interval('existence', lower, 1)}<match_negated>false</match_negated>${child}</attributes>`;
const multiple = (name, children, lower = 0) => `<attributes xsi:type="C_MULTIPLE_ATTRIBUTE"><rm_attribute_name>${name}</rm_attribute_name>`
  + `${interval('existence', lower ? 1 : 0, 1)}<match_negated>false</match_negated>${children}`
  + `<cardinality><is_ordered>false</is_ordered><is_unique>false</is_unique>${interval('interval', lower)}</cardinality></attributes>`;
const object = (rm, id, attributes = '', { min = 1, xsi = 'C_COMPLEX_OBJECT' } = {}) => `<children xsi:type="${xsi}"><rm_type_name>${rm}</rm_type_name>`
  + `${occurrences(min)}${id ? `<node_id>${id}</node_id>` : '<node_id />'}${attributes}</children>`;
const primitive = (rm, item) => object(rm, '', item, { xsi: 'C_PRIMITIVE_OBJECT' });
const codes = (terminology, list) => object('CODE_PHRASE', '', `<terminology_id><value>${terminology}</value></terminology_id>`
  + list.map((code) => `<code_list>${code}</code_list>`).join(''), { xsi: 'C_CODE_PHRASE' });

/** openEHR property codes of the measured quantities. */
const PROPERTY = { 'mm[Hg]': 125, '/min': 382, Cel: 127, cm: 122, kg: 124, 'kg/m2': 349, 'l/min': 126, 1: 380 };

function value(item) {
  switch (item.type) {
    case 'text': case 'memo': return object('DV_TEXT');
    case 'date': return object('DV_DATE_TIME');
    case 'boolean': return object('DV_BOOLEAN');
    case 'count': return object('DV_COUNT', '', item.max === undefined ? ''
      : single('magnitude', primitive('INTEGER', `<item xsi:type="C_INTEGER">${interval('range', item.min || 0, item.max)}</item>`)));
    case 'percent': return object('DV_PROPORTION', '',
      single('numerator', primitive('REAL', `<item xsi:type="C_REAL">${interval('range', '0.0', '100.0')}</item>`))
      + single('type', primitive('INTEGER', '<item xsi:type="C_INTEGER"><list>2</list></item>')));
    case 'quantity': return object('DV_QUANTITY', '',
      (PROPERTY[item.unit] ? `<property><terminology_id><value>openehr</value></terminology_id><code_string>${PROPERTY[item.unit]}</code_string></property>` : '')
      + (item.units || [item]).map(({ unit, min, max, precision }) => `<list>${interval('magnitude', min.toFixed(1), max.toFixed(1))}${interval('precision', 0, precision || 0)}<units>${esc(unit)}</units></list>`).join(''),
      { xsi: 'C_DV_QUANTITY' });
    case 'coded': return object('DV_CODED_TEXT', '', single('defining_code', codes('local', Object.keys(item.options))));
    case 'ordinal': return object('DV_ORDINAL', '', item.options.map(([points, code]) => `<list><value>${points}</value><symbol><value />`
      + `<defining_code><terminology_id><value>local</value></terminology_id><code_string>${code}</code_string></defining_code></symbol></list>`).join(''),
      { xsi: 'C_DV_ORDINAL' });
    // Any other data type, an interval with a model for its limits. Only tests/integration/rm-types.test.js needs it.
    case 'rm': return object(esc(item.rm), '', item.limits ? ['lower', 'upper'].map((name) => single(name, value(item.limits), 0)).join('') : '');
    default: throw new Error('Unknown type ' + item.type);
  }
}

const term = (code, text) => `<term_definitions code="${code}"><items id="text">${esc(text)}</items><items id="description">${esc(text)}</items></term_definitions>`;

function termsOf(items) {
  return items.filter((item) => !item.cluster).flatMap((item) => [[item.at, item.label],
    ...(item.type === 'coded' ? Object.entries(item.options) : item.type === 'ordinal' ? item.options.map(([, code, text]) => [code, text]) : [])]);
}
const root = (rm, archetype, min, attributes, terms, max = 1) => `<children xsi:type="C_ARCHETYPE_ROOT"><rm_type_name>${rm}</rm_type_name>${occurrences(min, max)}`
  + `<node_id>at0000</node_id>${attributes}<archetype_id><value>${archetype}</value></archetype_id>`
  + `${terms.map(([code, text]) => term(code, text)).join('')}</children>`;

function element(item) {
  if (item.cluster) return root('CLUSTER', item.cluster, 0, multiple('items', item.items.map(element).join('')), [['at0000', item.label], ...termsOf(item.items)], item.repeatable ? null : 1);
  return object('ELEMENT', item.at, single('value', value(item)), { min: item.required ? 1 : 0 });
}
const tree = (id, items) => object('ITEM_TREE', id, multiple('items', items.map(element).join('')));

function entry(spec) {
  const terms = [['at0000', spec.label], [spec.tree, spec.treeLabel || 'Daten']];
  let attributes;
  if (spec.rm === 'OBSERVATION') {
    terms.push([spec.history, 'Verlauf'], [spec.event, 'Messung']);
    if (spec.stateTree) terms.push([spec.stateTree, 'Umstände']);
    const event = object('POINT_EVENT', spec.event, single('data', tree(spec.tree, spec.items))
      + (spec.state ? single('state', tree(spec.stateTree, spec.state), 0) : ''));
    attributes = single('data', object('HISTORY', spec.history, multiple('events', event, 1)));
  } else attributes = single('data', tree(spec.tree, spec.items));
  if (spec.protocol) { attributes += single('protocol', tree(spec.protocolTree, spec.protocol), 0); terms.push([spec.protocolTree, 'Durchführung']); }
  const all = [...spec.items, ...(spec.state || []), ...(spec.protocol || [])];
  return root(spec.rm, spec.archetype, spec.min || 0, attributes, [...terms, ...termsOf(all)]);
}

function indent(xml) {
  let depth = 0;
  return xml.replace(/></g, '>\n<').split('\n').map((line) => {
    if (/^<\//.test(line)) depth -= 1;
    const out = '  '.repeat(depth) + line;
    if (/^<[^/?!][^>]*[^/]>$/.test(line)) depth += 1;
    return out;
  }).join('\n') + '\n';
}

function buildOpt(model) {
  const hash = createHash('sha256').update('urn:onehr:' + model.template).digest('hex');
  const uid = [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
  const language = `<language><terminology_id><value>ISO_639-1</value></terminology_id><code_string>${model.language || 'de'}</code_string></language>`;
  const context = object('EVENT_CONTEXT', '', single('start_time', object('DV_DATE_TIME')));
  return indent('<template xmlns="http://schemas.openehr.org/v1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + language
    + '<description><original_author id="date">2026-12-25</original_author><lifecycle_state>unmanaged</lifecycle_state>'
    + '<other_details id="sem_ver">1.0.0</other_details>'
    + `<details>${language}<purpose>${esc(model.description)}</purpose></details></description>`
    + `<uid><value>${uid}</value></uid><template_id><value>${model.template}</value></template_id><concept>${model.template}</concept>`
    + `<definition><rm_type_name>COMPOSITION</rm_type_name>${occurrences(1)}<node_id>at0000</node_id>`
    + single('category', object('DV_CODED_TEXT', '', single('defining_code', codes('openehr', ['433']))))
    + single('context', context, 0)
    + multiple('content', model.entries.map(entry).join(''), 1)
    + `<archetype_id><value>${model.composition || 'openEHR-EHR-COMPOSITION.encounter.v1'}</value></archetype_id>`
    + `<template_id><value>${model.template}</value></template_id>${term('at0000', model.title)}</definition></template>`);
}

module.exports = { buildOpt };
