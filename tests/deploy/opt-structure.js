'use strict';

const { XMLParser, XMLValidator } = require('fast-xml-parser');

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  ignoreDeclaration: true,
  parseTagValue: false,
  trimValues: true,
});

function toNode(entry) {
  const name = Object.keys(entry).find((k) => k !== ':@');
  const attrs = entry[':@'] || {};
  const children = [];
  let text = '';
  for (const item of entry[name] || []) {
    if (Object.prototype.hasOwnProperty.call(item, '#text')) text += String(item['#text']);
    else children.push(toNode(item));
  }
  return { name, xsiType: attrs['xsi:type'] || null, attrs, children, text: text.trim() };
}

function parseOpt(xml) {
  const parsed = parser.parse(xml);
  const entries = Array.isArray(parsed) ? parsed : [];
  for (const entry of entries) {
    if (Object.prototype.hasOwnProperty.call(entry, '#text')) continue;
    const node = toNode(entry);
    if (node.name === 'template') return node;
  }
  throw new Error('template element not found');
}

function findAll(node, pred) {
  const result = [];
  function walk(current) {
    if (pred(current)) result.push(current);
    for (const child of current.children) walk(child);
  }
  walk(node);
  return result;
}

function firstChild(node, name) {
  return node.children.find((child) => child.name === name) || null;
}

function childText(node, name) {
  const child = firstChild(node, name);
  return child ? child.text.trim() : null;
}

const TEMPLATE_FIRST = [
  'language',
  'is_controlled',
  'description',
  'revision_history',
  'uid',
  'template_id',
  'concept',
  'definition',
];
const TEMPLATE_AFTER = [
  'invariants',
  'constraints',
  'view',
  'annotations',
  'component_terminologies',
  'ontology',
  'component_ontologies',
];
const TEMPLATE_REQUIRED = ['language', 'template_id', 'concept', 'definition'];

const ARCHETYPE_ID_RE = /^openEHR-EHR-[A-Z_]+\.[a-zA-Z0-9_]+(-[a-zA-Z0-9_]+)*\.v\d+$/;
const AT_CODE_RE = /^at\d+(\.\d+)*$/;

const ORDER = {
  C_COMPLEX_OBJECT: [
    'rm_type_name',
    'occurrences',
    'node_id',
    'attributes',
    'attribute_tuples',
  ],
  C_ARCHETYPE_ROOT: [
    'rm_type_name',
    'occurrences',
    'node_id',
    'attributes',
    'attribute_tuples',
    'archetype_id',
    'template_id',
    'term_definitions',
    'term_bindings',
  ],
  C_SINGLE_ATTRIBUTE: ['rm_attribute_name', 'existence', 'match_negated', 'children'],
  C_MULTIPLE_ATTRIBUTE: [
    'rm_attribute_name',
    'existence',
    'match_negated',
    'children',
    'cardinality',
  ],
};
ORDER.definition = ORDER.C_ARCHETYPE_ROOT;

const ITEM_STRUCTURES = ['ITEM_TREE', 'ITEM_LIST', 'ITEM_SINGLE', 'ITEM_TABLE'];
const RM_CHILDREN = {
  'COMPOSITION.content': [
    'OBSERVATION',
    'EVALUATION',
    'INSTRUCTION',
    'ACTION',
    'ADMIN_ENTRY',
    'SECTION',
  ],
  'COMPOSITION.context': ['EVENT_CONTEXT'],
  'SECTION.items': [
    'SECTION',
    'OBSERVATION',
    'EVALUATION',
    'INSTRUCTION',
    'ACTION',
    'ADMIN_ENTRY',
  ],
  'OBSERVATION.data': ['HISTORY'],
  'OBSERVATION.state': ['HISTORY'],
  'HISTORY.events': ['EVENT', 'POINT_EVENT', 'INTERVAL_EVENT'],
  'OBSERVATION.protocol': ITEM_STRUCTURES,
  'EVALUATION.data': ITEM_STRUCTURES,
  'EVALUATION.protocol': ITEM_STRUCTURES,
  'ADMIN_ENTRY.data': ITEM_STRUCTURES,
  'EVENT_CONTEXT.other_context': ITEM_STRUCTURES,
  'ITEM_TREE.items': ['CLUSTER', 'ELEMENT'],
  'ITEM_LIST.items': ['CLUSTER', 'ELEMENT'],
  'CLUSTER.items': ['CLUSTER', 'ELEMENT'],
};
for (const event of ['EVENT', 'POINT_EVENT', 'INTERVAL_EVENT']) {
  RM_CHILDREN[`${event}.data`] = ITEM_STRUCTURES;
  RM_CHILDREN[`${event}.state`] = ITEM_STRUCTURES;
}

function checkTemplateHead(template, violations) {
  const seen = new Set();
  let maxIndex = -1;
  let seenDefinition = false;
  for (const child of template.children) {
    const { name } = child;
    const firstIndex = TEMPLATE_FIRST.indexOf(name);
    if (firstIndex !== -1) {
      seen.add(name);
      if (seenDefinition && name !== 'definition') {
        violations.push(`template: ${name} out of order`);
        continue;
      }
      if (firstIndex < maxIndex) {
        violations.push(`template: ${name} out of order`);
        continue;
      }
      maxIndex = firstIndex;
      if (name === 'definition') seenDefinition = true;
    } else if (TEMPLATE_AFTER.includes(name)) {
      if (!seenDefinition) violations.push(`template: ${name} out of order`);
    } else {
      violations.push(`template: unexpected element <${name}>`);
    }
  }
  for (const name of TEMPLATE_REQUIRED) {
    if (!seen.has(name)) violations.push(`template: missing ${name}`);
  }
}

function archetypeIdOf(root) {
  const archetypeId = firstChild(root, 'archetype_id');
  if (!archetypeId) return null;
  const value = firstChild(archetypeId, 'value');
  return value ? value.text.trim() : null;
}

function archetypeLabel(root) {
  if (root.name === 'definition') return 'definition';
  return `C_ARCHETYPE_ROOT ${childText(root, 'rm_type_name') || ''}`.trimEnd();
}

function checkArchetypeRoots(template, violations) {
  const roots = findAll(
    template,
    (node) => node.name === 'definition' || node.xsiType === 'C_ARCHETYPE_ROOT',
  );
  for (const root of roots) {
    const label = archetypeLabel(root);
    const archetypeId = archetypeIdOf(root);
    if (!archetypeId || !ARCHETYPE_ID_RE.test(archetypeId)) {
      violations.push(`${label}: missing archetype_id`);
    }
    const termDefinitions = root.children.filter((child) => child.name === 'term_definitions');
    if (termDefinitions.length === 0) {
      violations.push(`${label}: missing term_definitions`);
    }
    const defined = new Set(
      termDefinitions
        .map((node) => node.attrs.code)
        .filter((code) => code !== undefined && code !== null && code !== ''),
    );
    const reported = new Set();
    const scopeId = archetypeId || label;
    function scan(node) {
      if (['node_id', 'code_list', 'code_string'].includes(node.name)) {
        const code = node.text.trim();
        if (AT_CODE_RE.test(code) && !defined.has(code) && !reported.has(code)) {
          reported.add(code);
          violations.push(`${scopeId}: code ${code} not defined in term_definitions`);
        }
      }
      for (const child of node.children) {
        if (child.xsiType === 'C_ARCHETYPE_ROOT' && child !== root) continue;
        scan(child);
      }
    }
    scan(root);
  }
}

function checkChildOrder(template, violations) {
  const nodes = findAll(
    template,
    (node) => node.name === 'definition' || node.xsiType !== null,
  );
  for (const node of nodes) {
    const key = node.name === 'definition' ? 'definition' : node.xsiType;
    const order = ORDER[key];
    if (!order) continue;
    const xsiType = node.xsiType || 'definition';
    const rm =
      childText(node, 'rm_type_name') || childText(node, 'rm_attribute_name') || '';
    let maxIndex = -1;
    for (const child of node.children) {
      const index = order.indexOf(child.name);
      if (index === -1) {
        violations.push(`${xsiType} ${rm}: unexpected element <${child.name}>`);
      } else if (index < maxIndex) {
        violations.push(`${xsiType} ${rm}: ${child.name} out of order`);
      } else {
        maxIndex = index;
      }
    }
  }
}

function checkAttributes(template, violations) {
  function walk(node, parent) {
    if (node.xsiType === 'C_SINGLE_ATTRIBUTE' || node.xsiType === 'C_MULTIPLE_ATTRIBUTE') {
      const parentRm = parent ? childText(parent, 'rm_type_name') || '' : '';
      const attr = childText(node, 'rm_attribute_name') || '';
      const prefix = `${parentRm}.${attr}`;
      const existence = firstChild(node, 'existence');
      if (!existence) {
        violations.push(`${prefix}: missing existence`);
      } else {
        const upperUnbounded = childText(existence, 'upper_unbounded') === 'true';
        const upperText = childText(existence, 'upper');
        if (upperUnbounded) {
          violations.push(`${prefix}: existence upper * > 1`);
        } else if (upperText !== null && Number(upperText) > 1) {
          violations.push(`${prefix}: existence upper ${upperText} > 1`);
        }
      }
      if (node.xsiType === 'C_MULTIPLE_ATTRIBUTE') {
        const last = node.children[node.children.length - 1];
        if (!last || last.name !== 'cardinality') {
          violations.push(`${prefix}: C_MULTIPLE_ATTRIBUTE needs <cardinality> as last child`);
        }
      }
      if (node.xsiType === 'C_SINGLE_ATTRIBUTE' && firstChild(node, 'cardinality')) {
        violations.push(`${prefix}: C_SINGLE_ATTRIBUTE must not have <cardinality>`);
      }

      const allowed = RM_CHILDREN[prefix];
      const isElementValue = prefix === 'ELEMENT.value';
      if (allowed || isElementValue) {
        for (const child of node.children) {
          if (child.name !== 'children') continue;
          const childRm = childText(child, 'rm_type_name') || '';
          const ok = isElementValue
            ? childRm.startsWith('DV_') || childRm === 'DATA_VALUE'
            : allowed.includes(childRm);
          if (!ok) violations.push(`${prefix} must not contain ${childRm}`);
        }
      }
    }
    for (const child of node.children) walk(child, node);
  }
  walk(template, null);
}

function checkOptStructure(xml) {
  if (XMLValidator.validate(xml) !== true) return ['xml: not well-formed'];
  let template;
  try {
    template = parseOpt(xml);
  } catch (error) {
    return ['xml: not well-formed'];
  }
  const violations = [];
  try {
    checkTemplateHead(template, violations);
    checkArchetypeRoots(template, violations);
    checkChildOrder(template, violations);
    checkAttributes(template, violations);
  } catch (error) {
    return ['xml: not well-formed'];
  }
  return violations;
}

module.exports = { parseOpt, checkOptStructure, findAll };
