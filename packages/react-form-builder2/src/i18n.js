/**
 * Translates like `t` of the host app (packages/core/src/i18n), which leaves
 * its function under this key. Alone, this package shows its own texts.
 */
const KEY = Symbol.for('onehr.i18n');

export function t(text, values) {
  const host = globalThis[KEY]?.t;
  if (host) return host(text, values);
  return values ? text.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole)) : text;
}

/** Marks a text of a constant; it is translated with `t` when shown. */
export const msg = text => text;
