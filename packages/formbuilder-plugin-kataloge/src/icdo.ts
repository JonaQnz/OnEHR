/**
 * ICD-O-3 with both axes: topography (C50.4) and morphology with behaviour
 * (8500/3). Codable are the final categories.
 */
import { t } from 'plugin-api';
import { readClaml } from './claml';

const TOPOGRAPHY = /^C\d{2}\.\d$/;
/** The file writes 8500:3 where the book, and the file's own references, say 8500/3. */
const MORPHOLOGY = /^\d{4}:\d$/;

export interface IcdO { version: string; topography: number; morphology: number; concepts: Array<{ code: string; display: string }> }

export function readIcdO(xml: string): IcdO {
  const { name, longName, classes } = readClaml(xml);
  if (name !== 'ICD-O-3') throw new Error(name ? t('Das ist nicht die ICD-O-3, sondern „{name}“.', { name }) : t('Das ist nicht die ICD-O-3.'));
  // "Zweite Revision" is the version, the year stands at the end of the long title.
  const version = longName.match(/\b(\d{4})\s*$/)?.[1];
  if (!version) throw new Error(t('In der Datei fehlt das Versionsjahr.'));
  let topography = 0; let morphology = 0;
  const concepts = classes.filter(({ kind, hasChildren }) => kind === 'category' && !hasChildren).map(({ code, title }) => {
    if (TOPOGRAPHY.test(code)) topography += 1;
    else if (MORPHOLOGY.test(code)) morphology += 1;
    else throw new Error(t('„{code}“ ist kein ICD-O-3-Code.', { code }));
    if (!title) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    return { code: code.replace(':', '/'), display: title };
  });
  if (!topography || !morphology) throw new Error(t('Die Datei enthält nicht beide Teile, Topographie und Morphologie.'));
  return { version, topography, morphology, concepts };
}
