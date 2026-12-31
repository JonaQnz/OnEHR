/**
 * BfArM ships the ClaML schema (XSD and/or DTD) with every file. This reads
 * from it which elements and attributes exist and which attributes are
 * required, so a change of the format is noticed instead of silently losing
 * codes. It is not a full XSD validator: order and data types are not checked.
 */
import { t } from 'plugin-api';
import { SaxesParser } from 'saxes';

interface ElementRule {
  children: Set<string>;
  attributes: Set<string>;
  required: Set<string>;
  /** Uses schema features that are not read here (groups, wildcards, ...). */
  open: boolean;
}
export type Schema = Map<string, ElementRule>;

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const rule = (): ElementRule => ({ children: new Set(), attributes: new Set(), required: new Set(), open: false });

export function readXsd(xml: string): Schema {
  const schema: Schema = new Map();
  const types = new Map<string, ElementRule>();
  const typeOf = new Map<string, string>();
  const baseOf = new Map<ElementRule, string>();
  // The element or type the parser is in; `undefined` for tags that declare nothing.
  const stack: Array<ElementRule | undefined> = [];
  const current = () => { for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i]) return stack[i]; return undefined; };
  const parser = new SaxesParser();
  parser.on('error', (error) => { throw error; });
  parser.on('opentag', ({ name, attributes: a }) => {
    const parent = current();
    let opened: ElementRule | undefined;
    const tag = local(name);
    if (tag === 'element') {
      const child = local(String(a.ref || a.name || ''));
      parent?.children.add(child);
      if (a.name) {
        opened = rule();
        schema.set(child, opened);
        if (a.type) typeOf.set(child, String(a.type));
      }
    } else if ((tag === 'complexType' || tag === 'simpleType') && a.name) {
      opened = rule();
      types.set(String(a.name), opened);
    } else if (tag === 'attribute' && parent) {
      const attribute = local(String(a.ref || a.name || ''));
      parent.attributes.add(attribute);
      if (a.use === 'required') parent.required.add(attribute);
    } else if (['group', 'attributeGroup', 'any', 'anyAttribute'].includes(tag) && parent) parent.open = true;
    else if (tag === 'extension' && parent && a.base) baseOf.set(parent, String(a.base));
    else if (['include', 'import', 'redefine'].includes(tag) && !String(a.namespace || '').endsWith('/XML/1998/namespace')) throw new Error('verteiltes Schema');
    stack.push(opened);
  });
  parser.on('closetag', () => { stack.pop(); });
  parser.write(xml).close();

  const inherit = (target: ElementRule, typeName: string | undefined, depth = 0) => {
    if (!typeName) return;
    const type = types.get(typeName) || types.get(local(typeName));
    if (!type || depth > 10) return; // a built-in type: text only
    for (const key of ['children', 'attributes', 'required'] as const) type[key].forEach((entry) => target[key].add(entry));
    target.open ||= type.open;
    inherit(target, baseOf.get(type), depth + 1);
  };
  for (const [name, entry] of schema) { inherit(entry, typeOf.get(name)); inherit(entry, baseOf.get(entry)); }
  return schema;
}

export function readDtd(text: string): Schema {
  const source = text.replace(/<!--[\s\S]*?-->/g, '');
  // Parameter entities are plain text replacements.
  const entities = new Map([...source.matchAll(/<!ENTITY\s+%\s+([\w.-]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g)].map((m) => [m[1], m[2] ?? m[3] ?? '']));
  let content = source.replace(/<!ENTITY[^>]*>/g, '');
  for (let round = 0; round < 10 && /%[\w.-]+;/.test(content); round += 1) content = content.replace(/%([\w.-]+);/g, (_, name) => ` ${entities.get(name) ?? ''} `);
  const schema: Schema = new Map();
  const get = (name: string) => schema.get(name) || schema.set(name, rule()).get(name)!;
  for (const [, name, model] of content.matchAll(/<!ELEMENT\s+([\w:.-]+)\s+([^>]*)>/g)) {
    const entry = get(name);
    if (/^ANY\b/.test(model.trim())) entry.open = true;
    for (const [child] of model.replace(/#PCDATA|\bEMPTY\b/g, '').matchAll(/[A-Za-z_][\w:.-]*/g)) entry.children.add(local(child));
  }
  for (const [, name, list] of content.matchAll(/<!ATTLIST\s+([\w:.-]+)\s+((?:"[^"]*"|'[^']*'|[^>"'])*)>/g)) {
    const entry = get(name);
    for (const [, attribute, , mode] of list.matchAll(/([\w:.-]+)\s+(\([^)]*\)|NOTATION\s*\([^)]*\)|[A-Z]+)\s+(#REQUIRED|#IMPLIED|(?:#FIXED\s+)?(?:"[^"]*"|'[^']*'))/g)) {
      entry.attributes.add(local(attribute));
      if (mode === '#REQUIRED') entry.required.add(local(attribute));
    }
  }
  return schema;
}

/** One line per kind of deviation, however often it occurs. */
export function checkElement(schema: Schema, found: Set<string>, name: string, attributes: string[], parent: string | undefined): void {
  const entry = schema.get(name);
  if (!entry) { found.add(t('Unbekanntes Element „{name}“', { name })); return; }
  const outer = parent === undefined ? undefined : schema.get(parent);
  if (outer && !outer.open && !outer.children.has(name)) found.add(t('„{name}“ steht unerwartet in „{parent}“', { name, parent }));
  if (!entry.open) for (const attribute of attributes) if (!entry.attributes.has(attribute)) found.add(t('Unbekannte Angabe „{attribute}“ an „{name}“', { attribute, name }));
  for (const attribute of entry.required) if (!attributes.includes(attribute)) found.add(t('Pflichtangabe „{attribute}“ fehlt an „{name}“', { attribute, name }));
}
