const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;
const SHOWN_AS_IS: Record<string, RegExp> = { 'datetime-local': LOCAL, date: /^\d{4}-\d{2}-\d{2}$/, time: /^\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/ };

/**
 * What a date field of the browser can show of a stored value. It shows
 * nothing at all for a value with a time zone or for a partial date like
 * "2019-05", as if there were none: the first is converted to the user's own
 * time, the second is returned as `stored`, to be shown next to the field.
 */
export function dateInputValue(type: string, value: unknown): { value: string; stored?: string } {
  const raw = value === undefined || value === null ? '' : String(value);
  const pattern = SHOWN_AS_IS[type];
  if (!pattern || !raw) return { value: raw };
  const text = raw.replace(',', '.');
  if (pattern.test(text)) return { value: text };
  if (type === 'datetime-local' && WITH_OFFSET.test(text)) {
    // Date.parse knows "+01:00" only, openEHR also allows "+01" and "+0100".
    const date = new Date(text.replace(/([+-]\d{2}):?(\d{2})?$/, (_all, hours, minutes) => `${hours}:${minutes || '00'}`));
    if (!Number.isNaN(date.getTime())) {
      const two = (part: number) => String(part).padStart(2, '0');
      const seconds = date.getSeconds() ? `:${two(date.getSeconds())}` : '';
      return { value: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}${seconds}` };
    }
  }
  return { value: '', stored: raw };
}
