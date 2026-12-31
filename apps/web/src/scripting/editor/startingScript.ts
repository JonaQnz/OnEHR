import { DEFAULT_COMPOSITION_SCRIPT_SOURCE, DEFAULT_FORM_SCRIPT_SOURCE, t } from 'core';

/**
 * A script nobody has written yet, with its comment in the reader's language. The stored text is the
 * same in every language, because it counts towards the checksum of an exported form.
 */
export function scriptToEdit(source: string): string {
  if (source === DEFAULT_FORM_SCRIPT_SOURCE) return source.replace('Formularspezifische Logik', () => t('Formularspezifische Logik'));
  if (source === DEFAULT_COMPOSITION_SCRIPT_SOURCE) return source.replace(
    'Die Composition steuern - inkl. gezieltem Setzen einzelner Felder in\n  // eingebetteten Formularen, z.B.:',
    () => t('Die Composition steuern - inkl. gezieltem Setzen einzelner Felder in\n  // eingebetteten Formularen, z.B.:'));
  return source;
}
