/** Reads the classes of a ClaML 2.0 file as BfArM publishes it ("ClaML-Kurzdokumentation"). For ICF and ICD-O-3, which need no lists of additional positions. */
import { t } from 'plugin-api';
import { SaxesParser } from 'saxes';

export interface ClamlClass {
  code: string;
  kind: string;
  hasChildren: boolean;
  /** The text as it is printed, references in brackets included: "Haferzell-Karzinom (C34.-)". */
  title: string;
}
export interface Claml {
  /** Short name of the classification, e.g. "ICF". */
  name: string;
  longName: string;
  version: string;
  preliminary: boolean;
  classes: ClamlClass[];
}

export function readClaml(xml: string): Claml {
  const result: Claml = { name: '', longName: '', version: '', preliminary: false, classes: [] };
  const seen = new Set<string>();
  /** Marks for words like "outdated", e.g. obs → [obs.]. */
  const marks = new Map<string, string>();
  const path: string[] = [];
  let entry: ClamlClass | undefined;
  let preferred = false; let mark = ''; let text: string | undefined; let bracket = false;

  const parser = new SaxesParser();
  parser.on('error', (error) => { throw new Error(t('Das XML ist beschädigt: {message}', { message: error.message })); });
  parser.on('opentag', ({ name, attributes }) => {
    const a = attributes as Record<string, string>;
    const parent = path[path.length - 1];
    if (!parent && name !== 'ClaML') throw new Error(t('Das ist keine ClaML-Datei.'));
    path.push(name);
    switch (name) {
      case 'Title': if (parent === 'ClaML') { result.name = a.name || ''; result.version = a.version || ''; } break;
      case 'Meta':
        if (parent === 'ClaML' && a.name === 'preliminary') result.preliminary = a.value === 'true';
        if (parent === 'ClaML' && a.name === 'titleLong') result.longName = a.value || '';
        break;
      case 'UsageKind': marks.set(a.name, a.mark || ''); break;
      case 'Class':
        if (seen.has(a.code)) throw new Error(t('Der Code {code} kommt mehrfach vor.', { code: a.code }));
        seen.add(a.code);
        entry = { code: a.code, kind: a.kind, hasChildren: false, title: '' };
        result.classes.push(entry);
        break;
      case 'SubClass': if (entry) entry.hasChildren = true; break;
      case 'Rubric': preferred = a.kind === 'preferred'; mark = marks.get(a.usage) || ''; break;
      case 'Label': if (entry && preferred && !entry.title) text = ''; break;
      case 'Reference': if (text !== undefined && a.class === 'in brackets') { bracket = true; text = `${text.trimEnd()} (`; } break;
      default:
    }
  });
  const add = (value: string) => { if (text !== undefined) text += value; };
  parser.on('text', add);
  parser.on('cdata', add);
  parser.on('closetag', ({ name }) => {
    path.pop();
    if (name === 'Reference' && bracket) { add(')'); bracket = false; }
    else if (name === 'Label' && text !== undefined) {
      entry!.title = [text.replace(/\s+/g, ' ').replace(/\)\(/g, ') (').trim(), mark].filter(Boolean).join(' ');
      text = undefined;
    } else if (name === 'Class') entry = undefined;
  });
  parser.write(xml).close();
  return result;
}
