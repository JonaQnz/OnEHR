export interface KnownPatient { firstName?: string; lastName?: string; birthDate?: string; identifier?: string }
interface Mask { placeholder: string; value: string; pattern: RegExp }

const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, 'giu');

function masks({ firstName = '', lastName = '', birthDate = '', identifier = '' }: KnownPatient): Mask[] {
  const found: Mask[] = [];
  const names = (name: string, placeholder: string) => {
    // The whole name first, then its parts: "Anna-Lena" is also written "Anna".
    const parts = [name.trim(), ...name.split(/[\s-]+/)].filter((part, index, all) => part.length > 1 && all.indexOf(part) === index).sort((a, b) => b.length - a.length);
    // With the s of "Müllers Befund".
    if (parts.length) found.push({ placeholder, value: name.trim(), pattern: word(`(?:${parts.map((part) => quote(part).replace(/\\?[\s-]+/g, '[\\s-]+')).join('|')})s?`) });
  };
  const date = birthDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (date) {
    const [, year, month, day] = date;
    const loose = (part: string) => (part.startsWith('0') ? `0?${part[1]}` : part);
    found.push({ placeholder: '[GEBURTSDATUM]', value: `${day}.${month}.${year}`, pattern: word(`${loose(day)}\\.\\s?${loose(month)}\\.\\s?(?:${year}|${year.slice(2)})|${year}-${month}-${day}|${day}\\/${month}\\/${year}`) });
  }
  if (identifier.trim().length > 2) found.push({ placeholder: '[PATIENTENNUMMER]', value: identifier.trim(), pattern: word(quote(identifier.trim())) });
  names(lastName, '[NACHNAME]');
  names(firstName, '[VORNAME]');
  return found;
}

/** Takes out who the text is about, as far as onEHR knows it. Other people named in the text stay. */
export function hide(text: string, patient: KnownPatient): { text: string; restore(value: string): string } {
  const all = masks(patient);
  return {
    text: all.reduce((current, { pattern, placeholder }) => current.replace(pattern, placeholder), text),
    restore: (value) => all.reduce((current, { placeholder, value: original }) => current.split(placeholder).join(original), value),
  };
}
