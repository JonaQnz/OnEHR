'use strict';

/**
 * Runs the compiled form script of a package without a browser: enough of the
 * script API for computed fields, change handlers, checks and field states.
 */
const scores = require('../../packages/formbuilder-plugin-clinical-scores');

const functions = { clinical: Object.fromEntries((scores.default || scores).functions.map((entry) => [entry.name.split('.')[1], entry.execute])) };

function fieldsOf(definition) {
  const fields = [];
  const collect = (node) => { if (node.binding) fields.push(node); (node.children || []).forEach(collect); };
  collect(definition.layout);
  return fields;
}

function openScript(definition) {
  const known = new Map(fieldsOf(definition).map((field) => [field.id, field]));
  const values = Object.fromEntries([...known].map(([id, field]) => [id, field.defaultValue ?? null]));
  const computed = [], handlers = {}, checks = {}, state = {}, init = [];
  const need = (id) => { if (!known.has(id)) throw new Error('Unknown field ' + id); return id; };
  const write = (id, value) => {
    if (JSON.stringify(values[id]) === JSON.stringify(value)) return;
    values[id] = value;
    computed.filter((entry) => entry.dependsOn.includes(id)).forEach(calculate);
    (handlers[id] || []).forEach((handler) => handler({ value }));
  };
  const calculate = (entry) => write(entry.id, entry.calculate(Object.fromEntries(entry.dependsOn.map((id) => [id, values[id]]))));
  const form = {
    field: (id) => (need(id), {
      get value() { return values[id]; },
      clear: () => write(id, known.get(id).defaultValue ?? null),
      onChange: (handler) => { (handlers[id] ||= []).push(handler); },
      validate: (check) => { (checks[id] ||= []).push(check); },
    }),
    computed: (id, config) => { need(id); config.dependsOn.forEach(need); computed.push({ id, ...config }); },
  };
  const set = (id, key) => (value) => { (state[id] ||= {})[key] = value; };
  const ui = { field: (id) => (need(id), { setVisible: set(id, 'visible'), setReadonly: set(id, 'readonly'), setHelpText: set(id, 'help'), setRequired: set(id, 'required') }) };
  if (definition.formScript?.compiled) {
    const run = new Function('defineFormScript', definition.formScript.compiled.replace('export default', 'return'))((script) => script);
    run({ form, ui, functions, events: { onInit: (handler) => init.push(handler) } });
    computed.forEach(calculate);
    init.forEach((handler) => handler());
  }
  return {
    values, state,
    enter: (entries) => Object.entries(entries).forEach(([id, value]) => { need(id); write(id, value); }),
    problems: () => Object.entries(checks).flatMap(([id, list]) => list.map((check) => check(values[id])).filter(Boolean)),
  };
}

module.exports = { openScript, fieldsOf };
