/**
 * Reads the OPS from ClaML 2.0 as BfArM publishes it ("ClaML-Kurzdokumentation"
 * 12.09.2025). Codable are the categories without subcategories. A category
 * with a modifier list ("ModifiedBy") is only codable with one of the list's
 * final positions appended, e.g. 5-071.0 + "0" = 5-071.00.
 */
import { t } from 'plugin-api';
import { SaxesParser } from 'saxes';

interface Entry {
  kind?: string;
  parent?: string;
  hasChildren: boolean;
  modifier?: { code: string; all: boolean; valid: Set<string> };
  title?: string;
  longTitle?: string;
}
interface Position { parent?: string; hasChildren: boolean; title?: string }

export interface Ops {
  version: string;
  preliminary: boolean;
  concepts: Array<{ code: string; display: string }>;
}

const CODE = /^\d-[\da-z]{2,3}(?:\.[\da-z]{1,2})?$/;
const FULL = /^\d-[\da-z]{2,3}(?:\.[\da-z]{1,3})?$/;

export function readOps(xml: string): Ops {
  const classes = new Map<string, Entry>();
  const lists = new Map<string, Map<string, Position>>();
  const path: string[] = [];
  let name = ''; let version = ''; let preliminary = false;
  let entry: Entry | undefined; let position: Position | undefined;
  let rubric = ''; let text: string | undefined;

  const parser = new SaxesParser();
  parser.on('error', (error) => { throw new Error(t('Das XML ist beschädigt: {message}', { message: error.message })); });
  parser.on('opentag', ({ name: tag, attributes }) => {
    const a = attributes as Record<string, string>;
    const parent = path[path.length - 1];
    if (!parent && tag !== 'ClaML') throw new Error(t('Das ist keine ClaML-Datei.'));
    path.push(tag);
    switch (tag) {
      case 'Title': if (parent === 'ClaML') { name = a.name || ''; version = a.version || ''; } break;
      case 'Meta': if (parent === 'ClaML' && a.name === 'preliminary') preliminary = a.value === 'true'; break;
      case 'Class':
        if (classes.has(a.code)) throw new Error(t('Der Code {code} kommt mehrfach vor.', { code: a.code }));
        entry = { kind: a.kind, hasChildren: false };
        classes.set(a.code, entry);
        break;
      case 'ModifierClass':
        position = { hasChildren: false };
        if (!lists.has(a.modifier)) lists.set(a.modifier, new Map());
        lists.get(a.modifier)!.set(a.code, position);
        break;
      case 'SuperClass':
        if (entry) entry.parent ??= a.code;
        else if (position && parent === 'ModifierClass') position.parent = a.code;
        break;
      case 'SubClass': if (entry) entry.hasChildren = true; else if (position) position.hasChildren = true; break;
      case 'ModifiedBy':
        if (entry) {
          if (entry.modifier) throw new Error(t('Ein Code mit zwei Zusatzlisten wird nicht unterstützt.'));
          entry.modifier = { code: a.code, all: a.all !== 'false', valid: new Set() };
        }
        break;
      case 'ValidModifierClass': entry?.modifier?.valid.add(a.code); break;
      case 'Rubric': rubric = a.kind; break;
      case 'Label': if (rubric === 'preferred' || rubric === 'preferredLong') text = ''; break;
      default:
    }
  });
  parser.on('text', (value) => { if (text !== undefined) text += value; });
  parser.on('cdata', (value) => { if (text !== undefined) text += value; });
  parser.on('closetag', ({ name: tag }) => {
    path.pop();
    if (tag === 'Label' && text !== undefined) {
      const title = text.replace(/\s+/g, ' ').trim();
      if (entry) entry[rubric === 'preferredLong' ? 'longTitle' : 'title'] ??= title;
      else if (position && rubric === 'preferred') position.title ??= title;
      text = undefined;
    } else if (tag === 'Class') entry = undefined;
    else if (tag === 'ModifierClass') position = undefined;
  });
  parser.write(xml).close();

  if (name !== 'OPS') throw new Error(name ? t('Das ist nicht der OPS, sondern „{name}“.', { name }) : t('Das ist nicht der OPS.'));
  if (!/^\d{4}$/.test(version)) throw new Error(t('In der Datei fehlt das Versionsjahr.'));

  const titleOf = (code: string): string => {
    const item = classes.get(code)!;
    const own = item.longTitle || item.title;
    if (!own) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    // The long text already names its parent.
    if (item.longTitle || !code.includes('.')) return own;
    // Below the four-digit code a title only makes sense with the one above it, e.g. "Partielle Adrenalektomie: Exzision von erkranktem Gewebe".
    const parent = item.parent && classes.get(item.parent);
    return parent && parent.kind === 'category' ? `${titleOf(item.parent!)}: ${own}` : own;
  };
  const positionTitle = (list: Map<string, Position>, code: string, listName: string): string => {
    const item = list.get(code)!;
    if (!item.title) throw new Error(t('Die Zusatzstelle {code} der Liste {listName} hat keinen Text.', { code, listName }));
    const parent = item.parent && list.get(item.parent);
    return parent ? `${positionTitle(list, item.parent!, listName)}: ${item.title}` : item.title;
  };

  const concepts = new Map<string, string>();
  for (const [code, item] of classes) {
    if (item.kind !== 'category' || item.hasChildren) continue;
    if (!CODE.test(code)) throw new Error(t('„{code}“ ist kein OPS-Code.', { code }));
    const title = titleOf(code);
    if (!item.modifier) { concepts.set(code, title); continue; }
    const list = lists.get(item.modifier.code);
    if (!list) throw new Error(t('Die Liste {code} für die Zusatzstelle von {code2} fehlt in der Datei.', { code: item.modifier.code, code2: code }));
    let added = 0;
    for (const [suffix, step] of list) {
      if (step.hasChildren || (!item.modifier.all && !item.modifier.valid.has(suffix))) continue;
      const full = code + suffix;
      // Listed on its own: that entry wins.
      if (classes.has(full) || concepts.has(full)) continue;
      if (!FULL.test(full)) throw new Error(t('„{full}“ ist kein OPS-Code.', { full }));
      concepts.set(full, `${title}: ${positionTitle(list, suffix, item.modifier.code)}`);
      added += 1;
    }
    if (!added) throw new Error(t('Für {code} gibt es keine erlaubte Zusatzstelle.', { code }));
  }
  if (!concepts.size) throw new Error(t('Die Datei enthält keine Codes.'));
  return {
    version, preliminary,
    concepts: [...concepts].map(([code, display]) => ({ code, display })).sort((a, b) => (a.code < b.code ? -1 : 1)),
  };
}
