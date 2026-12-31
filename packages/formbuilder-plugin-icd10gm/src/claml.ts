/**
 * Reads ICD-10-GM from ClaML 2.0, following BfArM's "ClaML-Kurzdokumentation"
 * (12.09.2025, https://www.bfarm.de/DE/Kodiersysteme/Services/Downloads/_node.html).
 */
import { t } from 'plugin-api';
import { SaxesParser } from 'saxes';
import { checkElement, type Schema } from './schema';

interface Entry {
  kind?: string;
  parents: string[];
  hasChildren: boolean;
  /** Extra digits this code and the ones below it take, by list. */
  modifiedBy: Map<string, Set<string>>;
  excluded: Set<string>;
  title?: string;
  longTitle?: string;
}
interface Digit { title?: string; notAfter: Set<string> }

export interface Claml {
  version: string;
  preliminary: boolean;
  concepts: Array<{ code: string; display: string }>;
  /** Where the file differs from its own schema. */
  deviations: string[];
}

const THREE = /^[A-Z]\d{2}$/;
const FOUR = /^[A-Z]\d{2}\.\d$/;
const FIVE = /^[A-Z]\d{2}\.\d{2}$/;

export function readClaml(xml: string, schema?: Schema): Claml {
  const classes = new Map<string, Entry>();
  const modifiers = new Map<string, Map<string, Digit>>();
  const usages = new Set<string>();
  const deviations = new Set<string>();
  const path: string[] = [];
  let version = ''; let preliminary = false;
  let entry: Entry | undefined; let digit: Digit | undefined; let validDigits: Set<string> | undefined;
  let rubric = ''; let text: string | undefined;

  const parser = new SaxesParser();
  parser.on('error', (error) => { throw new Error(t('Das XML ist beschädigt: {message}', { message: error.message })); });
  parser.on('opentag', ({ name, attributes }) => {
    const a = attributes as Record<string, string>;
    const parent = path[path.length - 1];
    if (!parent && name !== 'ClaML') throw new Error(t('Das ist keine ClaML-Datei.'));
    if (schema) checkElement(schema, deviations, name, Object.keys(a).filter((key) => !/^xmlns(:|$)|^xsi:/.test(key)).map((key) => key.replace(/^\w+:/, '')), parent);
    path.push(name);
    switch (name) {
      case 'Title': if (parent === 'ClaML') version = a.version || ''; break;
      case 'UsageKind': usages.add(a.name); break;
      case 'Meta':
        if (parent === 'ClaML' && a.name === 'preliminary') preliminary = a.value === 'true';
        if (digit && a.name === 'excludeOnPrecedingModifier') digit.notAfter.add(a.value.trim().replace(/\s+/g, ' '));
        break;
      case 'Class':
        if (classes.has(a.code)) throw new Error(t('Der Code {code} kommt mehrfach vor.', { code: a.code }));
        entry = { kind: a.kind, parents: [], hasChildren: false, modifiedBy: new Map(), excluded: new Set() };
        classes.set(a.code, entry);
        break;
      case 'ModifierClass':
        digit = { notAfter: new Set() };
        if (!modifiers.has(a.modifier)) modifiers.set(a.modifier, new Map());
        modifiers.get(a.modifier)!.set(a.code, digit);
        break;
      case 'SuperClass': entry?.parents.push(a.code); break;
      case 'SubClass': if (entry) entry.hasChildren = true; break;
      case 'ModifiedBy': if (entry) { validDigits = new Set(); entry.modifiedBy.set(a.code, validDigits); } break;
      case 'ValidModifierClass': validDigits?.add(a.code); break;
      case 'ExcludeModifier': entry?.excluded.add(a.code); break;
      case 'Rubric': rubric = a.kind; break;
      case 'Label': if (rubric === 'preferred' || rubric === 'preferredLong') text = ''; break;
      default:
    }
  });
  parser.on('text', (value) => { if (text !== undefined) text += value; });
  parser.on('cdata', (value) => { if (text !== undefined) text += value; });
  parser.on('closetag', ({ name }) => {
    path.pop();
    if (name === 'Label' && text !== undefined) {
      const title = text.replace(/\s+/g, ' ').trim();
      if (entry) entry[rubric === 'preferredLong' ? 'longTitle' : 'title'] ??= title;
      else if (digit && rubric === 'preferred') digit.title ??= title;
      text = undefined;
    } else if (name === 'Class') entry = undefined;
    else if (name === 'ModifierClass') digit = undefined;
    else if (name === 'ModifiedBy') validDigits = undefined;
  });
  parser.write(xml).close();

  // The "!" codes exist in the German modification only, not in ICD-10-WHO, OPS or ICD-O-3.
  if (!usages.has('optional') || !usages.has('dagger')) throw new Error(t('Das ist nicht die ICD-10-GM, sondern eine andere Klassifikation.'));
  if (!/^\d{4}$/.test(version)) throw new Error(t('In der Datei fehlt das Versionsjahr.'));

  /** The lists that apply to a code: its own and those of everything above it. The nearest one wins. */
  const listsFor = (code: string): Map<string, Set<string>> => {
    const lists = new Map<string, Set<string>>();
    const excluded = new Set<string>();
    const seen = new Set<string>();
    for (let level = [code]; level.length;) {
      const next: string[] = [];
      for (const current of level) {
        if (seen.has(current)) continue;
        seen.add(current);
        const item = classes.get(current);
        if (!item) throw new Error(t('Der übergeordnete Eintrag {current} von {code} fehlt in der Datei.', { current, code }));
        item.excluded.forEach((name) => excluded.add(name));
        for (const [name, valid] of item.modifiedBy) if (!excluded.has(name) && !lists.has(name)) lists.set(name, valid);
        next.push(...item.parents);
      }
      level = next;
    }
    return lists;
  };

  const concepts = new Map<string, string>();
  const collect = (code: string, title: string, lists: Map<string, Set<string>>, taken: string[]) => {
    const pattern = THREE.test(code) ? FOUR : FOUR.test(code) ? FIVE : undefined;
    let extended = false;
    if (pattern) for (const [name, valid] of lists) {
      const digits = modifiers.get(name);
      if (!digits) throw new Error(t('Die Liste {name} für die Zusatzstellen von {code} fehlt in der Datei.', { name, code }));
      for (const [suffix, item] of digits) {
        const full = code + suffix;
        if (!pattern.test(full)) continue;
        extended = true;
        // Listed on its own, or not a permitted combination.
        if (classes.has(full) || concepts.has(full) || (valid.size && !valid.has(suffix)) || taken.some((step) => item.notAfter.has(step))) continue;
        if (!item.title) throw new Error(t('Die Zusatzstelle {suffix} der Liste {name} hat keinen Text.', { suffix, name }));
        collect(full, `${title}: ${item.title}`, lists, [...taken, `${name} ${suffix}`]);
      }
    }
    // A code that still needs a digit must not be used for coding.
    if (!extended) concepts.set(code, title);
  };
  for (const [code, item] of classes) {
    if (item.kind !== 'category' || item.hasChildren) continue;
    if (!THREE.test(code) && !FOUR.test(code) && !FIVE.test(code)) throw new Error(t('„{code}“ ist kein ICD-10-GM-Code.', { code }));
    const title = item.longTitle || item.title;
    if (!title) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    collect(code, title, listsFor(code), []);
  }
  if (!concepts.size) throw new Error(t('Die Datei enthält keine Codes.'));
  return {
    version, preliminary, deviations: [...deviations],
    concepts: [...concepts].map(([code, display]) => ({ code, display })).sort((a, b) => (a.code < b.code ? -1 : 1)),
  };
}
