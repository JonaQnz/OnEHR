/**
 * ICF, German edition of 2005. Usable are the categories from the second level
 * down (b280, d4500, s11000); components, chapters and blocks only structure
 * the book. Qualifiers (d450.2) are no codes of their own and stay out.
 */
import { t } from 'plugin-api';
import { readClaml } from './claml';

const CODE = /^[bsde]\d{3,5}$/;

export function readIcf(xml: string): { version: string; concepts: Array<{ code: string; display: string }> } {
  const { name, version, classes } = readClaml(xml);
  if (name !== 'ICF') throw new Error(name ? t('Das ist nicht die ICF, sondern „{name}“.', { name }) : t('Das ist nicht die ICF.'));
  if (!/^\d{4}$/.test(version)) throw new Error(t('In der Datei fehlt das Versionsjahr.'));
  const concepts = classes.filter(({ kind }) => /^(?:four|five|six)digit$/.test(kind)).map(({ code, title }) => {
    if (!CODE.test(code)) throw new Error(t('„{code}“ ist kein ICF-Code.', { code }));
    if (!title) throw new Error(t('Der Code {code} hat keinen Text.', { code }));
    return { code, display: title };
  });
  if (!concepts.length) throw new Error(t('Die Datei enthält keine Codes.'));
  return { version, concepts };
}
